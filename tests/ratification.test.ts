import { canSkipSupportedTurn } from "../src/negotiation/scheduling";
import test from "node:test";
import assert from "node:assert/strict";
import { initial, allocation } from "../examples/scenarios";
import { createAssembly, reduceAssembly } from "../src/negotiation/reducer";
import { currentReview } from "../src/ratification/ratification";
import { participantReview, participantImpasse } from "../src/ratification/review";
import { buildDelegateContext } from "../src/representatives/context";
import {
  buildModelRequest,
  DEFAULT_MODEL_SETTINGS,
  type ModelResult,
} from "../src/representatives/representative";
import {
  nextRepresentative,
  createAITrial,
  runAITrial,
  answerParticipant,
  upgradeRoundReview,
} from "../src/representatives/runner";
import type { Action, Actor, AssemblyState } from "../src/mandates/types";
import { canonical } from "../src/replay/records";
import { buildStream } from "../src/replay/stream";
const rep = (id: string): Actor => ({
  role: "representative",
  id: `rep-${id}`,
});
const person = (id: string): Actor => ({ role: "participant", id });
const venue: Actor = { role: "scheduler", id: "venue" };
function setup(
  rounds = 3,
  amendmentAssessment = false,
  roundLimitReview = false,
  revisionComparison = false,
) {
  const old = initial({
    requireFinalApproval: true,
    unresolved: ["qualitative uncertainty"],
  });
  let state = createAssembly(
    "ratification-test",
    {
      ...old.rules,
      ratification: {
        initialRounds: rounds,
        extensionRounds: 1,
        ...(amendmentAssessment ? { amendmentAssessment: true } : {}),
        ...(roundLimitReview ? { roundLimitReview: true } : {}),
        ...(revisionComparison ? { revisionComparison: true } : {}),
      },
    },
    old.members,
    Object.values(old.mandates),
  );
  const start = structuredClone(state);
  return {
    get state() {
      return state;
    },
    start,
    move(actor: Actor, action: Action, accepted = true) {
      const result = reduceAssembly(
        state,
        {
          actor,
          commandId: `event-${state.events.length + 1}`,
          expectedRevision: state.revision,
          receivedAt: "2026-09-19T12:00:00Z",
        },
        action,
      );
      assert.equal(result.record.accepted, accepted, result.record.reason);
      state = result.state;
      return result;
    },
  };
}
const propose = (id = "p-one"): Action => ({
  type: "propose",
  proposalId: id,
  allocation,
  explanation: "A compromise",
});
const support = (id = "p-one"): Action => ({
  type: "support",
  proposalId: id,
  mandateVersion: 1,
  explanation: "Acceptable to put to my principal",
});
const ratify = (
  reviewId = "review-1",
  decision: "approve" | "request_changes" | "give_guidance" | "reject" | "extend" = "approve",
): Action => ({
  type: "ratify",
  reviewId,
  decision,
  explanation: "Private human judgment",
  representation: "yes",
});
function freeze(t: ReturnType<typeof setup>) {
  t.move(rep("ada"), propose());
  for (const id of ["ada", "ben", "cy"]) t.move(rep(id), support());
  assert.equal(t.state.status, "ratifying");
}

function comparisonCase() {
  const t = setup(3, false, true, true);
  freeze(t);
  t.move(person("ada"), {
    ...ratify("review-1", "request_changes"),
    explanation: "ADA_PRIVATE_REVISION",
  } as Action);
  t.move(person("ben"), {
    ...ratify("review-1", "request_changes"),
    explanation: "BEN_PRIVATE_REVISION",
  } as Action);
  assert.equal(t.state.ratification?.comparison, undefined, "wait for every human before drafting");
  t.move(person("cy"), ratify());
  return t;
}
const comparisonInputs = {
  privateBriefs: { ada: "ADA_ONLY", ben: "BEN_ONLY", cy: "CY_ONLY" },
  optionDetails: { meals: "Meals", arts: "Arts", sport: "Sport" },
};
const revise = (id: string, arts: number): Action =>
  ({ ...propose(id), allocation: { meals: 57500 - arts - 12500, arts, sport: 12500 } }) as Action;
function comparisonDrafted() {
  const t = comparisonCase();
  t.move(rep("ada"), revise("revision-ada", 21000));
  t.move(rep("ben"), revise("revision-ben", 19000));
  assert.equal(t.state.currentProposal?.id, "p-one", "drafts never overwrite the original");
  assert.equal(t.state.ratification?.comparison?.stage, "assessing");
  return t;
}
function assess(t: ReturnType<typeof setup>, member: string, acceptable: string[]) {
  return t.move(rep(member), {
    type: "assess_candidates",
    reviewId: "review-1",
    mandateVersion: 1,
    verdicts: Object.fromEntries(
      t.state.ratification!.comparison!.candidateIds.map((id) => [
        id,
        {
          acceptable: acceptable.includes(id),
          explanation: `${member.toUpperCase()}_PRIVATE_ASSESSMENT_${id}`,
        },
      ]),
    ),
  });
}

