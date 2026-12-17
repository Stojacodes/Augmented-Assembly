import { reduceAssembly } from "../negotiation/reducer";
import { supporters } from "../ratification/ratification";
import { nextRepresentative, type AITrial } from "../representatives/runner";
import type { Action, Allocation, AssemblyState, RatificationReview } from "../mandates/types";

/** Older published replays only stored the charity's ID and name. */
export type CharitySummary = { id: string; name: string; description?: string };

export function withCharityDescriptions(
  options: CharitySummary[],
  catalogue: CharitySummary[],
): CharitySummary[] {
  return options.map(({ id, name, description }) => {
    const text =
      description ?? catalogue.find((option) => option.id === id && option.name === name)?.description;
    return text === undefined ? { id, name } : { id, name, description: text };
  });
}

// Where one representative stands on the split on the table.
export type Seat = "proposed" | "backs" | "undecided" | "asking" | "no_turn";
// What one person said when the split went to them.
export type ReviewSeat = "approved" | "changes" | "guidance" | "rejected" | "waiting";
export type StepKind =
  | "propose"
  | "support"
  | "statement"
  | "withdraw"
  | "ask"
  | "answer"
  | "skip"
  | "pass"
  | "review"
  | "reviewed"
  | "extension"
  | "outcome";
export interface StreamStep {
  /** Stable event identity, also used to retain open statements as live updates arrive. */
  sequence?: number;
  kind: StepKind;
  /** The representative who moved, or the person who answered. */
  memberId: string | null;
  at: string;
  phase: "rounds" | "extension";
  /** 1-based round of this phase in which the step happened. */
  round: number;
  rounds: number;
  /** Number of the proposal on the table after this step, counted from 1. */
  proposal: number | null;
  /** Words every representative could see: a reason, a comment or nothing. */
  text: string;
  split: Allocation | null;
  /** The split a new proposal replaced. */
  previous: Allocation | null;
  board: Record<string, Seat>;
  /** Representatives whose backing a new proposal wiped. */
  cleared: string[];
  review: Record<string, ReviewSeat> | null;
  answer?: "yes" | "no" | "new_instructions" | ReviewSeat;
  reason?: "everyone_backs" | "time_up" | "selected";
  comparison?: boolean;
  outcome?: "agreed" | "equal_split";
  /** Private to the representative and its person. Present only when notes are shared. */
  note?: string;
  question?: string;
}
export interface Stream {
  members: { id: string; name: string }[];
  /** Scheduled first-round member IDs. Older published snapshots omit this. */
  turnOrder?: string[];
  options: CharitySummary[];
  budgetPence: number;
  rounds: { initial: number; extension: number };
  status: AssemblyState["status"];
  steps: StreamStep[];
}

const reviewSeat: Record<string, ReviewSeat> = {
  approve: "approved",
  request_changes: "changes",
  give_guidance: "guidance",
  extend: "guidance",
  reject: "rejected",
};
function memberOf(state: AssemblyState, actorId: string) {
  return state.members.find((m) => m.id === actorId || m.representativeId === actorId) ?? null;
}
function board(state: AssemblyState): Record<string, Seat> {
  const current = state.currentProposal;
  const backing = current ? supporters(state, current.id) : [];
  return Object.fromEntries(
    state.members.map((m) => [
      m.id,
      Object.values(state.escalations).some((q) => q.memberId === m.id && q.status === "pending")
        ? "asking"
        : backing.includes(m.id)
          ? "backs"
          : current?.proposerId === m.representativeId
            ? "proposed"
            : "undecided",
    ]),
  );
}
function round(state: AssemblyState) {
  const r = state.ratification,
    rules = state.rules.ratification;
  if (!r || !rules) return { phase: "rounds" as const, round: 1, rounds: 1 };
  const rounds = r.extensionUsed ? rules.extensionRounds : rules.initialRounds;
  return {
    phase: r.extensionUsed ? ("extension" as const) : ("rounds" as const),
    round: Math.min(r.completedRounds + 1, rounds),
    rounds,
  };
}
function answers(state: AssemblyState, review: RatificationReview): Record<string, ReviewSeat> {
  return Object.fromEntries(
    state.members.map((m) => [
      m.id,
      review.responses[m.id] ? reviewSeat[review.responses[m.id].decision] : "waiting",
    ]),
  );
}

