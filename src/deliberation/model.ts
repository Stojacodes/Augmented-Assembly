import { randomInt } from "node:crypto";

export interface PilotConfig {
  budgetPence: number;
  options: { id: string; name: string; description?: string }[];
}

const ANSWER_WAIT_MS = 5 * 60_000;

// The deliberation arm. Each person sets out an opening split on their own while their group forms.
// Together: a discussion; Seren turns it into one proposal; everyone votes on it. If all accept, that
// is the group's result. If not, each person may post a changed version of Seren's proposal, the
// group talks the versions over, and everyone votes for every option they would accept. An option everyone accepts is agreed; otherwise
// the most popular goes to a final vote against the equal split. As in the delegation arm, money is
// only ever allocated with everyone's agreement; otherwise the pot is shared equally.
export class DeliberationError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** Money moves in blocks of £25, so nobody has to add anything up: £575 is 23 blocks. */
export const BLOCK_PENCE = 2500;
export const blocksIn = (config: PilotConfig) => config.budgetPence / BLOCK_PENCE;
/** Blocks for every option. */
export type Blocks = Record<string, number>;
export const toPence = (blocks: Blocks): Record<string, number> =>
  Object.fromEntries(Object.entries(blocks).map(([id, n]) => [id, n * BLOCK_PENCE]));

export type Stage =
  | "discussion"
  | "drafting"
  | "proposal_vote"
  | "changes"
  | "discuss_versions"
  | "options_vote"
  | "final"
  | "finished"
  | "cancelled";
/** How long each stage lasts at most. Every stage also ends early once everyone has done their part. */
export const STAGE_MS = {
  discussion: 15 * 60_000,
  /** Seren's proposal. If it isn't in by then, the group gets the middle of the opening splits. */
  drafting: 100_000,
  proposal_vote: 2 * 60_000,
  changes: 4 * 60_000,
  /** Talking the versions over before the vote. Skipped if nobody posted one. */
  discuss_versions: 4 * 60_000,
  options_vote: 2 * 60_000,
  final: ANSWER_WAIT_MS,
} as const;
/** A group that forms with fewer people than this is called off: there is nobody to talk with. */
export const MIN_PEOPLE = 3;
export const SEAT_LETTERS = ["A", "B", "C", "D"] as const;
export const REASON_LENGTH = 300;
export const SEREN = "seren";

export type Opening = { blocks: Blocks; reason: string; submittedAt: string };
export type Member = { memberId: string; letter: string; displayName: string; entryId: string };
export type Draft = {
  blocks: Blocks;
  /** Seren's proposal from the discussion, or the middle of the openings if Seren's wasn't usable in time. */
  source: "seren" | "middle";
  message: string;
  reasons: { text: string; cites: number[] }[];
  unresolved: string;
  at: string;
  /** Why the middle was used instead of Seren's proposal, for the research record. */
  failure?: string;
};
/** One person's changed version of Seren's proposal. Each person has at most one, and can replace it. */
export type Version = {
  id: string;
  by: string;
  blocks: Blocks;
  reason: string;
  at: string;
  updatedAt: string;
};
/** "seren" for Seren's proposal, or a version's ID. */
export type OptionId = string;
export type Selection = {
  optionId: OptionId;
  counts: Record<OptionId, number>;
  unanimous: boolean;
  draw: { tied: OptionId[]; picked: OptionId } | null;
};
export type FinalAnswer = { answer: "approve" | "decline"; at: string; automatic?: true };
export type DeliberationState = {
  stage: Stage;
  stageStartedAt: string;
  stageEndsAt: string | null;
  /** Posted before the group formed; everyone's appears together when the discussion starts. */
  openings: Record<string, Opening>;
  /** "Ready for the proposal" during the discussion. */
  ready: Record<string, string>;
  /** "Ready to vote" while the group talks the versions over. Rooms made before that stage existed don't have it. */
  votingReady?: Record<string, string>;
  /** Seren's work on the proposal. Its prediction and the call record are never shown to anyone in the group. */
  seren: {
    claimedAt: string | null;
    predictions: Record<string, { accept: boolean; confidence: number }> | null;
    record: {
      request: unknown;
      output: string | null;
      responseId: string | null;
      usage: unknown;
      error: string | null;
    } | null;
  };
  draft: Draft | null;
  /** The vote on Seren's proposal. If everyone says yes, it is the group's result. */
  proposalVotes: Record<string, { vote: "yes" | "no"; at: string }>;
  versions: Version[];
  nextVersion: number;
  /** People who chose not to post a changed version. */
  passed: Record<string, string>;
  /** The options put to the vote: Seren's proposal and every version, fixed when voting starts. */
  ballot: OptionId[];
  /** Every option each person would accept. Hidden from each person until they have voted. */
  votes: Record<string, OptionId[]>;
  votesDone: Record<string, string>;
  selection: Selection | null;
  final: {
    optionId: OptionId | null;
    blocks: Blocks | null;
    answers: Record<string, FinalAnswer>;
    outcome: "agreed" | "no_agreement" | null;
    /** Which vote settled it. */
    decidedBy: "proposal_vote" | "options_vote" | "final_vote" | null;
  };
  /** A timeline for the research record. */
  log: { at: string; event: string; memberId?: string; detail?: Record<string, unknown> }[];
};
export type DeliberationRoom = {
  formatVersion: 3;
  id: string;
  kind: "rehearsal";
  label: string;
  tableId: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  operations: string[];
  members: Member[];
  config: PilotConfig;
  state: DeliberationState;
};

