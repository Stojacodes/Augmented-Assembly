import test from "node:test";
import assert from "node:assert/strict";
import { buildDelegateContext } from "../src/representatives/context";
import {
  requestForNextDelegate,
  nextRepresentative,
  runAITrial,
  answerParticipant,
  type AITrial,
} from "../src/representatives/runner";
import {
  buildModelRequest,
  parseModelResponse,
  DEFAULT_MODEL_SETTINGS,
  type ModelResult,
} from "../src/representatives/representative";
import { reduceAssembly } from "../src/negotiation/reducer";
import { canonical } from "../src/replay/records";
import { inventedTrial } from "../examples/ai-scenario";
import type { Action, Actor } from "../src/mandates/types";

const markers = {
  ada: "ADA-PRIVATE-ORCHID",
  ben: "BEN-PRIVATE-CEDAR",
  cy: "CY-PRIVATE-IRIS",
};
function move(t: AITrial, actor: Actor, action: Action) {
  t.state = reduceAssembly(
    t.state,
    {
      commandId: `test-${t.state.events.length + 1}`,
      expectedRevision: t.state.revision,
      receivedAt: "2026-09-16T12:00:00Z",
      actor,
    },
    action,
  ).state;
}
function privacy(t: AITrial) {
  for (const member of t.state.members) {
    const c = buildDelegateContext(t.state, member.representativeId, t.inputs);
    const request = buildModelRequest(c, t.settings);
    const text = JSON.stringify(request);
    for (const [id, marker] of Object.entries(markers))
      assert.equal(text.includes(marker), id === member.id);
    assert.equal("previous_response_id" in request, false);
    assert.equal("conversation" in request, false);
    assert.equal(request.store, false);
    assert.equal(c.identity.label, `${member.name}’s representative`);
  }
}
const proposed: Action = {
  type: "propose",
  proposalId: "package-one",
  allocation: { meals: 25000, arts: 20000, sport: 12500 },
  explanation: "A compromise",
};
const complete = (action: unknown): ModelResult => ({
  status: "completed",
  action,
  privateNote: "Relevant preference checked.",
  responseId: "resp-test",
  returnedModel: "gpt-6-astra",
  usage: {
    inputTokens: 500,
    outputTokens: 100,
    reasoningTokens: 50,
    cachedInputTokens: 0,
  },
});

test("separate request contexts preserve original-brief privacy and labels", () =>
  privacy(inventedTrial()));

test("private questions, participant answers and rejection explanations never enter another delegate's context", () => {
  const t = inventedTrial();
  move(t, { role: "representative", id: "rep-ben" }, proposed);
  move(
    t,
    { role: "representative", id: "rep-cy" },
    {
      type: "escalate",
      proposalId: "package-one",
      mandateVersion: 1,
      escalationId: "private-question",
      question: `Keep ${markers.cy} confidential; may I endorse?`,
    },
  );
  privacy(t);
  const a = JSON.stringify(buildDelegateContext(t.state, "rep-ada", t.inputs));
  assert.ok(a.includes("checking_with_participant"));
  assert.ok(!a.includes("private-question"));
  move(
    t,
    { role: "participant", id: "cy" },
    {
      type: "decide",
      escalationId: "private-question",
      decision: "approve",
      explanation: `Yes. ${markers.cy}`,
    },
  );
  move(
    t,
    { role: "representative", id: "rep-cy" },
    {
      type: "propose",
      proposalId: "invalid",
      allocation: { meals: 1 },
      explanation: markers.cy,
    },
  );
  privacy(t);
  const restored = JSON.parse(JSON.stringify(t)) as AITrial;
  privacy(restored);
});

test("request builder sends only this delegate's private decision notes after resume", () => {
  const t = inventedTrial();
  for (const member of t.state.members) {
    t.calls.push({
      number: t.calls.length + 1,
      representativeId: member.representativeId,
      label: member.name,
      status: "completed",
      startedAt: "2026-09-16T12:00:00Z",
      request: buildModelRequest(
        buildDelegateContext(t.state, member.representativeId, t.inputs),
        t.settings,
      ),
      result: {
        ...complete({ type: "pass" }),
        privateNote: `NOTE-${member.id}`,
      },
    });
  }
  for (let i = 0; i < 3; i++) {
    t.turnIndex = i;
    const request = requestForNextDelegate(JSON.parse(JSON.stringify(t)));
    const text = JSON.stringify(request.request);
    for (const member of t.state.members)
      assert.equal(
        text.includes(`NOTE-${member.id}`),
        member.representativeId === request.representativeId,
      );
  }
});

