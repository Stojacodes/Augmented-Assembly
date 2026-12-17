import type { Action, AssemblyState } from "../mandates/types";

/** Confirmation from another supporter alone does not reopen an assessment.
 * New offers, statements and withdrawals do. Private feedback wakes only its owner.
 * Scheduler skips are never treated as model-authored judgments.
 */
export function canSkipSupportedTurn(state: AssemblyState, representativeId: string): boolean {
  if (
    !state.ratification ||
    (state.ratification.comparison !== undefined &&
      state.ratification.comparison.stage !== "complete") ||
    (state.ratification.amendment !== undefined && state.ratification.amendment.stage !== "complete") ||
    state.status !== "negotiating" ||
    !state.currentProposal
  )
    return false;
  const member = state.members.find((m) => m.representativeId === representativeId);
  if (!member || state.ratification.followUpMemberId === member.id) return false;
  const support = state.ratification.support[state.currentProposal.id]?.[member.id];
  if (support?.mandateVersion !== state.mandates[member.id].version) return false;
  const lastAssessment = [...state.events]
    .reverse()
    .find(
      (e) =>
        e.accepted &&
        e.actor.role === "representative" &&
        e.actor.id === representativeId &&
        ["support", "pass", "statement"].includes((e.action as Action).type),
    );
  if (!lastAssessment) return false;
  return !state.events.some((e) => {
    if (!e.accepted || e.sequence <= lastAssessment.sequence) return false;
    const a = e.action as Action;
    return (
      (e.actor.role === "participant" && e.actor.id === member.id) ||
      (e.actor.role === "representative" && ["propose", "statement", "withdraw"].includes(a.type))
    );
  });
}