export const ROOM_ID = /^room-[a-f0-9-]{36}$/;
export const finished = (room: DeliberationRoom) =>
  room.state.stage === "finished" || room.state.stage === "cancelled";
const iso = (ms: number) => new Date(ms).toISOString();
function member(room: DeliberationRoom, memberId: string) {
  const m = room.members.find((x) => x.memberId === memberId);
  if (!m) throw new DeliberationError("Unknown participant.", 404);
  return m;
}
function log(
  room: DeliberationRoom,
  at: number,
  event: string,
  memberId?: string,
  detail?: Record<string, unknown>,
) {
  room.state.log.push({
    at: iso(at),
    event,
    ...(memberId ? { memberId } : {}),
    ...(detail ? { detail } : {}),
  });
}

// ---- Blocks --------------------------------------------------------------------------------

/** A whole split from a page: whole blocks for every option, using all of them. */
export function validBlocks(value: unknown, config: PilotConfig): Blocks {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new DeliberationError("Send an amount for every option.");
  const given = value as Record<string, unknown>,
    ids = config.options.map((o) => o.id),
    total = blocksIn(config);
  if (Object.keys(given).some((id) => !ids.includes(id)))
    throw new DeliberationError("That split names an option that isn’t on the list.");
  const blocks: Blocks = {};
  for (const id of ids) {
    const n = given[id] ?? 0;
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0 || n > total)
      throw new DeliberationError("Amounts must be whole blocks of £25.");
    blocks[id] = n;
  }
  const used = ids.reduce((sum, id) => sum + blocks[id], 0);
  if (used !== total)
    throw new DeliberationError(
      used < total
        ? `Place all ${total} blocks first: ${total - used} left.`
        : `That’s ${used - total} blocks too many.`,
    );
  return blocks;
}
export function validReason(value: unknown, length = REASON_LENGTH): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new DeliberationError("Write your reason as text.");
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length > length) throw new DeliberationError(`Keep it under ${length} characters.`);
  return text;
}
const sameBlocks = (a: Blocks, b: Blocks) => Object.keys(a).every((id) => a[id] === b[id]);

/** Each option's lowest and highest amount across the opening splits. */
export function ranges(config: PilotConfig, openings: Blocks[]) {
  return Object.fromEntries(
    config.options.map((o) => {
      const held = openings.map((b) => b[o.id] ?? 0);
      return [o.id, { low: Math.min(...held), high: Math.max(...held) }];
    }),
  ) as Record<string, { low: number; high: number }>;
}
/** Seren's guardrail: whole blocks, none negative, and all of them placed. Seren may go beyond the
 * opening splits when the discussion does. */
export function placesAll(blocks: Blocks, config: PilotConfig): boolean {
  const ids = config.options.map((o) => o.id);
  return (
    ids.every((id) => Number.isSafeInteger(blocks[id]) && blocks[id] >= 0) &&
    ids.reduce((sum, id) => sum + blocks[id], 0) === blocksIn(config)
  );
}
/** Every block placed, and every option inside the range someone opened with (the middle of the openings always is). */
export function withinOpenings(blocks: Blocks, openings: Blocks[], config: PilotConfig): boolean {
  if (!openings.length) return false;
  const range = ranges(config, openings),
    ids = config.options.map((o) => o.id);
  return (
    ids.reduce((sum, id) => sum + (blocks[id] ?? 0), 0) === blocksIn(config) &&
    ids.every(
      (id) =>
        Number.isSafeInteger(blocks[id]) && blocks[id] >= range[id].low && blocks[id] <= range[id].high,
    )
  );
}

