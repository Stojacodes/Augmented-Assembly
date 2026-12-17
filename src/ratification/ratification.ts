import type { Action, AssemblyState, CommandContext, RatificationReview } from "../mandates/types";
import { equalFallback } from "../mandates/rules";
import { approvalReasons } from "../mandates/mandates";
import { activeComparison, applyComparisonAction } from "./comparison";

export function currentReview(state: AssemblyState): RatificationReview | undefined {
  const review = state.ratification?.reviews.at(-1);
  return review && !review.closed ? review : undefined;
}
export function currentImpasse(state: AssemblyState) {
  const i = state.ratification?.impasses?.at(-1);
  return i && !i.closed ? i : undefined;
}
export function beginExtension(state: AssemblyState) {
  const r = state.ratification!;
  r.extensionUsed = true;
  r.completedRounds = 0;
  r.roundSpeakers = [];
  r.phaseProposalIds = [];
  r.support = {};
  delete r.followUpMemberId;
  state.approvals = {};
  state.endorsements = {};
  state.status = "negotiating";
}
export function supporters(state: AssemblyState, proposalId: string): string[] {
  return state.members
    .filter(
      (m) =>
        state.ratification?.support[proposalId]?.[m.id]?.mandateVersion === state.mandates[m.id].version,
    )
    .map((m) => m.id);
}
function openReview(state: AssemblyState, reason: RatificationReview["reason"]) {
  const r = state.ratification!,
    selected = state.currentProposal?.id ?? null;
  r.reviews.push({
    id: `review-${r.reviews.length + 1}`,
    proposalId: selected,
    reason,
    supporters: selected ? supporters(state, selected) : [],
    responses: {},
    closed: false,
  });
  if (selected) state.currentProposal = structuredClone(state.proposals[selected]);
  state.status = "ratifying";
}
export function recordBargainingTurn(state: AssemblyState, memberId: string) {
  const r = state.ratification!;
  if (activeComparison(state)) return;
  const amendment = r.amendment;
  if (amendment && amendment.stage !== "complete") {
    if (Object.values(state.escalations).some((q) => q.memberId === memberId && q.status === "pending"))
      return;
    delete r.followUpMemberId;
    if (amendment.stage === "proposing") {
      amendment.proposers = amendment.proposers.filter((id) => id !== memberId);
      if (!amendment.proposers.length) {
        amendment.stage = "assessing";
        amendment.proposalId = state.currentProposal?.id ?? null;
        // Even a proposer must assess this exact final candidate explicitly.
        r.support = {};
      }
    } else {
      if (!amendment.assessed.includes(memberId)) amendment.assessed.push(memberId);
      if (amendment.assessed.length === state.members.length) {
        amendment.stage = "complete";
        r.completedRounds = state.rules.ratification!.extensionRounds;
      }
    }
    return;
  }
  if (r.followUpMemberId === memberId) {
    delete r.followUpMemberId;
    return;
  }
  if (!r.roundSpeakers.includes(memberId)) r.roundSpeakers.push(memberId);
  if (r.roundSpeakers.length === state.members.length) {
    r.completedRounds++;
    r.roundSpeakers = [];
  }
}
export function refreshRatification(state: AssemblyState) {
  const r = state.ratification!,
    rules = state.rules.ratification!;
  if (state.outcome) return;
  const impasse = currentImpasse(state);
  if (impasse) {
    state.status = state.members.every((m) => impasse.briefs[m.id])
      ? "awaiting_impasse"
      : "preparing_impasse";
    return;
  }
  if (currentReview(state)) {
    state.status = "ratifying";
    return;
  }
  if (Object.values(state.escalations).some((q) => q.status === "pending")) {
    state.status = "awaiting_participant";
    return;
  }
  if (activeComparison(state)) {
    state.status = "negotiating";
    return;
  }
  // Let the delegate act on a substantive answer before freezing a candidate.
  if (r.followUpMemberId) {
    state.status = "negotiating";
    return;
  }
  if (r.amendment && r.amendment.stage !== "complete") {
    state.status = "negotiating";
    return;
  }
  const unanimous =
    state.currentProposal && supporters(state, state.currentProposal.id).length === state.members.length;
  const limit = r.extensionUsed ? rules.extensionRounds : rules.initialRounds;
  if (!unanimous && r.completedRounds < limit) {
    state.status = "negotiating";
    return;
  }
  if (!unanimous) {
    if (!r.extensionUsed && rules.roundLimitReview) {
      openReview(state, "round_limit");
      return;
    }
    if (r.extensionUsed) {
      state.status = "no_agreement";
      state.outcome = {
        kind: "fallback",
        allocation: equalFallback(state.rules),
      };
    } else {
      r.impasses ??= [];
      r.impasses.push({
        id: `impasse-${r.impasses.length + 1}`,
        briefs: {},
        responses: {},
        closed: false,
      });
      state.status = "preparing_impasse";
    }
    return;
  }
  openReview(state, "unanimous_support");
}

