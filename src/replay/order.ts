import type { Stream } from "./stream";

const representativeMoves = new Set([
  "propose",
  "support",
  "statement",
  "withdraw",
  "ask",
  "skip",
  "pass",
]);

/** The first round assigns permanent seats, even when a later round opens elsewhere. */
export function tableSeatOrder(stream: Stream) {
  const roster = new Map(stream.members.map((member) => [member.id, member]));
  const order = stream.turnOrder;
  if (
    order &&
    order.length === roster.size &&
    new Set(order).size === roster.size &&
    order.every((id) => roster.has(id))
  ) {
    return { members: order.map((id) => roster.get(id)!), known: true };
  }

  // Older replays did not record the starting order. Use the first appearance of
  // each speaker in round one and fill any unseen seats from the saved roster.
  const firstRound = new Set<string>();
  for (const step of stream.steps) {
    if (
      step.phase === "rounds" &&
      step.round === 1 &&
      representativeMoves.has(step.kind) &&
      step.memberId &&
      roster.has(step.memberId)
    ) {
      firstRound.add(step.memberId);
    }
  }
  return {
    members: [...new Set([...firstRound, ...roster.keys()])].map((id) => roster.get(id)!),
    known: firstRound.size === roster.size,
  };
}