test("each round contains every delegate and rotates its first speaker reproducibly", () => {
  const t = inventedTrial(),
    orders: string[][] = [];
  for (let round = 0; round < 3; round++) {
    const order = [];
    for (let offset = 0; offset < 3; offset++) {
      t.turnIndex = round * 3 + offset;
      order.push(nextRepresentative(t));
    }
    assert.equal(new Set(order).size, 3);
    orders.push(order);
  }
  assert.notEqual(orders[0][0], orders[1][0]);
  const copy = JSON.parse(JSON.stringify(t));
  assert.equal(nextRepresentative(t), nextRepresentative(copy));
});

test("participant replies return control once, survive reload and invalid moves, then preserve normal order", async () => {
  for (const decision of ["approve", "decline"] as const) {
    const t = inventedTrial(2);
    move(t, { role: "representative", id: "rep-ada" }, proposed);
    move(
      t,
      { role: "representative", id: "rep-cy" },
      {
        type: "escalate",
        proposalId: "package-one",
        mandateVersion: 1,
        escalationId: "return-question",
        question: "Approve?",
      },
    );
    const scheduled = nextRepresentative(t);
    const answer: Action = {
      type: "decide",
      escalationId: "return-question",
      decision,
      explanation: "Simulated test answer",
    };
    assert.equal(answerParticipant(t, "ada", answer).accepted, false);
    assert.equal(t.returningRepresentativeId, undefined);
    assert.equal(answerParticipant(t, "cy", answer).accepted, true);
    const resumed = JSON.parse(JSON.stringify(t)) as AITrial;
    assert.equal(nextRepresentative(resumed), "rep-cy");
    let calls = 0;
    await runAITrial(resumed, {
      save: () => {},
      call: async () => {
        assert.equal(nextRepresentative(resumed), "rep-cy");
        return complete(
          ++calls === 1
            ? { type: "endorse", proposalId: "missing", mandateVersion: 1 }
            : decision === "approve"
              ? {
                  type: "endorse",
                  proposalId: "package-one",
                  mandateVersion: 1,
                }
              : { ...proposed, proposalId: "revised-package" },
        );
      },
    });
    assert.equal(calls, 2);
    assert.equal(resumed.turnIndex, t.turnIndex);
    assert.equal(resumed.returningRepresentativeId, undefined);
    assert.equal(nextRepresentative(resumed), scheduled);
    if (decision === "approve") assert.ok(resumed.state.endorsements.cy);
    else assert.equal(resumed.state.currentProposal?.id, "revised-package");
  }
});

test("runner checks every AI action and stops for the actual participant without inventing approval", async () => {
  const t = inventedTrial(12);
  let savedPending = false;
  await runAITrial(t, {
    save: (run) => {
      if (run.calls.at(-1)?.status === "pending") savedPending = true;
    },
    call: async (request) => {
      assert.ok(savedPending);
      const context = JSON.parse(request.input[0].content);
      if (!context.venue.currentProposal)
        return complete({
          ...proposed,
          proposalId: context.nextIds.proposalId,
        });
      if (context.private.mandate.requireFinalApproval)
        return complete({
          type: "escalate",
          proposalId: context.venue.currentProposal.id,
          mandateVersion: 1,
          escalationId: context.nextIds.escalationId,
          question: "May I approve this allocation?",
        });
      return complete({
        type: "endorse",
        proposalId: context.venue.currentProposal.id,
        mandateVersion: 1,
      });
    },
  });
  assert.equal(t.stopReason, "awaiting_participant");
  assert.equal(t.state.status, "awaiting_participant");
  assert.equal(t.state.outcome, null);
  assert.ok(!t.state.events.some((e) => e.actor.role === "participant"));
  const q = Object.values(t.state.escalations).find((e) => e.status === "pending")!;
  const wrong = answerParticipant(t, "ada", {
    type: "decide",
    escalationId: q.id,
    decision: "approve",
    explanation: "Wrong actor",
  });
  assert.equal(wrong.accepted, false);
  assert.equal(
    answerParticipant(t, "cy", {
      type: "decide",
      escalationId: q.id,
      decision: "approve",
      explanation: "Human test answer",
    }).accepted,
    true,
  );
  const resumed = JSON.parse(JSON.stringify(t)) as AITrial;
  await runAITrial(resumed, {
    save: () => {},
    call: async (request) => {
      const context = JSON.parse(request.input[0].content);
      return complete({
        type: "endorse",
        proposalId: context.venue.currentProposal.id,
        mandateVersion: context.private.mandate.version,
      });
    },
  });
  assert.equal(resumed.state.status, "agreed");
  assert.equal(Object.keys(resumed.state.endorsements).length, 3);
  assert.equal(
    resumed.state.events.filter((e) => e.actor.role === "participant" && e.accepted).length,
    1,
  );
});

