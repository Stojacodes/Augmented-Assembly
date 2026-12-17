import type { DeliberationRoom } from "./model";

// Where the opening splits agree, worked out in code so what the table sees is always accurate.
// With £25 blocks the bands are simple: everyone the same, within one block, or further apart.
export type AgreementStatus = "same" | "close" | "apart";
export type AgreementRow = {
  optionId: string;
  amounts: Record<string, number>;
  low: number;
  high: number;
  status: AgreementStatus;
};
export const statusFor = (spread: number): AgreementStatus =>
  spread === 0 ? "same" : spread === 1 ? "close" : "apart";

/** One row per option, furthest apart first; ties keep the options' usual order. */
export function openingRows(
  room: Pick<DeliberationRoom, "config" | "members" | "state">,
): AgreementRow[] {
  const people = room.members.filter((m) => room.state.openings[m.memberId]);
  if (!people.length) return [];
  return room.config.options
    .map((o) => {
      const amounts = Object.fromEntries(
        people.map((m) => [m.memberId, room.state.openings[m.memberId].blocks[o.id] ?? 0]),
      );
      const values = Object.values(amounts),
        low = Math.min(...values),
        high = Math.max(...values);
      return { optionId: o.id, amounts, low, high, status: statusFor(high - low) };
    })
    .map((row, i) => ({ row, i }))
    .sort((a, b) => b.row.high - b.row.low - (a.row.high - a.row.low) || a.i - b.i)
    .map((x) => x.row);
}
