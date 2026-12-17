import type { Action, AssemblyState, CommandContext } from "../mandates/types";
import { approvalReasons } from "../mandates/mandates";
import { canonical } from "../replay/records";

export function activeComparison(state: AssemblyState) {
  const c = state.ratification?.comparison;
  return c && c.stage !== "complete" ? c : undefined;
}

/** An escalation may concern any fixed candidate, without changing the shared original. */
export function questionProposal(state: AssemblyState, id: string) {
  const c = activeComparison(state);
  if (c?.stage === "assessing" && c.candidateIds.includes(id)) return state.proposals[id];
  return state.currentProposal?.id === id ? state.currentProposal : undefined;
}

export function comparisonScores(state: AssemblyState) {
  const c = state.ratification!.comparison!;
  return Object.fromEntries(
    c.candidateIds.map((id) => [
      id,
      state.members.filter(
        (m) =>
          c.assessments[m.id]?.mandateVersion === state.mandates[m.id].version &&
          c.assessments[m.id].verdicts[id]?.acceptable,
      ).length,
    ]),
  );
}

export function leadingCandidates(state: AssemblyState) {
  const scores = comparisonScores(state);
  const highest = Math.max(...Object.values(scores));
  return state.ratification!.comparison!.candidateIds.filter((id) => scores[id] === highest);
}

export function mayAcceptCandidate(state: AssemblyState, memberId: string, proposalId: string) {
  const mandate = state.mandates[memberId];
  const permission = Object.values(state.escalations).some(
    (q) =>
      q.memberId === memberId &&
      q.proposalId === proposalId &&
      q.mandateVersion === mandate.version &&
      q.status === "approved",
  );
  const declined = Object.values(state.escalations).some(
    (q) =>
      q.memberId === memberId &&
      q.proposalId === proposalId &&
      q.mandateVersion === mandate.version &&
      q.status === "declined",
  );
  const reasons = approvalReasons(mandate, state.proposals[proposalId].allocation).filter(
    (reason) =>
      reason !== "Participant reserved final approval" &&
      reason !== "Mandate contains unresolved instructions",
  );
  return permission || (!declined && !reasons.length);
}

