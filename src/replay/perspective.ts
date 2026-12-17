import { tableSeatOrder } from "./order";
import type { Stream, StreamStep } from "./stream";

export function pausesForParticipant(step: StreamStep, memberId: string) {
  return step.kind === "review" || (step.kind === "ask" && step.memberId === memberId);
}

export function withoutPrivateDetail(step: StreamStep): StreamStep {
  if (!step.note && !step.question && !(step.kind === "answer" && step.answer)) return step;
  const visible = { ...step };
  delete visible.note;
  delete visible.question;
  if (visible.kind === "answer") delete visible.answer;
  return visible;
}

export type AssessmentProgress = { assessed: string[]; waitingFor: string[]; paused: boolean };

export function comparisonAt(steps: StreamStep[], paused = false) {
  const last = steps.at(-1);
  if (!last?.comparison || last.phase !== "extension" || last.review || last.outcome) return null;
  const start = steps.findIndex((step) => step.kind === "extension");
  if (start < 0) return null;
  const original = steps[start],
    following = steps.slice(start + 1);
  const requesters = Object.entries(steps[start - 1]?.review ?? {}).filter(
    ([, answer]) => answer === "changes",
  );
  const drafts = following.filter((step) => step.kind === "propose" || step.kind === "pass");
  const drafting =
    requesters.some(([id]) => !drafts.some((step) => step.memberId === id)) &&
    !following.some((step) => step.kind === "statement" || step.kind === "ask");
  const candidates = [original, ...drafts.filter((step) => !drafting && step.kind === "propose")].filter(
    (step) => step.split,
  );
  // Fixed-candidate assessments are recorded as public statements. During this
  // stage the rules only allow an assessment or a permission request.
  const assessed = following.flatMap((step) =>
    step.kind === "statement" && step.memberId ? [step.memberId] : [],
  );
  const waitingFor = Object.keys(last.board).filter((id) => last.board[id] === "asking");
  const assessment: AssessmentProgress | null = drafting
    ? null
    : { assessed, waitingFor, paused: paused || waitingFor.length > 0 };
  return { start, drafting, candidates, assessment };
}

/** Reconstruct a participant's screen from the published recording at the playhead. */
export function participantFrame(
  source: Stream,
  at: number,
  memberId: string,
  showSharedNotes: boolean,
) {
  const steps = source.steps
    .slice(0, at)
    .map((step) => (showSharedNotes && step.memberId === memberId ? step : withoutPrivateDetail(step)));
  const comparison = comparisonAt(steps, at === source.steps.length && source.status === "paused");
  // In the live room revisions are revealed together after the last requester drafts.
  if (comparison?.drafting) steps.splice(comparison.start + 1);
  const current = steps.at(-1);
  const history = [...steps].reverse();
  const reviewing = current?.kind === "review" || current?.kind === "reviewed";
  const opened = reviewing ? history.find((step) => step.kind === "review") : undefined;
  const review =
    opened && current?.review
      ? {
          proposal: opened.proposal,
          split: opened.split,
          lastChance: opened.phase === "extension" || opened.reason === "selected",
          comparisonProtocol: !!opened.comparison,
          answer: current.review[memberId] === "waiting" ? null : (current.review[memberId] ?? null),
        }
      : null;
  const waitingFor = reviewing
    ? source.members
        .map((member) => member.id)
        .filter((id) => !current?.review?.[id] || current.review[id] === "waiting")
    : [];
  const asking =
    !reviewing && current?.kind !== "outcome"
      ? Object.keys(current?.board ?? {}).find((id) => current?.board[id] === "asking")
      : undefined;
  const question =
    asking === memberId
      ? history.find((step) => step.kind === "ask" && step.memberId === memberId)
      : undefined;
  const ownMove = history.find(
    (step) => step.memberId === memberId && step.kind !== "answer" && step.kind !== "reviewed",
  );
  const status = current?.outcome
    ? current.outcome === "agreed"
      ? "agreed"
      : "no_agreement"
    : reviewing
      ? "ratifying"
      : asking
        ? "awaiting_participant"
        : "negotiating";
  const seats = tableSeatOrder(source);
  const stream: Stream = {
    ...source,
    status,
    steps,
    turnOrder: seats.known ? seats.members.map((member) => member.id) : undefined,
  };

  // Jump only to an answer in this question or review. A partial recording can end here.
  let responseAt: number | null = null;
  if (question || (review && !review.answer)) {
    const kind = question ? "answer" : "reviewed";
    for (let i = at; i < source.steps.length; i++) {
      const next = source.steps[i];
      if (next.kind === "review" || next.kind === "extension" || next.kind === "outcome") break;
      if (next.kind === kind && next.memberId === memberId) {
        responseAt = i + 1;
        break;
      }
    }
  }
  return { stream, current, review, waitingFor, asking, question, ownMove, responseAt, comparison };
}