test("comparison seals all drafts and judgments, gives every representative identical candidates and keeps own feedback private", () => {
  const t = comparisonCase();
  t.move(rep("cy"), revise("not-requested", 22000), false);
  t.move(rep("ada"), revise("revision-ada", 21000));
  const sealed = buildDelegateContext(t.state, "rep-ben", comparisonInputs);
  assert.deepEqual(
    sealed.venue.comparison?.candidates.map((p) => p.id),
    ["p-one"],
  );
  assert.ok(!JSON.stringify(sealed).includes("revision-ada"));
  assert.ok(!JSON.stringify(sealed).includes("ADA_PRIVATE_REVISION"));
  assert.ok(JSON.stringify(sealed).includes("BEN_PRIVATE_REVISION"));
  t.move(rep("ben"), revise("revision-ben", 19000));
  for (const member of ["ada", "ben", "cy"]) {
    const c = buildDelegateContext(t.state, `rep-${member}`, comparisonInputs);
    assert.deepEqual(
      c.venue.comparison?.candidates.map((p) => p.id),
      ["p-one", "revision-ada", "revision-ben"],
    );
    const schema = JSON.stringify(buildModelRequest(c, DEFAULT_MODEL_SETTINGS).text.format.schema);
    assert.ok(schema.includes("assess_candidates"));
    assert.ok(!schema.includes('"propose"'));
  }
  assess(t, "ada", ["p-one", "revision-ben"]);
  const other = JSON.stringify(buildDelegateContext(t.state, "rep-ben", comparisonInputs));
  assert.ok(!other.includes("ADA_PRIVATE_ASSESSMENT"));
  assert.ok(!other.includes('"assess_candidates"'));
  t.move(rep("ada"), revise("late-offer", 22000), false);
  t.move(rep("ada"), support(), false);
  t.move(
    rep("cy"),
    {
      type: "assess_candidates",
      reviewId: "review-1",
      mandateVersion: 1,
      verdicts: { "p-one": { acceptable: true, explanation: "Incomplete set" } },
    },
    false,
  );
  t.move(venue, { type: "select_candidate", drawIndex: 0 }, false);
});

test("new protocol enters the identical first human review from the round limit or early agreement", () => {
  for (const early of [false, true]) {
    const t = setup(1, false, true, true);
    if (early) {
      // More rounds allow unanimity before the limit.
      t.state.rules.ratification!.initialRounds = 3;
      freeze(t);
    } else {
      t.move(rep("ada"), propose());
      t.move(rep("ben"), { type: "pass" });
      t.move(rep("cy"), { type: "pass" });
    }
    assert.equal(currentReview(t.state)?.reason, early ? "unanimous_support" : "round_limit");
    const review = participantReview(t.state, "ada", comparisonInputs);
    assert.deepEqual(review.decisionOptions, ["approve", "request_changes"]);
    t.move(person("ada"), ratify("review-1", "give_guidance"), false);
    t.move(person("ada"), ratify("review-1", "request_changes"));
    t.move(person("ben"), ratify());
    t.move(person("cy"), ratify());
    assert.equal(t.state.ratification?.comparison?.stage, "drafting");
    assert.deepEqual(t.state.ratification?.comparison?.requesters, ["ada"]);
  }
});

test("without an original, requesters must draft valid packages and the selected candidate still reaches final review", () => {
  const t = setup(1, false, true, true);
  for (const id of ["ada", "ben", "cy"]) t.move(rep(id), { type: "pass" });
  assert.equal(currentReview(t.state)?.proposalId, null);
  t.move(person("ada"), ratify(), false);
  for (const id of ["ada", "ben", "cy"]) t.move(person(id), ratify("review-1", "request_changes"));
  t.move(rep("ada"), { type: "pass" }, false);
  for (const id of ["ada", "ben", "cy"]) t.move(rep(id), propose(`revision-${id}`));
  assert.deepEqual(t.state.ratification?.comparison?.candidateIds, ["revision-ada"]);
  for (const id of ["ada", "ben", "cy"]) assess(t, id, []);
  t.move(venue, { type: "select_candidate", drawIndex: 0 });
  assert.equal(currentReview(t.state)?.reason, "candidate_selection");
  assert.equal(t.state.outcome, null);
});

for (const result of ["clear", "original", "draw", "all", "none"] as const)
  test(`comparison selection: ${result} always gets fresh final human review`, () => {
    const t = comparisonDrafted();
    const votes =
      result === "clear"
        ? [["revision-ada"], ["revision-ada", "revision-ben"], ["p-one", "revision-ada"]]
        : result === "original"
          ? [["p-one"], ["revision-ada"], ["revision-ben"]]
          : result === "draw"
            ? [["revision-ada", "revision-ben"], ["revision-ada", "revision-ben"], []]
            : result === "all"
              ? Array(3).fill(["p-one", "revision-ada", "revision-ben"])
              : [[], [], []];
    for (const [i, member] of ["ada", "ben", "cy"].entries()) assess(t, member, votes[i]);
    assert.equal(t.state.outcome, null);
    assert.equal(t.state.ratification?.comparison?.stage, "selecting");
    t.move(venue, { type: "select_candidate", drawIndex: result === "draw" ? 1 : 0 });
    const selection = t.state.ratification!.comparison!.selection!;
    assert.equal(
      selection.proposalId,
      result === "clear" ? "revision-ada" : result === "draw" ? "revision-ben" : "p-one",
    );
    assert.equal(
      selection.rule,
      result === "clear" ? "most_support" : result === "draw" ? "recorded_draw" : "original_priority",
    );
    assert.deepEqual(
      currentReview(t.state)?.responses,
      {},
      "earlier approvals never transfer, even for the original",
    );
    t.move(venue, { type: "select_candidate", drawIndex: 0 }, false);
    t.move(person("ada"), ratify("review-2", "request_changes"), false);
    t.move(person("ada"), ratify("review-2", "reject"));
    t.move(person("ben"), ratify("review-2"));
    assert.equal(t.state.status, "ratifying", "missing response is not rejection or approval");
    t.move(person("cy"), ratify("review-2"));
    assert.equal((t.state as AssemblyState).outcome?.kind, "fallback");
    let replayed = t.start;
    for (const e of t.state.events)
      replayed = reduceAssembly(
        replayed,
        {
          actor: e.actor,
          commandId: e.commandId,
          expectedRevision: e.expectedRevision,
          receivedAt: e.receivedAt,
        },
        e.action,
      ).state;
    assert.equal(canonical(replayed), canonical(t.state), "draw is stable under replay");
  });