/** The middle of the opening splits: each option's middle amount, then moved a block at a time,
 * only within everyone's range, until every block is placed. Worked out in code, so it is the same
 * every time; used whenever Seren's proposal isn't usable. */
export function middleDraft(config: PilotConfig, openings: Blocks[]): Blocks {
  const ids = config.options.map((o) => o.id),
    total = blocksIn(config),
    range = ranges(config, openings);
  const blocks = Object.fromEntries(
    ids.map((id) => {
      const held = openings.map((b) => b[id] ?? 0).sort((a, b) => a - b),
        mid =
          held.length % 2
            ? held[(held.length - 1) / 2]
            : (held[held.length / 2 - 1] + held[held.length / 2]) / 2;
      return [id, Math.min(range[id].high, Math.max(range[id].low, Math.round(mid)))];
    }),
  );
  let gap = total - ids.reduce((sum, id) => sum + blocks[id], 0);
  while (gap !== 0) {
    const up = gap > 0,
      room = (id: string) => (up ? range[id].high - blocks[id] : blocks[id] - range[id].low);
    const best = ids.filter((id) => room(id) > 0).sort((a, b) => room(b) - room(a))[0];
    if (!best) break; // Can't happen: every opening uses all the blocks.
    blocks[best] += up ? 1 : -1;
    gap += up ? -1 : 1;
  }
  return blocks;
}

export type SeatInput = { entryId: string; opening: Opening };
/** The room a full group becomes. Seats are shuffled and lettered, so nobody can tell who arrived
 * first, and the discussion starts straight away with everyone's opening split. Fewer than
 * MIN_PEOPLE people means the room is called off from the start. */
export function createDeliberationRoom(input: {
  id: string;
  tableId: string;
  label: string;
  config: PilotConfig;
  seats: SeatInput[];
  now?: number;
  shuffle?: (n: number) => number;
}) {
  const { id, tableId, config } = input,
    now = input.now ?? Date.now(),
    pick = input.shuffle ?? randomInt;
  if (!ROOM_ID.test(id)) throw new DeliberationError("Invalid room ID.");
  if (!input.seats.length || input.seats.length > SEAT_LETTERS.length)
    throw new DeliberationError("A group has one to four people.");
  if (
    config.budgetPence !== 57500 ||
    !config.options.length ||
    new Set(config.options.map((o) => o.id)).size !== config.options.length
  )
    throw new DeliberationError("Use a £575 budget and distinct options.");
  const seats = input.seats.map((seat) => ({
    ...seat,
    opening: { ...seat.opening, blocks: validBlocks(seat.opening.blocks, config) },
  }));
  for (let i = seats.length - 1; i > 0; i--) {
    const j = pick(i + 1);
    [seats[i], seats[j]] = [seats[j], seats[i]];
  }
  const members: Member[] = seats.map((s, i) => ({
    memberId: `member-${SEAT_LETTERS[i].toLowerCase()}`,
    letter: SEAT_LETTERS[i],
    displayName: `Participant ${SEAT_LETTERS[i]}`,
    entryId: s.entryId,
  }));
  const cancelled = members.length < MIN_PEOPLE;
  const room: DeliberationRoom = {
    formatVersion: 3,
    id,
    kind: "rehearsal",
    label: input.label.trim().slice(0, 120),
    tableId,
    revision: 0,
    createdAt: iso(now),
    updatedAt: iso(now),
    operations: [],
    members,
    config: structuredClone(config),
    state: {
      stage: cancelled ? "cancelled" : "discussion",
      stageStartedAt: iso(now),
      stageEndsAt: cancelled ? null : iso(now + STAGE_MS.discussion),
      openings: Object.fromEntries(
        members.map((m, i) => [m.memberId, structuredClone(seats[i].opening)]),
      ),
      ready: {},
      votingReady: {},
      seren: { claimedAt: null, predictions: null, record: null },
      draft: null,
      proposalVotes: {},
      versions: [],
      nextVersion: 1,
      passed: {},
      ballot: [],
      votes: {},
      votesDone: {},
      selection: null,
      final: { optionId: null, blocks: null, answers: {}, outcome: null, decidedBy: null },
      log: [],
    },
  };
  log(room, now, cancelled ? "cancelled" : "created", undefined, { people: members.length });
  return { room };
}
const openingBlocks = (room: DeliberationRoom) =>
  room.members.map((m) => room.state.openings[m.memberId]?.blocks).filter(Boolean) as Blocks[];
