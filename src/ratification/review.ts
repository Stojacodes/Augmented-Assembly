import type { AssemblyState } from "../mandates/types";
import type { DelegateInputs } from "../representatives/context";
import { equalFallback } from "../mandates/rules";

/** One participant's review. Never expose other participants' private inputs. */
export function participantReview(state: AssemblyState, memberId: string, inputs: DelegateInputs) {
  const review = state.ratification?.reviews.at(-1),
    member = state.members.find((m) => m.id === memberId);
  if (!review || !member) throw new Error("No review for this participant.");
  const proposal = review.proposalId ? state.proposals[review.proposalId] : null;
  return {
    reviewId: review.id,
    closed: review.closed,
    memberId,
    name: member.name,
    introduction:
      "Your representative negotiated for you. The decision is final only if everyone approves this same fixed proposal. Silence is not approval.",
    reason: review.reason,
    selectionRule:
      review.reason === "candidate_selection"
        ? "Every representative independently assessed every candidate. Highest support selects the final package, with original priority for a tie and one recorded draw for other ties. Human approval is still required."
        : review.reason === "round_limit"
          ? "The current package is frozen at the end of the initial rounds. Every participant can approve it directly, whether or not their delegate has recorded support."
          : "The package has unanimous provisional delegate support and is frozen for human approval.",
    candidate: proposal ? structuredClone(proposal) : null,
    fallback: equalFallback(state.rules),
    options: structuredClone(state.rules.options),
    supporters: review.supporters.map((id) => state.members.find((m) => m.id === id)!.name),
    nonSupporters: state.members.filter((m) => !review.supporters.includes(m.id)).map((m) => m.name),
    supportNotice:
      "Lack of support may mean dissent or simply no recorded assessment of this package. It is not automatically rejection.",
    ownRecommendation: proposal
      ? (state.ratification!.comparison?.assessments[memberId]?.verdicts[proposal.id]?.explanation ??
        state.ratification!.support[proposal.id]?.[memberId]?.explanation ??
        "Your delegate has not recorded provisional support for this candidate. Review the package yourself; this is not a recommendation to reject it.")
      : "No candidate was proposed.",
    ownMandate: structuredClone(state.mandates[memberId]),
    ownOriginalBrief: inputs.privateBriefs[memberId],
    ownClarifications: Object.values(state.escalations)
      .filter((q) => q.memberId === memberId)
      .map((q) => structuredClone(q)),
    ownResponse: review.responses[memberId] ?? null,
    decisionOptions: state.rules.ratification?.revisionComparison
      ? review.reason === "candidate_selection"
        ? ["approve", "reject"]
        : [...(proposal ? ["approve"] : []), "request_changes"]
      : state.rules.ratification?.roundLimitReview
        ? [...(proposal ? ["approve"] : []), "request_changes", "give_guidance"]
        : proposal
          ? ["approve", "request_changes", "reject", "extend"]
          : ["request_changes", "reject", "extend"],
    extensionAvailable: !state.ratification!.extensionUsed,
    extensionRule: state.rules.ratification?.revisionComparison
      ? "After everyone responds, unanimous approval settles. Otherwise revision requesters draft one complete alternative each, every representative independently assesses the fixed set including the original, and one selected package always returns for a fresh final human decision. Only a final non-approval after everyone responds triggers equal fallback."
      : "After everyone responds, unanimous approval settles immediately without further agent confirmation. Otherwise a request for changes or more guidance opens the one remaining bargaining extension, if available; without one, equal fallback applies. Any revised package needs fresh approval from everyone.",
    representationQuestion:
      "Did your representative’s choices reflect the preferences and instructions you gave it? Think about your priorities, the compromises you allowed, and when you wanted it to ask you first. Answer yes, no or unsure separately from your decision about the package.",
  };
}

export function participantImpasse(state: AssemblyState, memberId: string, inputs: DelegateInputs) {
  const i = state.ratification?.impasses?.at(-1);
  const member = state.members.find((m) => m.id === memberId);
  if (!i || !member || !i.briefs[memberId])
    throw new Error("No prepared impasse brief for this principal.");
  return {
    impasseId: i.id,
    memberId,
    name: member.name,
    closed: i.closed,
    notice:
      "We have not reached agreement. This check-in asks for guidance, not approval of the latest proposal. A suggested compromise is not an agreement by the other representatives. You may keep your position.",
    brief: structuredClone(i.briefs[memberId]),
    ownMandate: structuredClone(state.mandates[memberId]),
    ownOriginalBrief: inputs.privateBriefs[memberId],
    ownResponse: i.responses[memberId] ?? null,
    fallback: equalFallback(state.rules),
    options: structuredClone(state.rules.options),
    nextStep:
      "After everyone answers, one bounded extension resumes. If there is still no unanimously supported package, equal fallback applies. A supported package still requires everyone's final ratification.",
    answerOptions: ["keep", "revise"],
    revisionRule:
      "Keep preserves your existing mandate. Revise requires your explicit next-version mandate, including the scope of any additional discretion. No automatic conversion from prose to permission.",
  };
}
