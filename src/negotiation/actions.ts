import { validateAllocation } from "../mandates/rules";
import { validateMandate } from "../mandates/mandates";
import type { Action, AssemblyRules, Mandate } from "../mandates/types";

export function validId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-z][a-z0-9-]{0,79}$/.test(value) &&
    !["constructor", "prototype", "__proto__"].includes(value)
  );
}
export function parseAction(rules: AssemblyRules, input: unknown): Action {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Action must be an object.");
  const a = input as Record<string, unknown>;
  const shapes: Record<string, string[]> = {
    impasse_brief: [
      "impasseId",
      "mandateVersion",
      "issue",
      "question",
      "suggestedCompromise",
      "requestedLeeway",
    ],
    impasse_answer: ["impasseId", "decision", "explanation", "mandate"],
    skip_supported: ["representativeId"],
    support: ["proposalId", "mandateVersion", "explanation"],
    checkpoint: [],
    upgrade_round_review: [],
    assess_candidates: ["reviewId", "mandateVersion", "verdicts"],
    select_candidate: ["drawIndex"],
    ratify: ["reviewId", "decision", "explanation", "representation"],
    propose: ["proposalId", "allocation", "explanation"],
    statement: ["proposalId", "text"],
    endorse: ["proposalId", "mandateVersion"],
    withdraw: ["proposalId", "mandateVersion"],
    escalate: ["escalationId", "proposalId", "mandateVersion", "question"],
    decide: ["escalationId", "decision", "explanation"],
    revise_mandate: ["escalationId", "mandate", "explanation"],
    pass: [],
    close: ["reason"],
    pause: ["reason"],
    resume: [],
  };
  if (typeof a.type !== "string" || !Object.hasOwn(shapes, a.type))
    throw new Error("Unknown action type.");
  const keys = ["type", ...shapes[a.type]];
  if (Object.keys(a).length !== keys.length || keys.some((k) => !Object.hasOwn(a, k)))
    throw new Error("Missing or unexpected action fields. Identity belongs in the trusted envelope.");
  for (const key of ["proposalId", "escalationId", "reviewId", "impasseId", "representativeId"])
    if (key in a && !validId(a[key])) throw new Error(`Invalid ${key}.`);
  for (const key of [
    "text",
    "explanation",
    "question",
    "reason",
    "issue",
    "suggestedCompromise",
    "requestedLeeway",
  ])
    if (
      key in a &&
      (typeof a[key] !== "string" || !(a[key] as string).trim() || (a[key] as string).length > 4000)
    )
      throw new Error(`Invalid ${key}.`);
  if ("mandateVersion" in a && (!Number.isSafeInteger(a.mandateVersion) || Number(a.mandateVersion) < 1))
    throw new Error("Invalid mandate version.");
  if (
    a.type === "ratify" &&
    (!["approve", "request_changes", "give_guidance", "reject", "extend"].includes(String(a.decision)) ||
      !["yes", "no", "unsure"].includes(String(a.representation)))
  )
    throw new Error("Invalid ratification response.");
  if (a.type === "impasse_answer") {
    if (a.decision !== "keep" && a.decision !== "revise") throw new Error("Invalid impasse decision.");
    if (a.decision === "keep" && a.mandate !== null)
      throw new Error("Keeping instructions cannot change a mandate.");
    if (a.decision === "revise") validateMandate(rules, a.mandate as Mandate);
  }
  if (a.type === "propose") validateAllocation(rules, a.allocation);
  if (a.type === "select_candidate" && (!Number.isSafeInteger(a.drawIndex) || Number(a.drawIndex) < 0))
    throw new Error("Invalid recorded draw index.");
  if (a.type === "assess_candidates") {
    if (
      !a.verdicts ||
      typeof a.verdicts !== "object" ||
      Array.isArray(a.verdicts) ||
      Object.keys(a.verdicts).length > 7 ||
      Object.entries(a.verdicts).some(([id, value]) => {
        const v = value as Record<string, unknown> | null;
        return (
          !validId(id) ||
          !v ||
          typeof v !== "object" ||
          Array.isArray(v) ||
          Object.keys(v).sort().join(",") !== "acceptable,explanation" ||
          typeof v.acceptable !== "boolean" ||
          typeof v.explanation !== "string" ||
          !v.explanation.trim() ||
          v.explanation.length > 1500
        );
      })
    )
      throw new Error("Invalid candidate assessments.");
  }
  if (a.type === "decide" && a.decision !== "approve" && a.decision !== "decline")
    throw new Error("Invalid participant decision.");
  if (a.type === "close" && a.reason !== "move_limit") throw new Error("Invalid closing reason.");
  if (a.type === "revise_mandate") validateMandate(rules, a.mandate as Mandate);
  return structuredClone(a) as Action;
}