test("comparison runner selects without a model call, including at the call limit, then all humans can approve", async () => {
  const t = comparisonDrafted();
  for (const member of ["ada", "ben", "cy"]) assess(t, member, ["revision-ben", "revision-ada"]);
  const trial = createAITrial(
    "Comparison fixture",
    t.start,
    comparisonInputs,
    DEFAULT_MODEL_SETTINGS,
    1,
  );
  trial.state = t.state;
  trial.calls.push({
    number: 1,
    representativeId: "rep-ada",
    label: "Earlier completed fixture call",
    status: "completed",
    startedAt: "2026-11-21T12:00:00Z",
    finishedAt: "2026-11-21T12:00:01Z",
    request: buildModelRequest(
      buildDelegateContext(t.start, "rep-ada", comparisonInputs),
      DEFAULT_MODEL_SETTINGS,
    ),
  });
  await runAITrial(trial, {
    save() {},
    call: async () => {
      throw new Error("Selection must not call a model");
    },
  });
  assert.equal(trial.state.status, "ratifying");
  assert.equal(trial.state.ratification?.comparison?.selection?.rule, "recorded_draw");
  for (const member of ["ada", "ben", "cy"])
    assert.ok(answerParticipant(trial, member, ratify("review-2")).accepted);
  assert.equal(trial.state.outcome?.kind, "agreement");
  const stream = buildStream(trial);
  assert.ok(stream.steps.some((s) => s.kind === "review" && s.reason === "selected"));
  assert.ok(!JSON.stringify(stream).includes("PRIVATE_ASSESSMENT"));
});

for (const decision of ["approve", "decline"] as const)
  test(`comparison permission is scoped to one alternative: ${decision}`, () => {
    const t = comparisonDrafted();
    // A participant-approved numeric limit is retained throughout this fixture.
    t.state.mandates.ada.minimums.arts = 20000;
    const bad = {
      type: "assess_candidates",
      reviewId: "review-1",
      mandateVersion: 1,
      verdicts: Object.fromEntries(
        t.state.ratification!.comparison!.candidateIds.map((id) => [
          id,
          { acceptable: true, explanation: "Within scope" },
        ]),
      ),
    } as Action;
    t.move(rep("ada"), bad, false);
    t.move(rep("ada"), {
      type: "escalate",
      escalationId: "candidate-question",
      proposalId: "revision-ben",
      mandateVersion: 1,
      question: "May I accept this candidate with £190 for arts, below your £200 limit?",
    });
    assert.equal(t.state.currentProposal?.id, "p-one");
    assert.equal(t.state.status, "awaiting_participant");
    t.move(
      person("ben"),
      { type: "decide", escalationId: "candidate-question", decision, explanation: "Wrong owner" },
      false,
    );
    t.move(person("ada"), {
      type: "decide",
      escalationId: "candidate-question",
      decision,
      explanation: "This candidate only",
    });
    assert.equal(t.state.mandates.ada.minimums.arts, 20000);
    if (decision === "decline") {
      t.move(rep("ada"), bad, false);
      assess(t, "ada", ["p-one", "revision-ada"]);
    } else assess(t, "ada", ["p-one", "revision-ada", "revision-ben"]);
    assert.equal(t.state.outcome, null);
    assert.equal(
      t.state.ratification?.comparison?.assessments.ada.verdicts["revision-ben"].acceptable,
      decision === "approve",
    );
  });

test("comparison supports keeping the original, deduplicates identical revisions, and resumes a failed assessment without losing others", async () => {
  const t = comparisonCase();
  t.move(rep("ada"), { type: "pass" });
  t.move(rep("ben"), propose("same-original"));
  assert.deepEqual(t.state.ratification?.comparison?.candidateIds, ["p-one"]);
  assert.equal(t.state.proposals["same-original"], undefined);
  assert.ok(
    !JSON.stringify(buildDelegateContext(t.state, "rep-cy", comparisonInputs)).includes("same-original"),
  );
  assess(t, "ada", ["p-one"]);
  const trial = createAITrial("Failure fixture", t.start, comparisonInputs, DEFAULT_MODEL_SETTINGS, 10);
  trial.state = t.state;
  await runAITrial(trial, {
    save() {},
    call: async () => {
      throw new Error("Network down");
    },
  });
  assert.equal(trial.state.status, "paused");
  assert.equal(trial.state.outcome, null);
  assert.ok(trial.state.ratification?.comparison?.assessments.ada);
  assert.equal(nextRepresentative(trial), "rep-ben");
  await runAITrial(trial, {
    save() {},
    call: async (request) => {
      const c = JSON.parse(request.input[0].content);
      return {
        status: "completed",
        responseId: "fixture",
        returnedModel: "scripted",
        usage: null,
        action: {
          type: "assess_candidates",
          reviewId: "review-1",
          mandateVersion: 1,
          verdicts: {
            "p-one": {
              acceptable: true,
              explanation: `${c.identity.memberId} approved within instructions`,
            },
          },
        },
      };
    },
  });
  assert.equal(trial.state.status, "ratifying");
  assert.equal(trial.state.outcome, null);
});

test("unanimous backing opens human review partway through a round, without waiting for its end", () => {
  const t = setup(3, false, true);
  t.move(rep("ada"), propose());
  t.move(rep("ben"), support());
  t.move(rep("cy"), support());
  assert.equal(t.state.status, "negotiating", "proposing alone is not backing");
  assert.equal(t.state.ratification!.completedRounds, 1);
  t.move(rep("ada"), support());
  assert.equal(t.state.status, "ratifying");
  assert.equal(t.state.ratification!.completedRounds, 1);
  assert.deepEqual(t.state.ratification!.roundSpeakers, ["ada"], "the second round is incomplete");
  const review = currentReview(t.state)!;
  assert.equal(review.reason, "unanimous_support");
  assert.equal(review.proposalId, "p-one");
  assert.deepEqual(review.responses, {});
  assert.equal(t.state.outcome, null, "agent backing never substitutes for human approval");
});

