import { currentImpasse } from "../ratification/ratification";
import type { Action, AssemblyState, Mandate } from "../mandates/types";

export interface DelegateInputs {
  privateBriefs: Record<string, string>;
  optionDetails: Record<string, string>;
}

// Build a positive allowlist. Never serialize AssemblyState or provenance wholesale.
export function buildDelegateContext(
  state: AssemblyState,
  representativeId: string,
  inputs: DelegateInputs,
) {
  const member = state.members.find((m) => m.representativeId === representativeId);
  if (!member) throw new Error("Unknown representative.");
  const comparison = state.ratification?.comparison;
  const draftSequences = new Set(
    state.events
      .filter(
        (e) =>
          e.accepted &&
          e.authority.some((a) => a.startsWith("comparison:")) &&
          (e.action as Action).type === "propose",
      )
      .map((e) => e.sequence),
  );
  const ownMandate: Mandate = structuredClone(state.mandates[member.id]);
  const publicHistory = state.events.flatMap((event) => {
    if (!event.accepted || event.actor.role !== "representative") return [];
    // Drafts are sealed until every requester has submitted. Assessments never
    // enter public history, so later calls cannot follow an earlier agent's vote.
    if (comparison?.stage === "drafting" && draftSequences.has(event.sequence)) return [];
    const a = event.action as Action;
    const speaker = state.members.find((m) => m.representativeId === event.actor.id);
    const identity = {
      sequence: event.sequence,
      representativeId: event.actor.id,
      label: `${speaker?.name ?? "Unknown"}’s representative`,
    };
    switch (a.type) {
      case "propose":
        if (!state.proposals[a.proposalId]) return [{ ...identity, move: { type: "pass" } }];
        return [
          {
            ...identity,
            move: {
              type: a.type,
              proposalId: a.proposalId,
              allocation: a.allocation,
              explanation: a.explanation,
            },
          },
        ];
      case "statement":
        return [
          {
            ...identity,
            move: { type: a.type, proposalId: a.proposalId, text: a.text },
          },
        ];
      case "support":
        return [
          {
            ...identity,
            move: {
              type: a.type,
              proposalId: a.proposalId,
              explanation: a.explanation,
            },
          },
        ];
      case "endorse":
      case "withdraw":
        return [{ ...identity, move: { type: a.type, proposalId: a.proposalId } }];
      case "escalate":
        return [
          {
            ...identity,
            move: {
              type: "checking_with_participant",
              proposalId: a.proposalId,
            },
          },
        ];
      case "pass":
        return [{ ...identity, move: { type: "pass" } }];
      default:
        return [];
    }
  });
  const privateHistory = state.events
    .filter(
      (e) =>
        (e.actor.role === "representative" && e.actor.id === representativeId) ||
        (e.actor.role === "participant" && e.actor.id === member.id),
    )
    .map((e) => ({
      sequence: e.sequence,
      action: structuredClone(e.action),
      accepted: e.accepted,
      feedback: e.reason,
    }));
  return {
    identity: {
      memberId: member.id,
      representativeId,
      label: `${member.name}’s representative`,
    },
    private: {
      impasse: currentImpasse(state)
        ? {
            id: currentImpasse(state)!.id,
            ownBrief: currentImpasse(state)!.briefs[member.id] ?? null,
            ownResponse: currentImpasse(state)!.responses[member.id] ?? null,
          }
        : null,
      originalBrief: inputs.privateBriefs[member.id] ?? "",
      mandate: ownMandate,
      history: privateHistory,
      requests: Object.values(state.escalations)
        .filter((e) => e.memberId === member.id)
        .map((e) => structuredClone(e)),
    },
    venue: {
      revision: state.revision,
      status: state.status,
      budgetPence: state.rules.budgetPence,
      options: state.rules.options.map((o) => ({
        id: o.id,
        name: o.name,
        description: inputs.optionDetails[o.id] ?? "",
      })),
      amendment: state.ratification?.amendment
        ? {
            stage: state.ratification.amendment.stage,
            proposalId: state.ratification.amendment.proposalId,
          }
        : null,
      comparison: comparison
        ? {
            stage: comparison.stage,
            reviewId: comparison.reviewId,
            originalId: comparison.originalId,
            candidates:
              comparison.stage === "drafting"
                ? comparison.originalId
                  ? [structuredClone(state.proposals[comparison.originalId])]
                  : []
                : comparison.candidateIds.map((id) => structuredClone(state.proposals[id])),
          }
        : null,
      ratification: state.ratification
        ? {
            completedRounds: state.ratification.completedRounds,
            roundLimit: state.ratification.extensionUsed
              ? state.rules.ratification!.extensionRounds
              : state.rules.ratification!.initialRounds,
            extensionUsed: state.ratification.extensionUsed,
            mandatoryFinalApproval: true,
            roundLimitReview: state.rules.ratification!.roundLimitReview === true,
            revisionComparison: state.rules.ratification!.revisionComparison === true,
          }
        : null,
      fallback: state.ratification
        ? state.rules.ratification!.revisionComparison
          ? "Everyone reviews the same original at unanimous agent support or the initial round limit. After all human responses, revision requesters submit one complete alternative each. All representatives independently assess the same frozen set, accepting any number or none. Highest support selects one package; the original wins a tie for highest, otherwise tied revisions use one recorded random draw. The selected package ALWAYS goes to a fresh final human approval/decline decision, including with zero agent support. Only unanimous human approval settles; otherwise equal fallback after everyone answers. Silence, model failure and exhausted credits are pauses."
          : state.rules.ratification!.roundLimitReview
            ? "At the initial round limit the current package is frozen for every principal's review, even without unanimous delegate support. Unanimous human approval settles immediately. A request for a specific change or more guidance opens one bounded extension after everyone responds. Changed packages require fresh approval. If the extension lacks unanimous delegate support, equal fallback applies. Silence and API exhaustion are not rejection."
            : "Every principal must ratify the same unanimously supported frozen package. Without unanimous support, the initial round limit triggers private impasse check-ins followed by one bounded extension. No candidate ranking or tie-break. If the extension still lacks unanimous support, equal fallback applies. Silence and API exhaustion are not rejection."
        : "Unanimous valid endorsement is required. At the declared representative move limit the venue may close with an equal split in fixed option order. Technical interruption or API budget exhaustion is a pause, not disagreement.",
      representativeMovesRemaining: state.rules.maxRepresentativeMoves - state.representativeMoves,
      currentProposal: state.currentProposal ? structuredClone(state.currentProposal) : null,
      delegates: state.members.map((m) => ({
        representativeId: m.representativeId,
        label: `${m.name}’s representative`,
        provisionallySupportsCurrentProposal:
          !comparison &&
          !!state.currentProposal &&
          state.ratification?.support[state.currentProposal.id]?.[m.id]?.mandateVersion ===
            state.mandates[m.id].version,
        endorsedCurrentProposal:
          !!state.currentProposal && state.endorsements[m.id]?.proposalId === state.currentProposal.id,
        checkingWithParticipant: Object.values(state.escalations).some(
          (e) => e.memberId === m.id && e.status === "pending",
        ),
      })),
      history: publicHistory,
    },
    nextIds: {
      proposalId: `package-${state.events.length + 1}`,
      escalationId: `question-${state.events.length + 1}`,
    },
  };
}
export type DelegateContext = ReturnType<typeof buildDelegateContext>;