/** New protocol actions only. Identity has already been checked by the reducer. */
export function applyRatificationAction(
  state: AssemblyState,
  context: CommandContext,
  action: Action,
  memberId?: string,
): string[] | null {
  const r = state.ratification!;
  const impasse = currentImpasse(state);
  if (action.type === "upgrade_round_review") {
    if (
      context.actor.role !== "scheduler" ||
      !impasse ||
      state.rules.ratification!.roundLimitReview ||
      r.extensionUsed ||
      currentReview(state) ||
      r.completedRounds < state.rules.ratification!.initialRounds ||
      Object.values(state.escalations).some((q) => q.status === "pending")
    )
      throw new Error("Only the venue can upgrade an open initial round-limit check-in.");
    // Keep the old guidance and original rules in the event history. Nothing
    // previously answered is reinterpreted as approval of the frozen package.
    impasse.closed = true;
    state.rules.ratification!.roundLimitReview = true;
    openReview(state, "round_limit");
    return [
      "venue:upgrade-round-review",
      `archived-check-in:${impasse.id}`,
      "rules:fresh-human-responses-required",
    ];
  }
  if (impasse) {
    if (!memberId || !("impasseId" in action) || action.impasseId !== impasse.id)
      throw new Error("Bargaining is paused for the current impasse check-in.");
    const mandate = state.mandates[memberId];
    if (context.actor.role === "representative" && action.type === "impasse_brief") {
      if (impasse.briefs[memberId] || action.mandateVersion !== mandate.version)
        throw new Error("Duplicate or stale impasse brief.");
      impasse.briefs[memberId] = {
        mandateVersion: action.mandateVersion,
        issue: action.issue,
        question: action.question,
        suggestedCompromise: action.suggestedCompromise,
        requestedLeeway: action.requestedLeeway,
      };
      refreshRatification(state);
      return [
        `actor:representative:${context.actor.id}`,
        `impasse:${impasse.id}`,
        "rules:private-diagnosis-grants-no-authority",
      ];
    }
    if (context.actor.role !== "participant" || action.type !== "impasse_answer")
      throw new Error("Only the principal may answer an impasse brief.");
    if (!state.members.every((m) => impasse.briefs[m.id]))
      throw new Error("Wait for all impasse briefs before responding.");
    if (impasse.responses[memberId]) throw new Error("Principal already answered this impasse.");
    if (action.decision === "revise") {
      const next = action.mandate!;
      if (next.memberId !== memberId || next.id !== mandate.id || next.version !== mandate.version + 1)
        throw new Error("Only the owner's next mandate version may be authorised.");
      state.mandates[memberId] = structuredClone(next);
    }
    impasse.responses[memberId] = {
      decision: action.decision,
      explanation: action.explanation,
      mandateVersion: state.mandates[memberId].version,
    };
    if (state.members.every((m) => impasse.responses[m.id])) {
      impasse.closed = true;
      beginExtension(state);
    }
    return [
      `actor:participant:${memberId}`,
      `impasse:${impasse.id}`,
      `mandate:${mandate.id}:v${state.mandates[memberId].version}`,
      "rules:guidance-is-not-ratification",
    ];
  }
  if (action.type === "impasse_brief" || action.type === "impasse_answer")
    throw new Error("No open impasse.");
  const review = currentReview(state);
  if (review) {
    if (context.actor.role !== "participant" || action.type !== "ratify" || !memberId)
      throw new Error("Candidate is frozen: only participant ratification responses are allowed.");
    if (action.reviewId !== review.id) throw new Error("Stale review ID.");
    if (review.responses[memberId]) throw new Error("Participant already answered this review.");
    if (state.rules.ratification?.revisionComparison) {
      const allowed =
        review.reason === "candidate_selection" ? ["approve", "reject"] : ["approve", "request_changes"];
      if (!allowed.includes(action.decision))
        throw new Error("Choose one of the decisions for this review stage.");
    }
    if (!review.proposalId && action.decision === "approve")
      throw new Error("There is no candidate to approve.");
    review.responses[memberId] = {
      decision: action.decision,
      explanation: action.explanation,
      representation: action.representation,
    };
    if (state.members.every((m) => review.responses[m.id])) {
      review.closed = true;
      if (
        review.proposalId &&
        state.members.every((m) => review.responses[m.id].decision === "approve")
      ) {
        state.status = "agreed";
        state.outcome = {
          kind: "agreement",
          allocation: structuredClone(state.proposals[review.proposalId].allocation),
        };
      } else if (
        !r.extensionUsed &&
        Object.values(review.responses).some(
          (a) =>
            a.decision === "request_changes" ||
            a.decision === "give_guidance" ||
            a.decision === "extend",
        )
      ) {
        beginExtension(state);
        if (state.rules.ratification?.revisionComparison) {
          const originalId = review.proposalId;
          r.comparison = {
            reviewId: review.id,
            originalId,
            stage: "drafting",
            requesters: state.members
              .filter((m) => review.responses[m.id].decision === "request_changes")
              .map((m) => m.id),
            drafted: {},
            candidateIds: originalId ? [originalId] : [],
            assessments: {},
          };
        } else if (state.rules.ratification?.amendmentAssessment) {
          const proposers = state.members
            .filter((m) => review.responses[m.id].decision === "request_changes")
            .map((m) => m.id);
          if (proposers.length)
            r.amendment = {
              stage: "proposing",
              proposers,
              assessed: [],
              proposalId: null,
            };
        }
      } else {
        state.status = "no_agreement";
        state.outcome = {
          kind: "fallback",
          allocation: equalFallback(state.rules),
        };
      }
    }
    return [
      `actor:participant:${memberId}`,
      `ratification:${review.id}`,
      `candidate:${review.proposalId ?? "none"}`,
      "rules:mandatory-human-ratification",
    ];
  }
  const comparisonResult = applyComparisonAction(state, context, action, memberId);
  if (comparisonResult) return comparisonResult;
  if (r.amendment && r.amendment.stage !== "complete" && context.actor.role === "representative") {
    const a = r.amendment;
    if (a.stage === "proposing" && a.proposers[0] !== memberId)
      throw new Error("The amendment requester must act first.");
    if (a.stage === "assessing") {
      if (a.assessed.includes(memberId!))
        throw new Error("Delegate already assessed this amended candidate.");
      if (action.type === "propose")
        throw new Error(
          "Assessment pass holds the amended candidate fixed; support, explain dissent, or seek permission.",
        );
    }
  }
  if (action.type === "ratify") throw new Error("No open ratification review.");
  if (action.type === "checkpoint") {
    if (context.actor.role !== "scheduler") throw new Error("Only venue can open a checkpoint.");
    refreshRatification(state);
    if (state.status !== "ratifying") throw new Error("Checkpoint conditions not met.");
    return ["rules:ratification-checkpoint"];
  }
  if (action.type === "endorse")
    throw new Error("Use provisional support; only participants can ratify a settlement.");
  if (action.type === "close")
    throw new Error("Round limit requires a participant checkpoint, not automatic fallback.");
  if (action.type !== "support") return null;
  if (context.actor.role !== "representative" || !memberId)
    throw new Error("Only representatives may record provisional support.");
  const proposal = state.currentProposal,
    mandate = state.mandates[memberId];
  if (!proposal || proposal.id !== action.proposalId || mandate.version !== action.mandateVersion)
    throw new Error("Stale package or mandate.");
  const approval = state.approvals[memberId];
  if (Object.values(state.escalations).some((q) => q.memberId === memberId && q.status === "pending"))
    throw new Error("Wait for your pending clarification.");
  const declined = Object.values(state.escalations).some(
    (q) =>
      q.memberId === memberId &&
      q.proposalId === proposal.id &&
      q.mandateVersion === mandate.version &&
      q.status === "declined",
  );
  const hardReasons = approvalReasons(mandate, proposal.allocation).filter(
    (reason) =>
      reason !== "Participant reserved final approval" &&
      reason !== "Mandate contains unresolved instructions",
  );
  if (
    (declined || hardReasons.length) &&
    !(approval?.proposalId === proposal.id && approval.mandateVersion === mandate.version)
  )
    throw new Error("Substantive concession needs participant permission before support.");
  r.support[proposal.id] ??= {};
  r.support[proposal.id][memberId] = {
    mandateVersion: mandate.version,
    explanation: action.explanation,
  };
  if (!r.phaseProposalIds.includes(proposal.id)) r.phaseProposalIds.push(proposal.id);
  state.representativeMoves++;
  recordBargainingTurn(state, memberId);
  refreshRatification(state);
  return [
    `actor:representative:${context.actor.id}`,
    `mandate:${mandate.id}:v${mandate.version}`,
    "rules:provisional-support-is-not-ratification",
  ];
}