export const roomMiddle = (room: DeliberationRoom) => middleDraft(room.config, openingBlocks(room));
/** The split an option stands for. */
export function blocksOf(room: DeliberationRoom, optionId: OptionId): Blocks | null {
  if (optionId === SEREN) return room.state.draft?.blocks ?? null;
  return room.state.versions.find((v) => v.id === optionId)?.blocks ?? null;
}

/** Most votes wins; a tie is settled by a draw that is recorded. `draw` picks an index. */
export function selectOption(
  ballot: OptionId[],
  votes: Record<string, OptionId[]>,
  people: number,
  draw: (n: number) => number = randomInt,
): Selection | null {
  if (!ballot.length) return null;
  const counts = Object.fromEntries(ballot.map((id) => [id, 0]));
  for (const chosen of Object.values(votes))
    for (const id of new Set(chosen)) if (id in counts) counts[id]++;
  const most = Math.max(...Object.values(counts)),
    tied = ballot.filter((id) => counts[id] === most);
  const picked = tied.length > 1 ? tied[draw(tied.length)] : tied[0];
  return {
    optionId: picked,
    counts,
    unanimous: most === people,
    draw: tied.length > 1 ? { tied, picked } : null,
  };
}

// ---- The clock -----------------------------------------------------------------------------

const ACTIVE: Stage[] = [
  "discussion",
  "drafting",
  "proposal_vote",
  "changes",
  "discuss_versions",
  "options_vote",
  "final",
];
const everyone = (room: DeliberationRoom, done: Record<string, unknown>) =>
  room.members.every((m) => m.memberId in done);
const NEXT: Partial<Record<Stage, Stage>> = {
  discussion: "drafting",
  drafting: "proposal_vote",
  proposal_vote: "changes",
  changes: "discuss_versions",
  discuss_versions: "options_vote",
  options_vote: "final",
  final: "finished",
};

/** What the clock or the group has finished, if anything: [next stage, when it starts]. */
function due(room: DeliberationRoom, now: number): [Stage, number] | null {
  const s = room.state,
    ends = s.stageEndsAt ? Date.parse(s.stageEndsAt) : Infinity;
  if (!ACTIVE.includes(s.stage)) return null;
  const early =
    s.stage === "discussion"
      ? everyone(room, s.ready)
      : s.stage === "drafting"
        ? !!s.draft
        : s.stage === "proposal_vote"
          ? everyone(room, s.proposalVotes)
          : s.stage === "changes"
            ? room.members.every(
                (m) => s.passed[m.memberId] || s.versions.some((v) => v.by === m.memberId),
              )
            : s.stage === "discuss_versions"
              ? everyone(room, s.votingReady ?? {})
              : s.stage === "options_vote"
                ? everyone(room, s.votesDone)
                : everyone(room, s.final.answers);
  if (early) return [NEXT[s.stage]!, now];
  return now >= ends ? [NEXT[s.stage]!, ends] : null;
}

function finish(
  room: DeliberationRoom,
  outcome: "agreed" | "no_agreement",
  decidedBy: DeliberationState["final"]["decidedBy"],
  optionId: OptionId | null = null,
) {
  const s = room.state;
  s.final = {
    ...s.final,
    optionId,
    blocks: optionId ? structuredClone(blocksOf(room, optionId)) : s.final.blocks,
    outcome,
    decidedBy,
  };
  return "finished" as const;
}

