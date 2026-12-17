import type { DelegateContext } from "./context";
import {
  DELEGATE_PROMPT,
  DELEGATE_PROMPT_VERSION,
  RATIFICATION_PROMPT,
  ROUND_REVIEW_PROMPT,
  COMPARISON_PROMPT,
} from "./prompt";

export interface ModelSettings {
  model: string;
  reasoning: "high";
  maxOutputTokens: number;
  maxInputBytes: number;
  timeoutMs: number;
}
export const DEFAULT_MODEL_SETTINGS: ModelSettings = {
  model: "gpt-6-astra",
  reasoning: "high",
  maxOutputTokens: 4000,
  maxInputBytes: 100000,
  timeoutMs: 180000,
};
const object = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const string = { type: "string" };
export function responseSchema(context: DelegateContext) {
  const proposal = { proposalId: string };
  const mandateVersion = { type: "integer" };
  const action = (type: string, properties: Record<string, unknown> = {}) =>
    object({ type: { type: "string", enum: [type] }, ...properties });
  const allocation = object(
    Object.fromEntries(context.venue.options.map((o) => [o.id, { type: "integer" }])),
  );
  if (context.venue.comparison?.stage === "drafting")
    return object({
      action: {
        anyOf: [
          action("propose", { ...proposal, allocation, explanation: string }),
          ...(context.venue.comparison.originalId ? [action("pass")] : []),
        ],
      },
      privateNote: string,
    });
  if (context.venue.comparison?.stage === "assessing")
    return object({
      action: {
        anyOf: [
          action("assess_candidates", {
            reviewId: string,
            mandateVersion,
            verdicts: object(
              Object.fromEntries(
                context.venue.comparison.candidates.map((p) => [
                  p.id,
                  object({ acceptable: { type: "boolean" }, explanation: string }),
                ]),
              ),
            ),
          }),
          action("escalate", { ...proposal, mandateVersion, escalationId: string, question: string }),
        ],
      },
      privateNote: string,
    });
  if (context.venue.status === "preparing_impasse")
    return object({
      action: action("impasse_brief", {
        impasseId: string,
        mandateVersion,
        issue: string,
        question: string,
        suggestedCompromise: string,
        requestedLeeway: string,
      }),
      privateNote: string,
    });
  return object({
    action: {
      anyOf: [
        action("propose", {
          ...proposal,
          allocation: object(
            Object.fromEntries(context.venue.options.map((o) => [o.id, { type: "integer" }])),
          ),
          explanation: string,
        }),
        action("statement", { ...proposal, text: string }),
        context.venue.ratification
          ? action("support", {
              ...proposal,
              mandateVersion,
              explanation: string,
            })
          : action("endorse", { ...proposal, mandateVersion }),
        action("withdraw", { ...proposal, mandateVersion }),
        action("escalate", {
          ...proposal,
          mandateVersion,
          escalationId: string,
          question: string,
        }),
        action("pass"),
      ].filter((_, index) => context.venue.amendment?.stage !== "assessing" || index !== 0),
    },
    privateNote: string,
  });
}
export function buildModelRequest(context: DelegateContext, settings: ModelSettings) {
  const input = JSON.stringify(context);
  if (Buffer.byteLength(input, "utf8") > settings.maxInputBytes)
    throw new Error("Delegate context exceeds the configured input limit; no request sent.");
  return {
    model: settings.model,
    reasoning: { effort: settings.reasoning },
    store: false,
    max_output_tokens: settings.maxOutputTokens,
    instructions:
      (context.venue.ratification?.revisionComparison
        ? COMPARISON_PROMPT
        : context.venue.ratification?.roundLimitReview
          ? ROUND_REVIEW_PROMPT
          : context.venue.ratification
            ? RATIFICATION_PROMPT
            : DELEGATE_PROMPT) +
      (context.venue.amendment
        ? "\nAmendment procedure: in proposing stage, use your principal's private review feedback to propose the requested revision before others assess it. Respect the requested scope. In assessing stage the candidate is fixed for one complete pass: do not counterpropose. Explicitly support if acceptable, otherwise explain dissent with a statement or seek substantive permission. Proposing did not count as support; assess even if you proposed it. All delegates get a turn; unanimous support opens fresh human ratification, otherwise this bounded extension ends in fallback. No earlier human approval transfers to the revision."
        : ""),
    input: [{ role: "user", content: input }],
    text: {
      format: {
        type: "json_schema",
        name: "assembly_delegate_action",
        strict: true,
        schema: responseSchema(context),
      },
    },
  };
}
export interface ModelResult {
  status: "completed" | "incomplete" | "refused" | "invalid";
  action?: unknown;
  privateNote?: string;
  responseId: string | null;
  returnedModel: string | null;
  usage: {
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    cachedInputTokens: number;
  } | null;
  problem?: string;
}
export function parseModelResponse(payload: unknown): ModelResult {
  if (!payload || typeof payload !== "object") throw new Error("Invalid model response envelope.");
  const p = payload as Record<string, unknown>;
  const usage = p.usage as
    | {
        input_tokens?: number;
        output_tokens?: number;
        output_tokens_details?: { reasoning_tokens?: number };
        input_tokens_details?: { cached_tokens?: number };
      }
    | undefined;
  const base = {
    responseId: typeof p.id === "string" ? p.id : null,
    returnedModel: typeof p.model === "string" ? p.model : null,
    usage:
      usage && Number.isSafeInteger(usage.input_tokens) && Number.isSafeInteger(usage.output_tokens)
        ? {
            inputTokens: usage.input_tokens!,
            outputTokens: usage.output_tokens!,
            reasoningTokens: usage.output_tokens_details?.reasoning_tokens ?? 0,
            cachedInputTokens: usage.input_tokens_details?.cached_tokens ?? 0,
          }
        : null,
  };
  if (p.status !== "completed")
    return {
      ...base,
      status: "incomplete",
      problem: `Response status: ${String(p.status)}. No partial action applied.`,
    };
  const parts = (Array.isArray(p.output) ? p.output : []).flatMap(
    (item: { type?: string; content?: { type?: string; text?: string }[] }) =>
      item.type === "message" && Array.isArray(item.content) ? item.content : [],
  );
  if (parts.some((part) => part.type === "refusal"))
    return {
      ...base,
      status: "refused",
      problem: "Model refused to return an action.",
    };
  const text = parts
    .filter((part) => part.type === "output_text")
    .map((part) => part.text ?? "")
    .join("");
  try {
    const parsed = JSON.parse(text);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Object.keys(parsed).sort().join(",") !== "action,privateNote" ||
      typeof parsed.privateNote !== "string" ||
      parsed.privateNote.length > 4000
    )
      throw new Error("Unexpected output shape.");
    return {
      ...base,
      status: "completed",
      action: parsed.action,
      privateNote: parsed.privateNote,
    };
  } catch {
    return {
      ...base,
      status: "invalid",
      problem: "Invalid structured output; no action applied.",
    };
  }
}

export { DELEGATE_PROMPT_VERSION };