test("provisional unanimity freezes without settling; every principal must approve the same review", () => {
  const t = setup();
  freeze(t);
  assert.equal(t.state.outcome, null);
  t.move(rep("ada"), ratify(), false);
  t.move(person("ada"), ratify("wrong-review"), false);
  t.move(rep("ada"), propose("p-two"), false);
  t.move(venue, { type: "close", reason: "move_limit" }, false);
  t.move(person("ada"), ratify());
  t.move(person("ada"), ratify(), false);
  t.move(person("ben"), ratify());
  assert.equal(t.state.status, "ratifying"); // absence of Cy is not assent
  t.move(person("cy"), ratify());
  assert.equal(t.state.status, "agreed");
  assert.deepEqual((t.state as AssemblyState).outcome?.allocation, allocation);
  let replay = t.start;
  for (const e of t.state.events)
    replay = reduceAssembly(
      replay,
      {
        actor: e.actor,
        commandId: e.commandId,
        expectedRevision: e.expectedRevision,
        receivedAt: e.receivedAt,
      },
      e.action,
    ).state;
  assert.equal(canonical(replay), canonical(t.state));
});

test("substantive approval permits support but never counts as final ratification", () => {
  const t = setup();
  t.move(rep("ada"), propose());
  t.move(rep("ada"), {
    type: "escalate",
    proposalId: "p-one",
    mandateVersion: 1,
    escalationId: "q-one",
    question: "Clarify this concession?",
  });
  t.move(
    person("ben"),
    {
      type: "decide",
      escalationId: "q-one",
      decision: "approve",
      explanation: "Wrong owner",
    },
    false,
  );
  t.move(person("ada"), {
    type: "decide",
    escalationId: "q-one",
    decision: "approve",
    explanation: "Only this concession",
  });
  for (const id of ["ada", "ben", "cy"]) t.move(rep(id), support());
  assert.deepEqual(currentReview(t.state)?.responses, {});
  assert.equal(t.state.outcome, null);
});

test("explicit hard constraints still require permission for provisional support", () => {
  const t = setup();
  t.state.mandates.ada.minimums = { meals: 30000 };
  t.move(rep("ada"), propose());
  t.move(rep("ada"), support(), false);
  t.move(rep("ada"), { type: "endorse", proposalId: "p-one", mandateVersion: 1 }, false);
});

test("round limit opens an impasse without selecting even a supported historical candidate", () => {
  const t = setup(1);
  t.move(rep("ada"), propose());
  t.move(rep("ben"), support());
  t.move(rep("cy"), propose("p-last"));
  assert.equal(t.state.status, "preparing_impasse");
  assert.equal(currentReview(t.state), undefined);
  assert.equal(t.state.currentProposal?.id, "p-last");
  assert.equal(t.state.outcome, null);
});
test("zero support and no proposals produce check-ins, not a fabricated candidate", () => {
  const t = setup(1);
  for (const id of ["ada", "ben", "cy"]) t.move(rep(id), { type: "pass" });
  assert.equal(t.state.status, "preparing_impasse");
  assert.equal(currentReview(t.state), undefined);
  t.move(person("ada"), ratify(), false);
});

test("one bounded extension clears votes/support and rejects stale review responses", () => {
  const t = setup();
  freeze(t);
  t.move(person("ada"), ratify("review-1", "request_changes"));
  t.move(person("ben"), ratify());
  t.move(person("cy"), ratify());
  assert.equal(t.state.status, "negotiating");
  assert.equal(t.state.ratification?.extensionUsed, true);
  assert.deepEqual(t.state.ratification?.support, {});
  t.move(person("ada"), ratify(), false);
  t.move(rep("ada"), propose("p-revised"));
  t.move(rep("ada"), support("p-revised"));
  t.move(rep("ben"), support("p-revised"));
  t.move(rep("cy"), support("p-revised"));
  assert.equal(currentReview(t.state)?.id, "review-2");
  assert.deepEqual(currentReview(t.state)?.responses, {});
  for (const id of ["ada", "ben", "cy"])
    t.move(person(id), ratify("review-2", id === "ada" ? "extend" : "approve"));
  assert.equal(t.state.status, "no_agreement");
  assert.equal(t.state.outcome?.kind, "fallback");
});

test("rejection without amendment or extension falls back only after everyone responds", () => {
  const t = setup();
  freeze(t);
  t.move(person("ada"), ratify("review-1", "reject"));
  assert.equal(t.state.status, "ratifying");
  t.move(person("ben"), ratify());
  t.move(person("cy"), ratify());
  assert.equal(t.state.outcome?.kind, "fallback");
  assert.equal(
    Object.values(t.state.outcome!.allocation).reduce((a, b) => a + b, 0),
    57500,
  );
});