function enter(room: DeliberationRoom, stage: Stage, at: number, draw: (n: number) => number) {
  const s = room.state;
  if (stage === "proposal_vote" && !s.draft) {
    // Seren's proposal didn't arrive in time: the group gets the middle of the opening splits instead.
    adoptDraft(room, {
      blocks: roomMiddle(room),
      source: "middle",
      message: "",
      reasons: [],
      unresolved: "",
      at: iso(at),
      failure:
        s.seren.record?.error ??
        (s.seren.claimedAt ? "Seren’s proposal took too long." : "Seren’s proposal was never started."),
    });
  }
  if (stage === "changes" && room.members.every((m) => s.proposalVotes[m.memberId]?.vote === "yes"))
    stage = finish(room, "agreed", "proposal_vote", SEREN);
  // With no changed versions there is nothing new to talk over, so voting starts straight away.
  if (stage === "discuss_versions" && !s.versions.length) stage = "options_vote";
  if (stage === "options_vote") {
    // Seren's proposal and every version, with exact copies shown once.
    const options: OptionId[] = [SEREN];
    for (const v of s.versions)
      if (!options.some((id) => sameBlocks(blocksOf(room, id)!, v.blocks))) options.push(v.id);
    s.ballot = options;
  }
  if (stage === "final") {
    s.selection = selectOption(s.ballot, s.votes, room.members.length, draw);
    if (!s.selection || s.selection.counts[s.selection.optionId] === 0)
      stage = finish(room, "no_agreement", "options_vote");
    else if (s.selection.unanimous) stage = finish(room, "agreed", "options_vote", s.selection.optionId);
    else
      s.final = {
        optionId: s.selection.optionId,
        blocks: structuredClone(blocksOf(room, s.selection.optionId)),
        answers: {},
        outcome: null,
        decidedBy: null,
      };
  }
  if (stage === "finished" && !s.final.outcome) {
    // The final vote: unanswered counts as approval, as for an away seat in the delegation arm.
    for (const m of room.members)
      s.final.answers[m.memberId] ??= { answer: "approve", at: iso(at), automatic: true };
    finish(
      room,
      room.members.every((m) => s.final.answers[m.memberId].answer === "approve")
        ? "agreed"
        : "no_agreement",
      "final_vote",
      s.final.optionId,
    );
  }
  const length = (STAGE_MS as Record<string, number>)[stage];
  log(
    room,
    at,
    `stage_${stage}`,
    undefined,
    stage === "finished" ? { outcome: s.final.outcome, decidedBy: s.final.decidedBy } : undefined,
  );
  s.stage = stage;
  s.stageStartedAt = iso(at);
  s.stageEndsAt = length ? iso(at + length) : null;
}

/** Moves the room on through any stages that have ended. Pages call this on every check, so no
 * background job is needed; returns whether anything changed and so needs saving. */
export function advance(
  room: DeliberationRoom,
  now = Date.now(),
  draw: (n: number) => number = randomInt,
): boolean {
  let changed = false;
  for (let step = 0; step < ACTIVE.length + 1; step++) {
    const next = due(room, now);
    if (!next) break;
    enter(room, next[0], next[1], draw);
    changed = true;
  }
  return changed;
}

// ---- Seren's proposal ----------------------------------------------------------------------

function adoptDraft(room: DeliberationRoom, draft: Draft) {
  room.state.draft = draft;
  log(room, Date.parse(draft.at), "draft", undefined, {
    source: draft.source,
    ...(draft.failure ? { failure: draft.failure } : {}),
  });
}
/** Reserves the one Seren call for this group. Returns false if another page already holds it. */
export function claimSeren(
  room: DeliberationRoom,
  now = Date.now(),
  staleMs = STAGE_MS.drafting,
): boolean {
  const s = room.state;
  if (s.stage !== "drafting" || s.draft) return false;
  if (s.seren.claimedAt && now - Date.parse(s.seren.claimedAt) < staleMs) return false;
  s.seren.claimedAt = iso(now);
  return true;
}
/** Saves Seren's checked proposal, or the middle of the openings if it failed its checks. */
export function finishSeren(
  room: DeliberationRoom,
  result: {
    draft: Omit<Draft, "source" | "at"> | null;
    predictions: DeliberationState["seren"]["predictions"];
    record: NonNullable<DeliberationState["seren"]["record"]>;
  },
  now = Date.now(),
) {
  const s = room.state;
  s.seren.record = result.record;
  if (s.stage !== "drafting" || s.draft) return;
  if (result.draft && placesAll(result.draft.blocks, room.config)) {
    s.seren.predictions = result.predictions;
    adoptDraft(room, { ...result.draft, source: "seren", at: iso(now) });
  } else {
    adoptDraft(room, {
      blocks: roomMiddle(room),
      source: "middle",
      message: "",
      reasons: [],
      unresolved: "",
      at: iso(now),
      failure: result.record.error ?? "Seren’s proposal broke the rules for a proposal.",
    });
  }
}

// ---- What people do ------------------------------------------------------------------------

function requireStage(room: DeliberationRoom, ...stages: Stage[]) {
  if (!stages.includes(room.state.stage))
    throw new DeliberationError("That isn’t possible at this stage.", 409);
}

