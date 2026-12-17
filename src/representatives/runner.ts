import { canSkipSupportedTurn } from "../negotiation/scheduling";
import { currentImpasse } from "../ratification/ratification";
import {
  RATIFICATION_PROMPT_VERSION,
  ROUND_REVIEW_PROMPT_VERSION,
  COMPARISON_PROMPT_VERSION,
} from "./prompt";
import { activeComparison, leadingCandidates } from "../ratification/comparison";
import { buildDelegateContext, type DelegateInputs } from "./context";
import {
  buildModelRequest,
  type ModelSettings,
  type ModelResult,
  DELEGATE_PROMPT_VERSION,
} from "./representative";
import { reduceAssembly } from "../negotiation/reducer";
import type { Action, Actor, AssemblyState } from "../mandates/types";

export type ModelRequest = ReturnType<typeof buildModelRequest>;
export interface AICall {
  number: number;
  representativeId: string;
  label: string;
  status: "pending" | "completed" | "failed";
  request?: ModelRequest;
  startedAt: string;
  finishedAt?: string;
  result?: ModelResult;
  error?: string;
  eventSequence?: number;
}
export interface AITrial {
  formatVersion: 1;
  kind: "assembly-ai-trial";
  promptVersion: string;
  label: string;
  initialState: AssemblyState;
  state: AssemblyState;
  inputs: DelegateInputs;
  settings: ModelSettings;
  limits: { maxCalls: number; maxInvalidPerTurn: number };
  seed: number;
  turnIndex: number;
  // A participant reply grants their delegate one follow-up, without consuming
  // the next scheduled speaker's turn. Optional for older checkpoints.
  returningRepresentativeId?: string;
  invalidThisTurn: number;
  calls: AICall[];
  stopReason: string | null;
}
export function promptVersionFor(state: AssemblyState) {
  return state.rules.ratification?.revisionComparison
    ? COMPARISON_PROMPT_VERSION
    : state.rules.ratification?.roundLimitReview
      ? ROUND_REVIEW_PROMPT_VERSION
      : state.rules.ratification?.amendmentAssessment
        ? "assembly-delegate-5"
        : state.rules.ratification
          ? RATIFICATION_PROMPT_VERSION
          : DELEGATE_PROMPT_VERSION;
}
export function createAITrial(
  label: string,
  state: AssemblyState,
  inputs: DelegateInputs,
  settings: ModelSettings,
  maxCalls = 12,
  seed = 17,
): AITrial {
  if (
    !Number.isInteger(maxCalls) ||
    maxCalls < 1 ||
    maxCalls > 100 ||
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed > 0xffffffff
  )
    throw new Error("Invalid run limit or seed.");
  if (settings.model !== "gpt-6-astra" || settings.reasoning !== "high")
    throw new Error(
      "This first adapter is configured for gpt-6-astra/high; change deliberately with compatibility tests.",
    );
  if (
    !Number.isInteger(settings.maxOutputTokens) ||
    settings.maxOutputTokens < 1000 ||
    settings.maxOutputTokens > 16000 ||
    !Number.isInteger(settings.maxInputBytes) ||
    settings.maxInputBytes < 1000 ||
    settings.maxInputBytes > 200000 ||
    !Number.isInteger(settings.timeoutMs) ||
    settings.timeoutMs < 1000 ||
    settings.timeoutMs > 300000
  )
    throw new Error("Invalid request limits.");
  if (state.events.length || state.status !== "negotiating")
    throw new Error("A new AI trial needs a fresh initial assembly.");
  for (const m of state.members)
    if (typeof inputs.privateBriefs[m.id] !== "string")
      throw new Error(`Missing private brief for ${m.id}.`);
  for (const o of state.rules.options)
    if (typeof inputs.optionDetails[o.id] !== "string")
      throw new Error(`Missing public description for ${o.id}.`);
  return structuredClone({
    formatVersion: 1,
    kind: "assembly-ai-trial",
    promptVersion: promptVersionFor(state),
    label,
    initialState: state,
    state,
    inputs,
    settings,
    limits: { maxCalls, maxInvalidPerTurn: 2 },
    seed,
    turnIndex: 0,
    invalidThisTurn: 0,
    calls: [],
    stopReason: null,
  });
}
/** Seat positions in first-round speaking order, drawn from the run's seed. */
export function speakingOrder(seed: number, count: number): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  let value = seed || 1;
  for (let i = count - 1; i > 0; i--) {
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    const j = (value >>> 0) % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}
export function nextRepresentative(trial: AITrial): string {
  const comparison = activeComparison(trial.state);
  if (comparison) {
    const id =
      comparison.stage === "drafting"
        ? comparison.requesters.find((id) => !comparison.drafted[id])
        : trial.state.members.find((m) => !comparison.assessments[m.id])?.id;
    const member = trial.state.members.find((m) => m.id === id);
    if (!member || comparison.stage === "selecting")
      throw new Error("Candidate selection is due; no model call is needed.");
    return member.representativeId;
  }
  if (trial.state.status === "preparing_impasse") {
    const i = currentImpasse(trial.state)!;
    const member = trial.state.members.find((m) => !i.briefs[m.id]);
    if (!member) throw new Error("All impasse briefs are prepared.");
    return member.representativeId;
  }
  if (trial.returningRepresentativeId) {
    if (!trial.state.members.some((m) => m.representativeId === trial.returningRepresentativeId))
      throw new Error("Unknown returning representative.");
    return trial.returningRepresentativeId;
  }
  const amendment = trial.state.ratification?.amendment;
  if (amendment && amendment.stage !== "complete") {
    const id =
      amendment.stage === "proposing"
        ? amendment.proposers[0]
        : trial.state.members.find((m) => !amendment.assessed.includes(m.id))?.id;
    const member = trial.state.members.find((m) => m.id === id);
    if (!member) throw new Error("Missing amendment assessment speaker.");
    return member.representativeId;
  }
  const representatives = trial.state.members.map((m) => m.representativeId);
  const order = speakingOrder(trial.seed, representatives.length).map((i) => representatives[i]);
  // Rotate first speaker each round; each member still gets one turn per round.
  const round = Math.floor(trial.turnIndex / order.length);
  return order[((trial.turnIndex % order.length) + round) % order.length];
}
export function requestForNextDelegate(trial: AITrial) {
  const representativeId = nextRepresentative(trial);
  const context = buildDelegateContext(trial.state, representativeId, trial.inputs);
  const ownNotes = trial.calls
    .filter((c) => c.representativeId === representativeId && c.result?.privateNote)
    .map((c) => ({ turn: c.number, note: c.result!.privateNote! }));
  // Construct this field from a filtered list, never from the full call history.
  const enriched = {
    ...context,
    private: { ...context.private, previousDecisionNotes: ownNotes },
  };
  return {
    representativeId,
    label: context.identity.label,
    request: buildModelRequest(enriched, trial.settings),
  };
}
function action(trial: AITrial, actor: Actor, value: unknown) {
  const result = reduceAssembly(
    trial.state,
    {
      commandId: `ai-event-${trial.state.events.length + 1}`,
      expectedRevision: trial.state.revision,
      receivedAt: new Date().toISOString(),
      actor,
    },
    value,
  );
  trial.state = result.state;
  return result.record;
}
/** Explicit, replayable upgrade for a saved trial paused under the older rules. */
export function upgradeRoundReview(trial: AITrial) {
  if (trial.calls.some((c) => c.status === "pending"))
    throw new Error("Wait for the active request before upgrading this review.");
  const record = action(trial, { role: "scheduler", id: "venue" }, { type: "upgrade_round_review" });
  if (record.accepted) {
    trial.promptVersion = promptVersionFor(trial.state);
    trial.stopReason = "awaiting_all_principals_ratification";
    delete trial.returningRepresentativeId;
    trial.invalidThisTurn = 0;
  }
  return record;
}
export function answerParticipant(trial: AITrial, memberId: string, value: Action) {
  if (
    value.type !== "decide" &&
    value.type !== "revise_mandate" &&
    value.type !== "ratify" &&
    value.type !== "impasse_answer"
  )
    throw new Error("Only a participant decision or mandate revision is accepted here.");
  const record = action(trial, { role: "participant", id: memberId }, value);
  if (record.accepted) {
    trial.stopReason = null;
    if (value.type === "ratify" || value.type === "impasse_answer")
      delete trial.returningRepresentativeId;
    else
      trial.returningRepresentativeId = trial.state.members.find(
        (m) => m.id === memberId,
      )!.representativeId;
    trial.invalidThisTurn = 0;
  }
  return record;
}
export interface RunDependencies {
  call: (request: ModelRequest, settings: ModelSettings) => Promise<ModelResult>;
  save: (trial: AITrial) => void | Promise<void>;
  progress?: (message: string) => void;
  /** Yield between calls for a persisted interactive runner. Never raises the total budget. */
  maxCallsThisInvocation?: number;
}
export async function runAITrial(trial: AITrial, dependencies: RunDependencies): Promise<void> {
  const invocationLimit = dependencies.maxCallsThisInvocation;
  if (invocationLimit !== undefined && (!Number.isInteger(invocationLimit) || invocationLimit < 1))
    throw new Error("Invalid per-invocation call limit.");
  const startingCalls = trial.calls.length;
  if (trial.promptVersion !== promptVersionFor(trial.state))
    throw new Error("Prompt changed since checkpoint; start a new run for a comparable experiment.");
  if (trial.calls.some((c) => c.status === "pending"))
    throw new Error(
      "A checkpoint contains an unresolved API request. Inspect it before explicitly marking it failed and retrying; it may already have been billed.",
    );
  if (trial.state.status === "paused")
    action(trial, { role: "scheduler", id: "venue" }, { type: "resume" });
  trial.stopReason = null;
  while (true) {
    if (trial.state.status === "agreed" || trial.state.status === "no_agreement") {
      trial.stopReason = "finished";
      break;
    }
    if (trial.state.status === "awaiting_impasse") {
      trial.stopReason = "awaiting_all_principals_guidance";
      break;
    }
    if (trial.state.status === "ratifying") {
      trial.stopReason = "awaiting_all_principals_ratification";
      break;
    }
    if (trial.state.status === "awaiting_participant") {
      trial.stopReason = "awaiting_participant";
      break;
    }
    if (activeComparison(trial.state)?.stage === "selecting") {
      const tied = leadingCandidates(trial.state),
        original = trial.state.ratification!.comparison!.originalId;
      const count = original && tied.includes(original) ? 1 : tied.length;
      // Rejection sampling avoids modulo bias. The accepted command records the
      // draw once; event replay/reconnect never draws again. No model call needed.
      const ceiling = Math.floor(0x100000000 / count) * count;
      let value = 0;
      if (count > 1)
        do {
          value = globalThis.crypto.getRandomValues(new Uint32Array(1))[0];
        } while (value >= ceiling);
      const selected = action(
        trial,
        { role: "scheduler", id: "venue" },
        { type: "select_candidate", drawIndex: value % count },
      );
      if (!selected.accepted) {
        trial.stopReason = selected.reason;
        break;
      }
      delete trial.returningRepresentativeId;
      await dependencies.save(trial);
      continue;
    }
    if (
      !trial.state.ratification &&
      trial.state.representativeMoves >= trial.state.rules.maxRepresentativeMoves
    ) {
      action(trial, { role: "scheduler", id: "venue" }, { type: "close", reason: "move_limit" });
      trial.stopReason = "finished";
      break;
    }
    if (trial.calls.length >= trial.limits.maxCalls) {
      trial.stopReason = "call_limit_reached; no fallback triggered";
      break;
    }
    if (trial.invalidThisTurn >= trial.limits.maxInvalidPerTurn) {
      trial.stopReason = "invalid_action_limit; review before continuing";
      break;
    }
    if (invocationLimit !== undefined && trial.calls.length - startingCalls >= invocationLimit) {
      trial.stopReason = "step_complete";
      break;
    }
    const scheduled = nextRepresentative(trial);
    if (!trial.returningRepresentativeId && canSkipSupportedTurn(trial.state, scheduled)) {
      const skipped = action(
        trial,
        { role: "scheduler", id: "venue" },
        { type: "skip_supported", representativeId: scheduled },
      );
      if (!skipped.accepted) {
        trial.stopReason = skipped.reason;
        break;
      }
      trial.turnIndex++;
      trial.invalidThisTurn = 0;
      dependencies.progress?.(
        `SKIPPED: ${scheduled} already supports unchanged package; no model call.`,
      );
      await dependencies.save(trial);
      continue;
    }
    let next: ReturnType<typeof requestForNextDelegate>;
    try {
      next = requestForNextDelegate(trial);
    } catch (error) {
      trial.stopReason = error instanceof Error ? error.message : "Context construction failed";
      break;
    }
    const entry: AICall = {
      number: trial.calls.length + 1,
      representativeId: next.representativeId,
      label: next.label,
      status: "pending",
      request: next.request,
      startedAt: new Date().toISOString(),
    };
    trial.calls.push(entry);
    await dependencies.save(trial); // Persist reservation BEFORE the potentially billable request.
    dependencies.progress?.(
      `Call ${entry.number}/${trial.limits.maxCalls}: ${entry.label} (${trial.settings.model}, ${trial.settings.reasoning})`,
    );
    try {
      entry.result = await dependencies.call(next.request, trial.settings);
      entry.status = "completed";
      entry.finishedAt = new Date().toISOString();
      if (entry.result.status !== "completed") {
        trial.stopReason = entry.result.problem ?? entry.result.status;
        action(
          trial,
          { role: "scheduler", id: "venue" },
          { type: "pause", reason: "Model did not return a complete action." },
        );
        await dependencies.save(trial);
        break;
      }
      const record = action(
        trial,
        { role: "representative", id: entry.representativeId },
        entry.result.action,
      );
      entry.eventSequence = record.sequence;
      if (record.accepted) {
        if ((entry.result.action as Action)?.type === "impasse_brief") {
          /* Preparation does not advance bargaining order. */
        } else if (trial.returningRepresentativeId) delete trial.returningRepresentativeId;
        else trial.turnIndex++;
        trial.invalidThisTurn = 0;
      } else trial.invalidThisTurn++;
      dependencies.progress?.(
        `${record.accepted ? "ACCEPTED" : "REJECTED"}: ${(entry.result.action as { type?: string })?.type ?? "invalid action"}. ${record.reason}`,
      );
    } catch (error) {
      entry.status = "failed";
      entry.finishedAt = new Date().toISOString();
      entry.error = error instanceof Error ? error.message : "Model request failed";
      trial.stopReason = entry.error;
      action(
        trial,
        { role: "scheduler", id: "venue" },
        {
          type: "pause",
          reason: "API failure; outcome/billing may be uncertain. No automatic retry.",
        },
      );
      await dependencies.save(trial);
      break;
    }
    await dependencies.save(trial);
  }
  await dependencies.save(trial);
}