const inputs = {
  privateBriefs: { ada: "ADA_SECRET", ben: "BEN_SECRET", cy: "CY_SECRET" },
  optionDetails: { meals: "Meals", arts: "Arts", sport: "Sport" },
};
function roundReview() {
  const t = setup(1, true, true);
  t.move(rep("ada"), propose("earlier"));
  t.move(rep("ben"), support("earlier"));
  t.move(rep("cy"), propose("current"));
  return t;
}
test("round limit freezes the current package and human unanimity settles without any delegate support", () => {
  const t = roundReview();
  assert.equal(t.state.status, "ratifying");
  assert.equal(currentReview(t.state)?.reason, "round_limit");
  assert.equal(currentReview(t.state)?.proposalId, "current");
  assert.deepEqual(currentReview(t.state)?.supporters, []);
  assert.equal(t.state.ratification?.impasses, undefined);
  const view = participantReview(t.state, "ada", inputs);
  assert.deepEqual(view.decisionOptions, ["approve", "request_changes", "give_guidance"]);
  t.move(rep("ada"), ratify(), false);
  t.move(rep("ada"), propose("replacement"), false);
  t.move(person("ada"), ratify("stale"), false);
  t.move(person("ada"), ratify());
  t.move(person("ada"), ratify(), false);
  t.move(person("ben"), ratify());
  assert.equal(t.state.outcome, null);
  t.move(person("cy"), ratify());
  assert.equal(t.state.status, "agreed");
  assert.deepEqual((t.state as AssemblyState).outcome?.allocation, view.candidate?.allocation);
  assert.equal(t.state.ratification?.extensionUsed, false);
});
test("round-review changes give the requester the first move and revised packages require fresh approval", () => {
  const t = roundReview();
  t.move(person("ada"), ratify());
  t.move(person("ben"), {
    ...ratify("review-1", "request_changes"),
    explanation: "BEN_PRIVATE_CHANGE",
  } as Action);
  assert.equal(t.state.status, "ratifying");
  t.move(person("cy"), ratify());
  assert.equal(t.state.status, "negotiating");
  assert.deepEqual(t.state.ratification?.amendment?.proposers, ["ben"]);
  assert.ok(
    JSON.stringify(buildDelegateContext(t.state, "rep-ben", inputs)).includes("BEN_PRIVATE_CHANGE"),
  );
  assert.ok(
    !JSON.stringify(buildDelegateContext(t.state, "rep-ada", inputs)).includes("BEN_PRIVATE_CHANGE"),
  );
  t.move(person("ada"), ratify(), false);
  t.move(rep("ada"), propose("out-of-turn"), false);
  t.move(rep("ben"), propose("revised"));
  for (const id of ["ada", "ben", "cy"]) t.move(rep(id), support("revised"));
  assert.equal(currentReview(t.state)?.id, "review-2");
  assert.deepEqual(currentReview(t.state)?.responses, {});
  assert.equal(t.state.outcome, null);
});
test("more guidance is private, preserves mandates and waits for everyone before a single extension", () => {
  const t = roundReview(),
    mandates = structuredClone(t.state.mandates);
  t.move(person("ada"), {
    ...ratify("review-1", "give_guidance"),
    explanation: "ADA_PRIVATE_GUIDANCE",
  } as Action);
  t.move(person("ben"), ratify());
  assert.equal(t.state.status, "ratifying");
  t.move(person("cy"), ratify());
  assert.equal(t.state.ratification?.extensionUsed, true);
  assert.equal(t.state.ratification?.amendment, undefined);
  assert.deepEqual(t.state.mandates, mandates);
  assert.deepEqual(t.state.ratification?.support, {});
  assert.ok(
    JSON.stringify(buildDelegateContext(t.state, "rep-ada", inputs)).includes("ADA_PRIVATE_GUIDANCE"),
  );
  assert.ok(
    !JSON.stringify(buildDelegateContext(t.state, "rep-ben", inputs)).includes("ADA_PRIVATE_GUIDANCE"),
  );
  for (const id of ["ada", "ben", "cy"]) t.move(rep(id), { type: "pass" });
  assert.equal(t.state.status, "no_agreement");
});
test("round review without a proposal offers guidance but cannot manufacture approval", () => {
  const t = setup(1, true, true);
  for (const id of ["ada", "ben", "cy"]) t.move(rep(id), { type: "pass" });
  assert.equal(t.state.status, "ratifying");
  assert.equal(currentReview(t.state)?.proposalId, null);
  assert.deepEqual(participantReview(t.state, "ada", inputs).decisionOptions, [
    "request_changes",
    "give_guidance",
  ]);
  t.move(person("ada"), ratify(), false);
  assert.equal(t.state.outcome, null);
});
test("runner reaches round-three review without check-in calls and unanimous answers finish after reload", async () => {
  const t = setup(3, true, true);
  const trial = createAITrial("Round review", t.state, inputs, DEFAULT_MODEL_SETTINGS, 12);
  assert.equal(trial.promptVersion, "assembly-delegate-7");
  let calls = 0;
  await runAITrial(trial, {
    save() {},
    call: async (request) => {
      const c = JSON.parse(request.input[0].content);
      calls++;
      assert.ok(request.instructions.includes("Unanimous human approval"));
      assert.ok(!request.instructions.includes("private impasse check-ins"));
      // Ask-first conditions are checked before support; notes record what each move gives up.
      assert.ok(
        request.instructions.includes("conditions for being asked first are explicit instructions"),
      );
      assert.ok(
        request.instructions.includes('"Gives up:"') && request.instructions.includes('"Ask first:"'),
      );
      assert.ok(!request.instructions.includes("generic unresolved wording"));
      return {
        status: "completed",
        action: c.venue.currentProposal ? { type: "pass" } : propose(),
        responseId: null,
        returnedModel: null,
        usage: null,
      };
    },
  });
  assert.equal(calls, 9);
  assert.equal(trial.state.status, "ratifying");
  assert.equal(trial.stopReason, "awaiting_all_principals_ratification");
  const resumed = JSON.parse(JSON.stringify(trial));
  for (const id of ["ada", "ben", "cy"])
    assert.equal(answerParticipant(resumed, id, ratify()).accepted, true);
  await runAITrial(resumed, {
    save() {},
    call: async () => {
      throw new Error("No more calls allowed");
    },
  });
  assert.equal(resumed.state.status, "agreed");
  assert.equal(resumed.calls.length, 9);
});
test("saved guidance-only pause upgrades through an auditable event without converting prior answers into approval", () => {
  const t = setup(1, true);
  t.move(rep("ada"), propose());
  for (const id of ["ben", "cy"]) t.move(rep(id), { type: "pass" });
  for (const id of ["ada", "ben", "cy"]) t.move(rep(id), brief());
  t.move(person("ada"), guidance());
  t.move(rep("ada"), { type: "upgrade_round_review" }, false);
  const trial = createAITrial("Upgrade", t.start, inputs, DEFAULT_MODEL_SETTINGS, 12);
  trial.state = t.state;
  assert.equal(upgradeRoundReview(trial).accepted, true);
  assert.equal(trial.state.status, "ratifying");
  assert.equal(trial.promptVersion, "assembly-delegate-7");
  assert.equal(trial.initialState.rules.ratification?.roundLimitReview, undefined);
  assert.equal(trial.state.ratification?.impasses?.[0].closed, true);
  assert.equal(trial.state.ratification?.impasses?.[0].responses.ada.decision, "keep");
  assert.deepEqual(currentReview(trial.state)?.responses, {});
  assert.equal(trial.calls.length, 0);
  assert.equal(upgradeRoundReview(trial).accepted, false);
  let replay = trial.initialState;
  for (const e of trial.state.events)
    replay = reduceAssembly(
      replay,
      {
        actor: e.actor,
        commandId: e.commandId,
        expectedRevision: e.expectedRevision,
        receivedAt: e.receivedAt,
      },
      e.action,
    ).state;
  assert.equal(canonical(replay), canonical(trial.state));
});
test("private review and model contexts exclude others' private briefs and review feedback", () => {
  const t = setup();
  freeze(t);
  t.move(person("ada"), {
    ...ratify(),
    explanation: "PRIVATE_REVIEW_MARKER",
  } as Action);
  const b = JSON.stringify(participantReview(t.state, "ben", inputs));
  assert.ok(b.includes("BEN_SECRET"));
  assert.ok(!b.includes("ADA_SECRET"));
  assert.ok(!b.includes("PRIVATE_REVIEW_MARKER"));
  const c = buildDelegateContext(t.state, "rep-ben", inputs);
  assert.ok(!JSON.stringify(c).includes("PRIVATE_REVIEW_MARKER"));
  const request = buildModelRequest(c, DEFAULT_MODEL_SETTINGS);
  assert.ok(JSON.stringify(request.text.format.schema).includes('"support"'));
  assert.ok(!JSON.stringify(request.text.format.schema).includes('"ratify"'));
});