/** "Ready for the proposal" during the discussion, or "ready to vote" while talking the versions over. */
export function setReady(room: DeliberationRoom, memberId: string, on: boolean, now = Date.now()) {
  member(room, memberId);
  requireStage(room, "discussion", "discuss_versions");
  const voting = room.state.stage === "discuss_versions",
    done = voting ? (room.state.votingReady ??= {}) : room.state.ready;
  if (on === !!done[memberId]) return;
  if (on) done[memberId] = iso(now);
  else delete done[memberId];
  log(room, now, `${on ? "" : "not_"}ready${voting ? "_to_vote" : ""}`, memberId);
}

/** A vote on Seren's proposal: yes means accepting it as the group's result. One vote each. */
export function voteOnProposal(
  room: DeliberationRoom,
  memberId: string,
  vote: unknown,
  now = Date.now(),
) {
  member(room, memberId);
  requireStage(room, "proposal_vote");
  if (vote !== "yes" && vote !== "no") throw new DeliberationError("Vote yes or no.");
  if (room.state.proposalVotes[memberId]) throw new DeliberationError("You’ve already voted.", 409);
  room.state.proposalVotes[memberId] = { vote, at: iso(now) };
  log(room, now, `proposal_${vote}`, memberId);
}

/** Posts (or replaces) the person's changed version of Seren's proposal. Versions are fixed once the
 * group starts talking them over. */
export function postVersion(
  room: DeliberationRoom,
  memberId: string,
  value: unknown,
  reason: unknown,
  now = Date.now(),
): Version {
  member(room, memberId);
  requireStage(room, "changes");
  const blocks = validBlocks(value, room.config),
    s = room.state;
  if (sameBlocks(blocks, s.draft!.blocks))
    throw new DeliberationError("That’s the same as Seren’s proposal. Change at least one amount.");
  const text = validReason(reason),
    existing = s.versions.find((v) => v.by === memberId);
  delete s.passed[memberId];
  if (existing) {
    Object.assign(existing, { blocks, reason: text, updatedAt: iso(now) });
    log(room, now, "version_replaced", memberId, { id: existing.id });
    return existing;
  }
  const version: Version = {
    id: `version-${s.nextVersion++}`,
    by: memberId,
    blocks,
    reason: text,
    at: iso(now),
    updatedAt: iso(now),
  };
  s.versions.push(version);
  log(room, now, "version_posted", memberId, { id: version.id });
  return version;
}
/** Takes back the person's version, or says they won't post one. */
export function passOnChanges(room: DeliberationRoom, memberId: string, now = Date.now()) {
  member(room, memberId);
  requireStage(room, "changes");
  const s = room.state;
  if (s.versions.some((v) => v.by === memberId)) {
    s.versions = s.versions.filter((v) => v.by !== memberId);
    log(room, now, "version_withdrawn", memberId);
  }
  s.passed[memberId] ??= iso(now);
  log(room, now, "passed", memberId);
}

/** Every option the person would accept; `done` submits it. A submitted vote can't change. */
export function voteOnOptions(
  room: DeliberationRoom,
  memberId: string,
  optionIds: unknown,
  done: boolean,
  now = Date.now(),
) {
  member(room, memberId);
  requireStage(room, "options_vote");
  if (room.state.votesDone[memberId]) throw new DeliberationError("You’ve already voted.", 409);
  if (
    !Array.isArray(optionIds) ||
    optionIds.some((id) => typeof id !== "string" || !room.state.ballot.includes(id))
  )
    throw new DeliberationError("Vote only for options on the list.");
  room.state.votes[memberId] = [...new Set(optionIds as string[])];
  if (done) {
    room.state.votesDone[memberId] = iso(now);
    log(room, now, "voted", memberId, { options: room.state.votes[memberId] });
  }
}

/** The final vote: approve the most popular option, or share the money equally. */
export function answerFinal(
  room: DeliberationRoom,
  memberId: string,
  answer: unknown,
  now = Date.now(),
) {
  member(room, memberId);
  requireStage(room, "final");
  if (answer !== "approve" && answer !== "decline")
    throw new DeliberationError("Approve or decline the split.");
  if (room.state.final.answers[memberId])
    throw new DeliberationError("Your vote is already saved.", 409);
  room.state.final.answers[memberId] = { answer, at: iso(now) };
  log(room, now, `final_${answer}`, memberId);
}
