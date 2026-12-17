import {
  advance,
  claimSeren,
  createDeliberationRoom,
  finishSeren,
  passOnChanges,
  postVersion,
  setReady,
  toPence,
  voteOnOptions,
  voteOnProposal,
  type DeliberationRoom,
} from "../src/deliberation/model";
import { buildSerenRequest, readSerenOutput, type Line } from "../src/deliberation/seren";

// Fictional options and fixed timestamps. The three people concentrate on three of the fourteen.
export const start = Date.UTC(2026, 0, 1);
export const split = (meals: number, arts: number, sport: number) => ({ meals, arts, sport });
export function discussionRoom() {
  const options = [
    ["meals", "Community meals"],
    ["arts", "Local arts"],
    ["sport", "Community sport"],
    ["trees", "Orchard"],
    ["hall", "Village hall"],
    ["books", "Mobile library"],
    ["bike", "Bicycle workshop"],
    ["visits", "Home visits"],
    ["park", "Play area"],
    ["garden", "Allotments"],
    ["club", "After-school club"],
    ["pond", "Wetland"],
    ["tools", "Tool library"],
    ["pets", "Animal shelter"],
  ].map(([id, name]) => ({ id, name }));
  return createDeliberationRoom({
    id: "room-00000000-0000-0000-0000-000000000001",
    tableId: "fiction",
    label: "Example",
    config: { budgetPence: 57500, options },
    now: start,
    shuffle: (n) => n - 1,
    seats: [split(12, 7, 4), split(9, 10, 4), split(9, 8, 6)].map((blocks, i) => ({
      entryId: "example-" + i,
      opening: { blocks, reason: "", submittedAt: new Date(start).toISOString() },
    })),
  }).room;
}

export const lines: Line[] = [
  "I want to keep the meal service going. I could accept £225.",
  "Could we give local arts £200? I want the workshops to keep going.",
  "Could sport have £150? That would pay for the last two games.",
].map((text, i) => ({
  seq: i + 1,
  author: ["member-a", "member-b", "member-c"][i],
  kind: "chat",
  body: { text },
  at: new Date(start + 1000 * i).toISOString(),
}));

export const scriptedDraft = {
  message: "This keeps meals at £250 and puts £200 towards the workshops.",
  blocks: Object.entries(split(10, 8, 5)).map(([optionId, blocks]) => ({ optionId, blocks })),
  reasons: [{ text: "The arts workshops were a priority for B.", cites: [2] }],
  unresolved: "C asked for another £25 for sport.",
  predictions: [],
};

export function everyoneReady(room: DeliberationRoom, now: number) {
  for (const { memberId } of room.members) setReady(room, memberId, true, now);
  advance(room, now);
}

export function presentDraft(room: DeliberationRoom) {
  const now = start + 60_000;
  everyoneReady(room, now);
  if (!claimSeren(room, now)) throw new Error("Draft already claimed");
  const request = buildSerenRequest(room, lines);
  // A fixed answer goes through the same validation as a model response.
  const result = readSerenOutput(scriptedDraft, room, lines);
  finishSeren(
    room,
    {
      ...result,
      record: {
        request,
        output: JSON.stringify(scriptedDraft),
        responseId: null,
        usage: null,
        error: null,
      },
    },
    now,
  );
  advance(room, now);
}

export function discuss() {
  const room = discussionRoom();
  presentDraft(room);
  const now = start + 90_000;
  for (const { memberId } of room.members)
    voteOnProposal(room, memberId, memberId === "member-c" ? "no" : "yes", now);
  advance(room, now);

  for (const id of ["member-a", "member-b"]) passOnChanges(room, id, now);
  const alternative = postVersion(
    room,
    "member-c",
    split(9, 8, 6),
    "Move £25 from meals to sport. A said £225 would work.",
    now,
  );
  advance(room, now);
  everyoneReady(room, now + 30_000);
  for (const { memberId } of room.members)
    voteOnOptions(
      room,
      memberId,
      memberId === "member-c" ? [alternative.id] : ["seren", alternative.id],
      true,
      now + 40_000,
    );
  advance(room, now + 40_000);
  return room;
}

if (require.main === module) {
  console.log("Fictional discussion. Seren’s draft and all votes are scripted.");
  for (const line of lines) console.log(line.author, line.body.text);
  const { state } = discuss();
  const show = (blocks: Record<string, number>) =>
    Object.entries(toPence(blocks))
      .filter(([, pence]) => pence)
      .map(([id, pence]) => id + " £" + pence / 100)
      .join(", ");
  console.log("First proposal:", show(state.draft!.blocks));
  console.log("Two yes votes and one no.", state.versions[0].reason);
  console.log("Votes for each acceptable option:", state.selection?.counts);
  console.log("Outcome:", state.final.outcome, show(state.final.blocks!));
}