/** Proposals numbered from 1 in the order they were made, as people see them. */
export function proposalNumbers(state: AssemblyState) {
  const numbers = new Map<string, number>();
  for (const e of state.events) {
    const a = e.action as Action;
    if (
      e.accepted &&
      e.actor.role === "representative" &&
      a?.type === "propose" &&
      state.proposals[a.proposalId]
    )
      numbers.set(a.proposalId, numbers.size + 1);
  }
  return numbers;
}

/**
 * Rebuilds what everyone could see, step by step, by replaying the saved events
 * through the same rules. Private notes and questions are added only when asked for.
 */
export function buildStream(
  trial: AITrial,
  options: { notes?: boolean; privateFor?: string; charities?: CharitySummary[] } = {},
): Stream {
  let state = structuredClone(trial.initialState);
  const numbers = new Map<string, number>();
  const steps: StreamStep[] = [];
  // Who has had a turn since the current proposal was made, to tell "didn't get a turn" from "didn't back it".
  let movedSince = new Set<string>();
  const notes = new Map(
    trial.calls
      .filter((c) => c.eventSequence && c.result?.privateNote)
      .map((c) => [c.eventSequence!, c.result!.privateNote!]),
  );
  for (const event of trial.state.events) {
    const before = state;
    const result = reduceAssembly(
      before,
      {
        commandId: event.commandId,
        expectedRevision: event.expectedRevision,
        receivedAt: event.receivedAt,
        actor: event.actor,
      },
      event.action,
    );
    if (result.record.accepted !== event.accepted)
      throw new Error(`Event ${event.sequence} no longer replays under the current rules.`);
    state = result.state;
    if (!event.accepted) continue;
    const a = event.action as Action,
      who = memberOf(state, event.actor.id);
    const proposalNumber = () =>
      state.currentProposal ? (numbers.get(state.currentProposal.id) ?? null) : null;
    const base = (kind: StepKind, memberId: string | null, text = ""): StreamStep => ({
      sequence: event.sequence,
      kind,
      memberId,
      at: event.receivedAt,
      ...round(before),
      proposal: proposalNumber(),
      text,
      split: state.currentProposal ? structuredClone(state.currentProposal.allocation) : null,
      previous: null,
      board: board(state),
      cleared: [],
      review: null,
      ...(state.rules.ratification?.revisionComparison ? { comparison: true } : {}),
    });
    let step: StreamStep | null = null;
    if (event.actor.role === "representative" && who) {
      const privateDetails = options.notes || options.privateFor === who.id;
      if (a.type === "propose") {
        const isDraft = event.authority.some((a) => a.startsWith("comparison:"));
        if (state.proposals[a.proposalId]) numbers.set(a.proposalId, numbers.size + 1);
        if (!state.proposals[a.proposalId]) {
          if (trial.state.ratification?.comparison?.stage !== "drafting")
            step = base(
              "pass",
              who.id,
              "This revision matches an existing split, so it remains a single candidate.",
            );
        } else if (!isDraft || trial.state.ratification?.comparison?.stage !== "drafting")
          step = {
            ...base("propose", who.id, a.explanation),
            ...(isDraft
              ? {
                  proposal: numbers.get(a.proposalId) ?? null,
                  split:
                    state.proposals[a.proposalId]?.allocation ??
                    state.currentProposal?.allocation ??
                    null,
                }
              : {}),
            previous: before.currentProposal ? structuredClone(before.currentProposal.allocation) : null,
            cleared: before.currentProposal ? supporters(before, before.currentProposal.id) : [],
          };
        movedSince = new Set();
      } else if (a.type === "support" || a.type === "endorse")
        step = base("support", who.id, a.type === "support" ? a.explanation : "");
      else if (a.type === "statement") step = base("statement", who.id, a.text);
      else if (a.type === "withdraw") step = base("withdraw", who.id);
      else if (a.type === "escalate")
        step = {
          ...base("ask", who.id),
          proposal: numbers.get(a.proposalId) ?? null,
          split: structuredClone(state.proposals[a.proposalId].allocation),
          ...(privateDetails ? { question: a.question } : {}),
        };
      else if (a.type === "assess_candidates")
        step = base(
          "statement",
          who.id,
          "Assessment of every fixed candidate saved. Results are revealed together after all representatives finish.",
        );
      else if (a.type === "pass") step = base("pass", who.id);
      if (step) {
        movedSince.add(who.id);
        const note = notes.get(event.sequence);
        if (privateDetails && note) step.note = note;
      }
    } else if (event.actor.role === "scheduler" && a.type === "skip_supported") {
      const skipped = memberOf(state, a.representativeId);
      if (skipped) {
        movedSince.add(skipped.id);
        step = base("skip", skipped.id);
      }
    } else if (event.actor.role === "participant" && who) {
      // What someone told their own representative stays private unless notes are shared.
      if (a.type === "decide" || a.type === "revise_mandate")
        step = {
          ...base("answer", who.id),
          ...(options.notes || options.privateFor === who.id
            ? {
                answer:
                  a.type === "revise_mandate"
                    ? ("new_instructions" as const)
                    : a.decision === "approve"
                      ? ("yes" as const)
                      : ("no" as const),
              }
            : {}),
        };
      else if (a.type === "ratify") {
        const review = before.ratification!.reviews.at(-1)!;
        step = {
          ...base("reviewed", who.id),
          answer: reviewSeat[a.decision],
          board: steps.at(-1)?.board ?? board(before),
          review: answers(state, state.ratification!.reviews.at(-1)!),
        };
        step.proposal = review.proposalId ? (numbers.get(review.proposalId) ?? null) : null;
        step.split = review.proposalId
          ? structuredClone(before.proposals[review.proposalId].allocation)
          : null;
      }
    }
    if (step) steps.push(step);
    // Changes the rules make on their own: a review opening, an extra round, the end.
    if (state.status === "ratifying" && before.status !== "ratifying") {
      const review = state.ratification!.reviews.at(-1)!;
      const seats = board(state);
      for (const m of state.members)
        if (seats[m.id] === "undecided" && !movedSince.has(m.id)) seats[m.id] = "no_turn";
      steps.push({
        ...base("review", null),
        ...round(before),
        board: seats,
        review: answers(state, review),
        reason:
          review.reason === "candidate_selection"
            ? "selected"
            : review.reason === "unanimous_support"
              ? "everyone_backs"
              : "time_up",
      });
    } else if (before.status === "ratifying" && state.status === "negotiating") {
      steps.push({ ...base("extension", null), ...round(state) });
      movedSince = new Set();
    }
    if (state.outcome && !before.outcome)
      steps.push({
        ...base("outcome", null),
        split: structuredClone(state.outcome.allocation),
        review: steps.at(-1)?.review ?? null,
        proposal: state.outcome.kind === "agreement" ? (steps.at(-1)?.proposal ?? null) : null,
        outcome: state.outcome.kind === "agreement" ? "agreed" : "equal_split",
      });
  }
  return {
    members: state.members.map((m) => ({ id: m.id, name: m.name })),
    turnOrder: state.members.map((_, turnIndex) => {
      const representativeId = nextRepresentative({
        ...trial,
        state: trial.initialState,
        turnIndex,
        returningRepresentativeId: undefined,
      });
      return state.members.find((m) => m.representativeId === representativeId)!.id;
    }),
    options: withCharityDescriptions(state.rules.options, options.charities ?? []),
    budgetPence: state.rules.budgetPence,
    rounds: {
      initial: state.rules.ratification?.initialRounds ?? 1,
      extension: state.rules.ratification?.extensionRounds ?? 0,
    },
    status: state.status,
    steps,
  };
}
