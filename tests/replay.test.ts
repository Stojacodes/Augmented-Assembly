import test from "node:test";
import assert from "node:assert/strict";
import { bringToVote, approve } from "../examples/ratification";
import { buildStream } from "../src/replay/stream";
import { participantFrame } from "../src/replay/perspective";
import { allocation } from "../examples/scenarios";

test("provisional support leaves the outcome open until the last participant approves", async () => {
  const trial = await bringToVote();
  assert.equal(trial.state.status, "ratifying");
  approve(trial, "ada");
  approve(trial, "ben");
  assert.equal(trial.state.outcome, null);
  const partial = buildStream(trial);
  const frame = participantFrame(partial, partial.steps.length, "cy", false);
  assert.deepEqual(frame.waitingFor, ["cy"]);
  assert.equal(frame.review?.answer, null);
  assert.equal(frame.responseAt, null);
  approve(trial, "cy");
  const final = buildStream(trial);
  assert.equal(final.steps.at(-1)?.outcome, "agreed");
  assert.deepEqual(final.steps.at(-1)?.split, allocation);
  assert.equal(frame.stream.status, "ratifying");
});

test("default replay omits private notes and briefs, and a participant view restricts notes to its owner", async () => {
  const trial = await bringToVote();
  const publicView = buildStream(trial);
  const shared = buildStream(trial, { notes: true });
  assert.ok(shared.steps.some((step) => step.note));
  assert.ok(!publicView.steps.some((step) => step.note));
  assert.ok(!JSON.stringify(publicView).includes("PRIVATE-"));
  assert.ok(!JSON.stringify(publicView).includes("Fictional private note"));
  const view = participantFrame(shared, shared.steps.length, "ada", true);
  assert.ok(view.stream.steps.some((step) => step.note && step.memberId === "ada"));
  assert.ok(view.stream.steps.every((step) => !step.note || step.memberId === "ada"));
});