/** Stores isolated drafts/assessments. Never turns a proposal or an agent judgment into human consent. */
export function applyComparisonAction(
  state: AssemblyState,
  context: CommandContext,
  action: Action,
  memberId?: string,
): string[] | null {
  const c = activeComparison(state);
  if (!c) {
    if (action.type === "assess_candidates" || action.type === "select_candidate")
      throw new Error("No open candidate comparison.");
    return null;
  }
  if (action.type === "select_candidate") {
    if (
      context.actor.role !== "scheduler" ||
      c.stage !== "selecting" ||
      !state.members.every(
        (m) => c.assessments[m.id]?.mandateVersion === state.mandates[m.id].version,
      ) ||
      Object.values(state.escalations).some((q) => q.status === "pending")
    )
      throw new Error("Wait for every independent assessment before selection.");
    const tiedIds = leadingCandidates(state);
    const originalWins = !!c.originalId && tiedIds.includes(c.originalId);
    const drawNeeded = tiedIds.length > 1 && !originalWins;
    if (action.drawIndex >= (drawNeeded ? tiedIds.length : 1))
      throw new Error("Draw index is outside the tied candidates.");
    const proposalId = originalWins ? c.originalId! : tiedIds[action.drawIndex];
    c.selection = {
      proposalId,
      scores: comparisonScores(state),
      tiedIds,
      rule:
        originalWins && tiedIds.length > 1
          ? "original_priority"
          : drawNeeded
            ? "recorded_draw"
            : "most_support",
      drawIndex: drawNeeded ? action.drawIndex : null,
    };
    c.stage = "complete";
    state.currentProposal = structuredClone(state.proposals[proposalId]);
    state.ratification!.reviews.push({
      id: `review-${state.ratification!.reviews.length + 1}`,
      proposalId,
      reason: "candidate_selection",
      supporters: state.members
        .filter((m) => c.assessments[m.id].verdicts[proposalId].acceptable)
        .map((m) => m.id),
      responses: {},
      closed: false,
    });
    delete state.ratification!.followUpMemberId;
    state.status = "ratifying";
    return [
      "rules:fixed-candidate-selection",
      `selection:${c.selection.rule}`,
      "rules:fresh-human-approval-required",
    ];
  }
  if (
    context.actor.role === "participant" &&
    (action.type === "decide" || action.type === "revise_mandate")
  )
    return null;
  if (context.actor.role !== "representative" || !memberId)
    throw new Error("Candidate comparison is in progress.");
  if (Object.values(state.escalations).some((q) => q.status === "pending"))
    throw new Error("Wait for outstanding participant permission.");
  if (c.stage === "drafting") {
    if (!c.requesters.includes(memberId) || c.drafted[memberId])
      throw new Error("Only an outstanding revision requester may draft a candidate.");
    if (action.type !== "propose" && action.type !== "pass")
      throw new Error("Submit one complete revision, or keep the original.");
    if (action.type === "pass") {
      if (!c.originalId)
        throw new Error("There is no original package to keep. Propose a complete allocation.");
      c.drafted[memberId] = c.originalId;
    } else {
      if (Object.hasOwn(state.proposals, action.proposalId))
        throw new Error("Proposal IDs cannot be reused.");
      const identical = c.candidateIds.find(
        (id) => canonical(state.proposals[id].allocation) === canonical(action.allocation),
      );
      if (identical) c.drafted[memberId] = identical;
      else {
        state.proposals[action.proposalId] = {
          id: action.proposalId,
          proposerId: context.actor.id,
          allocation: structuredClone(action.allocation),
          explanation: action.explanation,
        };
        c.candidateIds.push(action.proposalId);
        c.drafted[memberId] = action.proposalId;
      }
    }
    if (c.requesters.every((id) => c.drafted[id])) c.stage = "assessing";
  } else if (c.stage === "assessing") {
    if (c.assessments[memberId]) throw new Error("Representative already assessed this candidate set.");
    if (action.type === "escalate") {
      if (!c.candidateIds.includes(action.proposalId))
        throw new Error("Permission must concern a fixed candidate.");
      if (
        Object.values(state.escalations).some(
          (q) =>
            q.memberId === memberId &&
            q.proposalId === action.proposalId &&
            q.mandateVersion === state.mandates[memberId].version &&
            ["approved", "declined"].includes(q.status),
        )
      )
        throw new Error("This participant has already answered about this exact candidate.");
      return null;
    }
    if (
      action.type !== "assess_candidates" ||
      action.reviewId !== c.reviewId ||
      action.mandateVersion !== state.mandates[memberId].version
    )
      throw new Error("Assess the complete fixed set using your current instructions.");
    if (
      Object.keys(action.verdicts).length !== c.candidateIds.length ||
      c.candidateIds.some((id) => !Object.hasOwn(action.verdicts, id))
    )
      throw new Error("Assess every candidate exactly once.");
    for (const id of c.candidateIds)
      if (action.verdicts[id].acceptable && !mayAcceptCandidate(state, memberId, id))
        throw new Error(
          "A substantive concession needs permission for that exact candidate before acceptance.",
        );
    c.assessments[memberId] = {
      mandateVersion: action.mandateVersion,
      verdicts: structuredClone(action.verdicts),
    };
    if (state.members.every((m) => c.assessments[m.id])) c.stage = "selecting";
  } else throw new Error("Every assessment is saved; the venue must select the final package.");
  state.representativeMoves++;
  delete state.ratification!.followUpMemberId;
  state.status = "negotiating";
  return [
    `actor:representative:${context.actor.id}`,
    `comparison:${c.reviewId}`,
    "rules:independent-package-assessment",
  ];
}
