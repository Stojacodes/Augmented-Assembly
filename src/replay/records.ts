import type { Actor, AssemblyState } from "../mandates/types";

export interface ProvenanceRecord {
  sequence: number;
  commandId: string;
  expectedRevision: number;
  fingerprint: string;
  receivedAt: string;
  actor: Actor;
  action: unknown;
  accepted: boolean;
  reason: string;
  authority: string[];
  before: {
    revision: number;
    status: AssemblyState["status"];
    proposalId: string | null;
  };
  after: {
    revision: number;
    status: AssemblyState["status"];
    proposalId: string | null;
  };
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
export function snapshot(state: AssemblyState): ProvenanceRecord["before"] {
  return {
    revision: state.revision,
    status: state.status,
    proposalId: state.currentProposal?.id ?? null,
  };
}