test("runner stops for collective review, persists it and settles without further model calls", async () => {
  const t = setup();
  const trial = createAITrial("Invented ratification test", t.state, inputs, DEFAULT_MODEL_SETTINGS, 12);
  let calls = 0;
  await runAITrial(trial, {
    save: () => {},
    call: async (request) => {
      calls++;
      const c = JSON.parse(request.input[0].content);
      return {
        status: "completed",
        action: c.venue.currentProposal
          ? { ...support(c.venue.currentProposal.id) }
          : propose(c.nextIds.proposalId),
        privateNote: "Test",
        responseId: null,
        returnedModel: null,
        usage: null,
      } as ModelResult;
    },
  });
  assert.equal(trial.state.status, "ratifying");
  assert.equal(trial.stopReason, "awaiting_all_principals_ratification");
  const resumed = JSON.parse(JSON.stringify(trial));
  for (const id of ["ada", "ben", "cy"])
    assert.equal(answerParticipant(resumed, id, ratify()).accepted, true);
  await runAITrial(resumed, {
    save: () => {},
    call: async () => {
      throw new Error("No model call should be needed");
    },
  });
  assert.equal(resumed.state.status, "agreed");
  assert.equal(calls, 4);
  assert.equal(
    trial.state.events.filter((e) => (e.action as Action).type === "skip_supported" && e.accepted)
      .length,
    2,
  );
});

test("clarification follow-up does not consume another round and pause preserves frozen review", () => {
  const t = setup(1);
  t.move(rep("ada"), propose());
  t.move(rep("ben"), { type: "pass" });
  t.move(rep("cy"), {
    type: "escalate",
    proposalId: "p-one",
    mandateVersion: 1,
    escalationId: "round-question",
    question: "Concrete concession?",
  });
  assert.equal(t.state.status, "awaiting_participant");
  t.move(person("cy"), {
    type: "decide",
    escalationId: "round-question",
    decision: "approve",
    explanation: "Permission only",
  });
  assert.equal(t.state.ratification?.completedRounds, 1);
  t.move(rep("cy"), support());
  assert.equal(t.state.ratification?.completedRounds, 1);
  assert.equal(t.state.status, "preparing_impasse");
  t.move(venue, { type: "pause", reason: "Technical pause" });
  t.move(person("ada"), ratify(), false);
  t.move(venue, { type: "resume" });
  assert.equal(t.state.status, "preparing_impasse");
});

