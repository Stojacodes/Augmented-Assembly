import test from "node:test";
import assert from "node:assert/strict";
import {
  discuss,
  discussionRoom,
  everyoneReady,
  lines,
  presentDraft,
  scriptedDraft,
  split,
  start,
} from "../examples/discussion";
import { openingRows } from "../src/deliberation/agreement";
import {
  advance,
  answerFinal,
  claimSeren,
  finishSeren,
  passOnChanges,
  postVersion,
  roomMiddle,
  STAGE_MS,
  toPence,
  validBlocks,
  voteOnOptions,
  voteOnProposal,
  withinOpenings,
} from "../src/deliberation/model";
import { buildSerenRequest, readSerenOutput } from "../src/deliberation/seren";

const now = start + 90_000;
const ids = ["member-a", "member-b", "member-c"];

test("every split spends the exact pot in whole £25 blocks on listed options", () => {
  const { config } = discussionRoom();
  for (const bad of [
    split(10, 8, 4),
    split(10, 8, 6),
    split(23, 1, -1),
    split(10.5, 7.5, 5),
    { meals: 22, unknown: 1 },
  ])
    assert.throws(() => validBlocks(bad, config));
  const amounts = toPence(validBlocks(split(10, 8, 5), config));
  assert.equal(
    Object.values(amounts).reduce((a, b) => a + b),
    57500,
  );
  assert.equal(amounts.garden, 0);
});

test("Seren sees the displayed order of options and receives no system messages", () => {
  const room = discussionRoom();
  const request = buildSerenRequest(room, [...lines, { ...lines[0], kind: "system", seq: 4 }]);
  const context = JSON.parse(request.input[0].content);
  const rows = openingRows(room);
  assert.deepEqual(
    context.options.map((o: { id: string }) => o.id),
    rows.map((r) => r.optionId),
  );
  assert.equal(rows[0].status, "apart");
  assert.equal(context.transcript.length, 3);
  assert.equal(context.blocksTotal, 23);
});

test("a draft cannot double count an option, overspend, or cite missing lines", () => {
  const room = discussionRoom();
  for (const blocks of [
    [...scriptedDraft.blocks, { optionId: "arts", blocks: 0 }],
    [{ optionId: "sport", blocks: 24 }],
    [{ optionId: "unlisted", blocks: 23 }],
  ])
    assert.throws(() => readSerenOutput({ ...scriptedDraft, blocks }, room, lines));
  const result = readSerenOutput(
    { ...scriptedDraft, reasons: [{ text: "Workshops", cites: [2, 2, 87] }] },
    room,
    lines,
  );
  assert.deepEqual(result.draft.reasons[0].cites, [2]);
});

test("a missing draft falls back to the middle of the openings, never to an automatic decision", () => {
  const room = discussionRoom();
  everyoneReady(room, now);
  assert.ok(claimSeren(room, now));
  assert.equal(claimSeren(room, now), false);
  advance(room, now + STAGE_MS.drafting);
  const { state } = room;
  assert.equal(state.stage, "proposal_vote");
  assert.equal(state.draft?.source, "middle");
  assert.ok(
    withinOpenings(
      roomMiddle(room),
      Object.values(state.openings).map((o) => o.blocks),
      room.config,
    ),
  );
  finishSeren(
    room,
    {
      ...readSerenOutput(scriptedDraft, room, lines),
      record: { request: null, output: null, responseId: null, usage: null, error: null },
    },
    now + STAGE_MS.drafting + 1,
  );
  assert.equal(state.draft?.source, "middle");
  assert.equal(state.final.outcome, null);
});

test("three people can settle immediately and no one gets a second vote", () => {
  const room = discussionRoom();
  presentDraft(room);
  for (const id of ids) voteOnProposal(room, id, "yes", now);
  assert.throws(() => voteOnProposal(room, ids[0], "no", now));
  advance(room, now);
  assert.equal(room.state.final.decidedBy, "proposal_vote");
  assert.equal(room.state.final.outcome, "agreed");
  assert.throws(() => postVersion(room, ids[0], split(9, 8, 6), "", now));
});

test("one objection leads to an amendment which all three accept", () => {
  const { state } = discuss();
  assert.equal(state.proposalVotes["member-c"].vote, "no");
  assert.equal(state.draft?.blocks.sport, 5);
  assert.deepEqual(state.selection?.counts, { seren: 2, "version-1": 3 });
  assert.equal(state.final.decidedBy, "options_vote");
  assert.equal(state.final.blocks?.sport, 6);
  assert.equal(state.final.outcome, "agreed");
});

function finalBallot() {
  const room = discussionRoom();
  presentDraft(room);
  for (const id of ids) voteOnProposal(room, id, "no", now);
  advance(room, now);
  for (const id of ids) passOnChanges(room, id, now);
  advance(room, now);
  for (const id of ids) voteOnOptions(room, id, id === "member-c" ? [] : ["seren"], true, now);
  advance(room, now);
  assert.equal(room.state.stage, "final");
  return room;
}

test("declining the final split prevents agreement", () => {
  const room = finalBallot();
  for (const id of ids) answerFinal(room, id, id === "member-c" ? "decline" : "approve", now);
  advance(room, now);
  assert.equal(room.state.final.outcome, "no_agreement");
});

test("the pilot's final timeout logs an automatic approval separately from an explicit response", () => {
  const room = finalBallot();
  for (const id of ids.slice(0, 2)) answerFinal(room, id, "approve", now);
  advance(room, now + STAGE_MS.final - 1);
  assert.equal(room.state.final.outcome, null);
  advance(room, now + STAGE_MS.final);
  assert.equal(room.state.final.outcome, "agreed");
  assert.equal(room.state.final.answers["member-c"].automatic, true);
  assert.equal(room.state.final.answers["member-a"].automatic, undefined);
});