test("invalid actions get bounded retries under the same trusted identity", async () => {
  const t = inventedTrial();
  const actors: string[] = [];
  await runAITrial(t, {
    save: () => {},
    call: async (request) => {
      actors.push(JSON.parse(request.input[0].content).identity.representativeId);
      return complete({ type: "revise_mandate", identity: "participant" });
    },
  });
  assert.equal(t.calls.length, 2);
  assert.equal(new Set(actors).size, 1);
  assert.ok(t.stopReason?.startsWith("invalid_action_limit"));
  assert.equal(t.state.revision, 0);
  assert.ok(t.state.events.every((e) => !e.accepted));
});

test("API call budget exhaustion does not mean no agreement", async () => {
  const t = inventedTrial(1);
  await runAITrial(t, {
    save: () => {},
    call: async () => complete({ type: "pass" }),
  });
  assert.equal(t.calls.length, 1);
  assert.ok(t.stopReason?.startsWith("call_limit"));
  assert.equal(t.state.outcome, null);
});

test("API errors pause, never silently substitute a model or retry", async () => {
  const t = inventedTrial();
  let calls = 0;
  await runAITrial(t, {
    save: () => {},
    call: async () => {
      calls++;
      throw new Error("HTTP 404 model_not_found");
    },
  });
  assert.equal(calls, 1);
  assert.equal(t.state.status, "paused");
  assert.equal(t.state.outcome, null);
  assert.equal(t.calls[0].status, "failed");
});

test("a persisted in-flight request requires operator resolution before resuming", async () => {
  const t = inventedTrial();
  t.calls.push({
    number: 1,
    ...requestForNextDelegate(t),
    status: "pending",
    startedAt: "2026-09-16T12:00:00Z",
  });
  await assert.rejects(
    runAITrial(t, {
      save: () => {},
      call: async () => complete({ type: "pass" }),
    }),
    /unresolved API request/,
  );
});

test("incomplete and refused responses cannot produce actions, usage is retained", () => {
  const usage = {
    input_tokens: 100,
    output_tokens: 300,
    output_tokens_details: { reasoning_tokens: 280 },
  };
  assert.equal(parseModelResponse({ status: "incomplete", usage, output: [] }).status, "incomplete");
  assert.equal(
    parseModelResponse({
      status: "completed",
      output: [{ type: "message", content: [{ type: "refusal", refusal: "No" }] }],
    }).status,
    "refused",
  );
  const good = parseModelResponse({
    id: "resp-one",
    model: "gpt-6-astra",
    status: "completed",
    usage,
    output: [
      {
        type: "message",
        content: [
          {
            type: "output_text",
            text: JSON.stringify({
              action: { type: "pass" },
              privateNote: "No useful move",
            }),
          },
        ],
      },
    ],
  });
  assert.deepEqual(good.action, { type: "pass" });
  assert.equal(good.usage?.reasoningTokens, 280);
  assert.equal(parseModelResponse({ status: "completed", output: [] }).status, "invalid");
});

test("model requests use a strict schema and no shared conversation", () => {
  const { request } = requestForNextDelegate(inventedTrial());
  assert.equal(request.model, DEFAULT_MODEL_SETTINGS.model);
  assert.equal(request.reasoning.effort, "high");
  assert.equal(request.store, false);
  assert.equal(request.text.format.strict, true);
  assert.ok(!("temperature" in request));
  assert.ok(!("previous_response_id" in request));
  assert.ok(!("conversation" in request));
});

test("AI run event history still replays through the deterministic venue", async () => {
  const t = inventedTrial(1);
  await runAITrial(t, { save: () => {}, call: async () => complete(proposed) });
  let state = t.initialState;
  for (const e of t.state.events)
    state = reduceAssembly(
      state,
      {
        actor: e.actor,
        commandId: e.commandId,
        expectedRevision: e.expectedRevision,
        receivedAt: e.receivedAt,
      },
      e.action,
    ).state;
  assert.equal(canonical(state), canonical(t.state));
});