const brief = (id = "impasse-1"): Action => ({
  type: "impasse_brief",
  impasseId: id,
  mandateVersion: 1,
  issue: "PRIVATE_IMPASSE_MARKER",
  question: "Keep the position or authorise revised instructions?",
  suggestedCompromise: "A possible redistribution, not accepted by others.",
  requestedLeeway: "No automatic concession; keep is allowed.",
});
const guidance = (id = "impasse-1"): Action => ({
  type: "impasse_answer",
  impasseId: id,
  decision: "keep",
  explanation: "KEEP_PRIVATE_MARKER",
  mandate: null,
});
function stalled() {
  const t = setup(1);
  for (const id of ["ada", "ben", "cy"]) t.move(rep(id), { type: "pass" });
  return t;
}
test("impasse blocks bargaining and impersonation; every principal must answer before extension", () => {
  const t = stalled();
  t.move(rep("ada"), propose(), false);
  t.move(person("ada"), brief(), false);
  t.move(rep("ada"), guidance(), false);
  t.move(rep("ada"), brief());
  t.move(rep("ada"), brief(), false);
  t.move(person("ada"), guidance(), false);
  for (const id of ["ben", "cy"]) t.move(rep(id), brief());
  assert.equal(t.state.status, "awaiting_impasse");
  t.move(person("ada"), guidance("stale"), false);
  t.move(person("ada"), guidance());
  t.move(person("ada"), guidance(), false);
  t.move(person("ben"), guidance());
  assert.equal(t.state.status, "awaiting_impasse");
  t.move(person("cy"), guidance());
  assert.equal(t.state.status, "negotiating");
  assert.equal(t.state.ratification?.extensionUsed, true);
  assert.equal(t.state.outcome, null);
  assert.equal(t.state.mandates.ada.version, 1);
  for (const id of ["ada", "ben", "cy"]) t.move(rep(id), { type: "pass" });
  assert.equal(t.state.status, "no_agreement");
  assert.equal((t.state as AssemblyState).outcome?.kind, "fallback");
  assert.equal(t.state.ratification?.impasses?.length, 1);
});
test("only explicit own next-version revision changes negotiating authority", () => {
  const t = stalled();
  for (const id of ["ada", "ben", "cy"]) t.move(rep(id), brief());
  const m = { ...t.state.mandates.ada, version: 2, minimums: { arts: 10000 } };
  const action: Action = {
    type: "impasse_answer",
    impasseId: "impasse-1",
    decision: "revise",
    explanation: "Authorised new protection",
    mandate: m,
  };
  t.move(person("ben"), action, false);
  t.move(person("ada"), { ...action, mandate: { ...m, version: 1 } }, false);
  t.move(person("ada"), action);
  assert.equal(t.state.mandates.ada.version, 2);
  assert.deepEqual(t.state.approvals, {});
  assert.equal(t.state.outcome, null);
});
test("impasse briefs and answers are private and model schema grants no participant authority", () => {
  const t = stalled();
  t.move(rep("ada"), brief());
  const b = buildDelegateContext(t.state, "rep-ben", inputs);
  assert.ok(!JSON.stringify(b).includes("PRIVATE_IMPASSE_MARKER"));
  const schema = JSON.stringify(buildModelRequest(b, DEFAULT_MODEL_SETTINGS).text.format.schema);
  assert.ok(schema.includes("impasse_brief"));
  assert.ok(!schema.includes("impasse_answer"));
  assert.ok(!schema.includes('"propose"'));
  for (const id of ["ben", "cy"]) t.move(rep(id), { ...brief(), issue: "Other issue" } as Action);
  t.move(person("ada"), guidance());
  const view = JSON.stringify(participantImpasse(t.state, "ben", inputs));
  assert.ok(!view.includes("KEEP_PRIVATE_MARKER"));
  assert.ok(!view.includes("ADA_SECRET"));
});
test("runner prepares all check-ins without advancing bargaining turns and resumes after guidance", async () => {
  const t = setup(1);
  const trial = createAITrial("Impasse test", t.state, inputs, DEFAULT_MODEL_SETTINGS, 12);
  const fake = async (request: { input: { content: string }[] }) => {
    const c = JSON.parse(request.input[0].content);
    return {
      status: "completed",
      action: c.venue.status === "preparing_impasse" ? brief(c.private.impasse.id) : { type: "pass" },
      responseId: null,
      returnedModel: null,
      usage: null,
    } as ModelResult;
  };
  await runAITrial(trial, { save: () => {}, call: fake });
  assert.equal(trial.state.status, "awaiting_impasse");
  assert.equal(trial.turnIndex, 3);
  assert.equal(trial.calls.length, 6);
  const resumed = JSON.parse(JSON.stringify(trial));
  for (const id of ["ada", "ben", "cy"])
    assert.equal(answerParticipant(resumed, id, guidance()).accepted, true);
  await runAITrial(resumed, { save: () => {}, call: fake });
  assert.equal(resumed.state.status, "no_agreement");
  assert.equal(resumed.turnIndex, 6);
  let replay = t.start;
  for (const e of resumed.state.events)
    replay = reduceAssembly(
      replay,
      {
        actor: e.actor,
        commandId: e.commandId,
        expectedRevision: e.expectedRevision,
        receivedAt: e.receivedAt,
      },
      e.action,
    ).state;
  assert.equal(canonical(replay), canonical(resumed.state));
});

test("unchanged support skips are venue actions; new arguments and withdrawals require reassessment", () => {
  const t = setup(5);
  t.move(rep("ada"), propose());
  t.move(rep("ben"), support());
  assert.equal(canSkipSupportedTurn(t.state, "rep-ben"), true);
  t.move(rep("ben"), { type: "skip_supported", representativeId: "rep-ben" }, false);
  t.move(venue, { type: "skip_supported", representativeId: "rep-ben" });
  assert.equal(canSkipSupportedTurn(JSON.parse(JSON.stringify(t.state)), "rep-ben"), true);
  t.move(rep("cy"), {
    type: "statement",
    proposalId: "p-one",
    text: "New substantive objection",
  });
  assert.equal(canSkipSupportedTurn(t.state, "rep-ben"), false);
  t.move(venue, { type: "skip_supported", representativeId: "rep-ben" }, false);
  t.move(rep("ben"), { type: "pass" });
  assert.equal(canSkipSupportedTurn(t.state, "rep-ben"), true);
  t.move(rep("cy"), {
    type: "withdraw",
    proposalId: "p-one",
    mandateVersion: 1,
  });
  assert.equal(canSkipSupportedTurn(t.state, "rep-ben"), false);
});
test("new package, mandate version or own participant follow-up prevents skipping", () => {
  const t = setup(5);
  t.move(rep("ada"), propose());
  t.move(rep("ben"), support());
  const changed = structuredClone(t.state);
  changed.mandates.ben.version++;
  assert.equal(canSkipSupportedTurn(changed, "rep-ben"), false);
  t.move(rep("ben"), {
    type: "escalate",
    proposalId: "p-one",
    mandateVersion: 1,
    escalationId: "skip-check",
    question: "Need permission",
  });
  assert.equal(canSkipSupportedTurn(t.state, "rep-ben"), false);
  t.move(person("ben"), {
    type: "decide",
    escalationId: "skip-check",
    decision: "approve",
    explanation: "Own feedback",
  });
  assert.equal(canSkipSupportedTurn(t.state, "rep-ben"), false);
  t.move(rep("ben"), support());
  assert.equal(canSkipSupportedTurn(t.state, "rep-ben"), true);
  t.move(rep("ada"), propose("new-package"));
  assert.equal(canSkipSupportedTurn(t.state, "rep-ben"), false);
});

