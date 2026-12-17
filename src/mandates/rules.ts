import type { Allocation, AssemblyRules } from "./types";

export function validateRules(rules: AssemblyRules): void {
  if (
    rules.ratification?.revisionComparison !== undefined &&
    (typeof rules.ratification.revisionComparison !== "boolean" ||
      (rules.ratification.revisionComparison && !rules.ratification.roundLimitReview))
  )
    throw new Error("Revision comparison requires round-limit human review.");
  if (
    rules.ratification?.roundLimitReview !== undefined &&
    typeof rules.ratification.roundLimitReview !== "boolean"
  )
    throw new Error("Round-limit review must be a boolean.");
  if (
    rules.ratification &&
    [rules.ratification.initialRounds, rules.ratification.extensionRounds].some(
      (n) => !Number.isSafeInteger(n) || n < 1 || n > 20,
    )
  )
    throw new Error("Ratification rounds must be integers from 1 to 20.");
  if (
    rules.ratification?.amendmentAssessment !== undefined &&
    typeof rules.ratification.amendmentAssessment !== "boolean"
  )
    throw new Error("Amendment assessment must be a boolean.");
  if (!Number.isSafeInteger(rules.budgetPence) || rules.budgetPence <= 0)
    throw new Error("Budget must be a positive integer number of pence.");
  if (
    !rules.options.length ||
    new Set(rules.options.map((o) => o.id)).size !== rules.options.length ||
    rules.options.some((o) => !/^[a-z][a-z0-9-]*$/.test(o.id) || !o.name.trim())
  )
    throw new Error("Options need unique IDs and names.");
  if (!Number.isSafeInteger(rules.maxRepresentativeMoves) || rules.maxRepresentativeMoves < 1)
    throw new Error("Set a positive representative move limit.");
}
export function validateAllocation(rules: AssemblyRules, value: unknown): asserts value is Allocation {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Allocation must be an object.");
  const amounts = value as Allocation;
  if (
    Object.keys(amounts).length !== rules.options.length ||
    rules.options.some((o) => !Object.hasOwn(amounts, o.id))
  )
    throw new Error("Include every configured option exactly once.");
  if (Object.values(amounts).some((n) => !Number.isSafeInteger(n) || n < 0 || n > rules.budgetPence))
    throw new Error("Amounts must be non-negative integer pence within the pot.");
  if (Object.values(amounts).reduce((a, b) => a + b, 0) !== rules.budgetPence)
    throw new Error(`The package must total ${rules.budgetPence} pence.`);
}
export function equalFallback(rules: AssemblyRules): Allocation {
  const base = Math.floor(rules.budgetPence / rules.options.length);
  const remainder = rules.budgetPence % rules.options.length;
  return Object.fromEntries(rules.options.map((o, i) => [o.id, base + (i < remainder ? 1 : 0)]));
}
