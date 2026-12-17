import type { Allocation, AssemblyRules, Mandate } from "./types";

export function validateMandate(rules: AssemblyRules, mandate: Mandate): void {
  if (
    !mandate ||
    typeof mandate !== "object" ||
    typeof mandate.id !== "string" ||
    !mandate.id ||
    typeof mandate.memberId !== "string" ||
    !mandate.memberId ||
    !Number.isSafeInteger(mandate.version) ||
    mandate.version < 1 ||
    typeof mandate.source !== "string" ||
    !mandate.source ||
    typeof mandate.requireFinalApproval !== "boolean"
  )
    throw new Error("Invalid mandate identity or authority.");
  for (const list of [mandate.priorities, mandate.unresolved])
    if (!Array.isArray(list) || list.some((v) => typeof v !== "string" || v.length > 4000))
      throw new Error("Mandate wording must be a list of bounded strings.");
  for (const limits of [mandate.minimums, mandate.maximums]) {
    if (!limits || typeof limits !== "object" || Array.isArray(limits))
      throw new Error("Invalid mandate limits.");
    for (const [id, n] of Object.entries(limits))
      if (
        !rules.options.some((o) => o.id === id) ||
        !Number.isSafeInteger(n) ||
        n < 0 ||
        n > rules.budgetPence
      )
        throw new Error("Invalid mandate option or limit.");
  }
  for (const option of rules.options)
    if ((mandate.minimums[option.id] ?? 0) > (mandate.maximums[option.id] ?? rules.budgetPence))
      throw new Error("A minimum cannot exceed its maximum.");
  if (Object.values(mandate.minimums).reduce((a, b) => a + b, 0) > rules.budgetPence)
    throw new Error("Mandate minimums exceed the pot.");
  if (mandate.strictLargest !== null && !rules.options.some((o) => o.id === mandate.strictLargest))
    throw new Error("Invalid largest-share option.");
}

export function approvalReasons(mandate: Mandate, allocation: Allocation): string[] {
  const reasons: string[] = [];
  if (mandate.requireFinalApproval) reasons.push("Participant reserved final approval");
  if (mandate.unresolved.length) reasons.push("Mandate contains unresolved instructions");
  for (const [id, min] of Object.entries(mandate.minimums))
    if (allocation[id] < min) reasons.push(`${id} is below the authorised minimum of ${min} pence`);
  for (const [id, max] of Object.entries(mandate.maximums))
    if (allocation[id] > max) reasons.push(`${id} exceeds the authorised maximum of ${max} pence`);
  if (
    mandate.strictLargest &&
    Object.entries(allocation).some(
      ([id, n]) => id !== mandate.strictLargest && n >= allocation[mandate.strictLargest!],
    )
  )
    reasons.push(`${mandate.strictLargest} must have a strictly larger share`);
  return reasons;
}