function amendmentTrial() {
  const t = setup(3, true);
  freeze(t);
  t.move(person("ada"), ratify());
  t.move(person("ben"), ratify("review-1", "request_changes"));
  t.move(person("cy"), ratify());
  return t;
}
test("amendment requester proposes first, then every delegate assesses including proposer", async () => {
  const t = amendmentTrial();
  t.move(rep("ada"), propose("wrong-turn"), false);
  const trial = createAITrial("Amendment scheduling", t.start, inputs, DEFAULT_MODEL_SETTINGS, 12, 12);
  trial.state = structuredClone(t.state);
  assert.equal(nextRepresentative(trial), "rep-ben");
  const speakers: string[] = [];
  await runAITrial(trial, {
    save: () => {},
    call: async (request) => {
      const c = JSON.parse(request.input[0].content);
      speakers.push(nextRepresentative(trial));
      return {
        status: "completed",
        action:
          c.venue.amendment.stage === "proposing"
            ? propose(c.nextIds.proposalId)
            : support(c.venue.currentProposal.id),
        responseId: null,
        returnedModel: null,
        usage: null,
      } as ModelResult;
    },
  });
  assert.deepEqual(speakers, ["rep-ben", "rep-ada", "rep-ben", "rep-cy"]);
  assert.equal(trial.state.status, "ratifying");
  assert.equal(currentReview(trial.state)?.id, "review-2");
  assert.deepEqual(currentReview(trial.state)?.responses, {});
  assert.equal(trial.state.outcome, null);
});
test("amendment candidate stays fixed and dissent ends in fallback only after a complete assessment", () => {
  const t = amendmentTrial();
  t.move(rep("ben"), propose("amended"));
  t.move(rep("ada"), propose("another"), false);
  assert.ok(
    !JSON.stringify(
      buildModelRequest(buildDelegateContext(t.state, "rep-ada", inputs), DEFAULT_MODEL_SETTINGS).text
        .format.schema,
    ).includes('"propose"'),
  );
  t.move(rep("ada"), support("amended"));
  assert.equal(canSkipSupportedTurn(t.state, "rep-ada"), false);
  t.move(rep("ada"), support("amended"), false);
  t.move(rep("ben"), {
    type: "statement",
    proposalId: "amended",
    text: "I cannot support this revision.",
  });
  assert.equal(t.state.status, "negotiating");
  t.move(rep("cy"), support("amended"));
  assert.equal(t.state.status, "no_agreement");
});
test("substantive clarification does not consume amendment assessment and authority replay is stable", () => {
  const t = amendmentTrial();
  t.move(rep("ben"), propose("amended"));
  t.move(rep("ada"), {
    type: "escalate",
    proposalId: "amended",
    mandateVersion: 1,
    escalationId: "amend-q",
    question: "May I accept this concession?",
  });
  assert.deepEqual(t.state.ratification?.amendment?.assessed, []);
  assert.equal(t.state.status, "awaiting_participant");
  t.move(person("ada"), {
    type: "decide",
    escalationId: "amend-q",
    decision: "approve",
    explanation: "Only this concession",
  });
  for (const id of ["ada", "ben", "cy"]) t.move(rep(id), support("amended"));
  assert.equal(t.state.status, "ratifying");
  assert.deepEqual(currentReview(t.state)?.responses, {});
  let replay = t.start;
  for (const e of t.state.events)
    replay = reduceAssembly(
      replay,
      {
        actor: e.actor,
        commandId: e.commandId,
        expectedRevision: e.expectedRevision,
        receivedAt: e.receivedAt,
      },
      e.action,
    ).state;
  assert.equal(canonical(replay), canonical(t.state));
});

for (const decision of ["approve", "decline"] as const) {
  test(`protected amendment: ${decision} controls support without changing the mandate or ratifying`, () => {
    const t = setup(3, true);
    t.state.mandates.ada.minimums = { arts: 20000 };
    freeze(t);
    t.move(person("ada"), ratify());
    t.move(person("ben"), ratify("review-1", "request_changes"));
    t.move(person("cy"), ratify());
    t.move(rep("ben"), {
      type: "propose",
      proposalId: "amended-protected",
      allocation: { meals: 30000, arts: 15000, sport: 12500 },
      explanation: "Reduce a protected allocation",
    });
    t.move(rep("ada"), support("amended-protected"), false);
    t.move(rep("ada"), {
      type: "escalate",
      proposalId: "amended-protected",
      mandateVersion: 1,
      escalationId: "protected-q",
      question: "May I accept the reduction?",
    });
    t.move(person("ada"), {
      type: "decide",
      escalationId: "protected-q",
      decision,
      explanation: "Simulated permission decision",
    });
    assert.deepEqual(t.state.mandates.ada.minimums, { arts: 20000 });
    t.move(rep("ada"), support("amended-protected"), decision === "approve");
    if (decision === "decline")
      t.move(rep("ada"), {
        type: "statement",
        proposalId: "amended-protected",
        text: "Permission refused; I cannot support.",
      });
    assert.equal(t.state.status, "negotiating");
    for (const id of ["ben", "cy"]) t.move(rep(id), support("amended-protected"));
    assert.equal(t.state.status, decision === "approve" ? "ratifying" : "no_agreement");
    if (decision === "approve") {
      assert.deepEqual(currentReview(t.state)?.responses, {});
      assert.equal(t.state.outcome, null);
    } else assert.equal(t.state.outcome?.kind, "fallback");
  });
}
