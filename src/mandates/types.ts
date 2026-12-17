import type { ProvenanceRecord } from "../replay/records";

export type Allocation = Record<string, number>;
export interface AssemblyRules {
  budgetPence: number;
  options: { id: string; name: string }[];
  maxRepresentativeMoves: number;
  ratification?: {
    initialRounds: number;
    extensionRounds: number;
    amendmentAssessment?: boolean;
    /** Review the current package at the initial round limit, without delegate unanimity. */
    roundLimitReview?: boolean;
    /** Fixed alternatives, independent multi-package assessments, then a final human decision. */
    revisionComparison?: boolean;
  };
}
export interface Member {
  id: string;
  name: string;
  representativeId: string;
}
export interface Mandate {
  id: string;
  memberId: string;
  version: number;
  priorities: string[];
  unresolved: string[];
  source: string;
  requireFinalApproval: boolean;
  // Only participant-approved, objectively checkable limits belong here.
  minimums: Allocation;
  maximums: Allocation;
  strictLargest: string | null;
}
export interface Proposal {
  id: string;
  proposerId: string;
  allocation: Allocation;
  explanation: string;
}
export interface Endorsement {
  proposalId: string;
  mandateVersion: number;
}
export interface Approval extends Endorsement {
  escalationId: string;
}
export interface Escalation {
  id: string;
  memberId: string;
  proposalId: string;
  mandateVersion: number;
  question: string;
  status: "pending" | "approved" | "declined" | "revised" | "superseded";
}
export type Actor =
  | { role: "representative"; id: string }
  | { role: "participant"; id: string }
  | { role: "scheduler"; id: "venue" };

// This envelope comes from the trusted host, never from model-authored action text.
export interface CommandContext {
  commandId: string;
  expectedRevision: number;
  receivedAt: string;
  actor: Actor;
}
export interface RatificationReview {
  id: string;
  proposalId: string | null;
  reason: "unanimous_support" | "round_limit" | "candidate_selection";
  supporters: string[];
  responses: Record<
    string,
    {
      decision: "approve" | "request_changes" | "give_guidance" | "reject" | "extend";
      explanation: string;
      representation: "yes" | "no" | "unsure";
    }
  >;
  closed: boolean;
}
export interface Impasse {
  id: string;
  briefs: Record<
    string,
    {
      mandateVersion: number;
      issue: string;
      question: string;
      suggestedCompromise: string;
      requestedLeeway: string;
    }
  >;
  responses: Record<
    string,
    { decision: "keep" | "revise"; explanation: string; mandateVersion: number }
  >;
  closed: boolean;
}
export interface RatificationState {
  comparison?: {
    reviewId: string;
    originalId: string | null;
    stage: "drafting" | "assessing" | "selecting" | "complete";
    requesters: string[];
    drafted: Record<string, string>;
    candidateIds: string[];
    assessments: Record<
      string,
      { mandateVersion: number; verdicts: Record<string, { acceptable: boolean; explanation: string }> }
    >;
    selection?: {
      proposalId: string;
      scores: Record<string, number>;
      tiedIds: string[];
      rule: "most_support" | "original_priority" | "recorded_draw";
      drawIndex: number | null;
    };
  };
  amendment?: {
    stage: "proposing" | "assessing" | "complete";
    proposers: string[];
    assessed: string[];
    proposalId: string | null;
  };
  impasses?: Impasse[];
  completedRounds: number;
  roundSpeakers: string[];
  extensionUsed: boolean;
  phaseProposalIds: string[];
  support: Record<string, Record<string, { mandateVersion: number; explanation: string }>>;
  reviews: RatificationReview[];
  followUpMemberId?: string;
}

export type Action =
  | {
      type: "assess_candidates";
      reviewId: string;
      mandateVersion: number;
      verdicts: Record<string, { acceptable: boolean; explanation: string }>;
    }
  | { type: "select_candidate"; drawIndex: number }
  | { type: "skip_supported"; representativeId: string }
  | {
      type: "impasse_brief";
      impasseId: string;
      mandateVersion: number;
      issue: string;
      question: string;
      suggestedCompromise: string;
      requestedLeeway: string;
    }
  | {
      type: "impasse_answer";
      impasseId: string;
      decision: "keep" | "revise";
      explanation: string;
      mandate: Mandate | null;
    }
  | {
      type: "support";
      proposalId: string;
      mandateVersion: number;
      explanation: string;
    }
  | { type: "checkpoint" }
  | { type: "upgrade_round_review" }
  | {
      type: "ratify";
      reviewId: string;
      decision: "approve" | "request_changes" | "give_guidance" | "reject" | "extend";
      explanation: string;
      representation: "yes" | "no" | "unsure";
    }
  | {
      type: "propose";
      proposalId: string;
      allocation: Allocation;
      explanation: string;
    }
  | { type: "statement"; proposalId: string; text: string }
  | { type: "endorse" | "withdraw"; proposalId: string; mandateVersion: number }
  | {
      type: "escalate";
      escalationId: string;
      proposalId: string;
      mandateVersion: number;
      question: string;
    }
  | {
      type: "decide";
      escalationId: string;
      decision: "approve" | "decline";
      explanation: string;
    }
  | {
      type: "revise_mandate";
      escalationId: string;
      mandate: Mandate;
      explanation: string;
    }
  | { type: "pass" }
  | { type: "close"; reason: "move_limit" }
  | { type: "pause"; reason: string }
  | { type: "resume" };

export interface AssemblyState {
  id: string;
  rules: AssemblyRules;
  members: Member[];
  mandates: Record<string, Mandate>;
  revision: number;
  status:
    | "negotiating"
    | "awaiting_participant"
    | "preparing_impasse"
    | "awaiting_impasse"
    | "ratifying"
    | "paused"
    | "agreed"
    | "no_agreement";
  representativeMoves: number;
  ratification?: RatificationState;
  currentProposal: Proposal | null;
  proposals: Record<string, Proposal>;
  endorsements: Record<string, Endorsement>;
  approvals: Record<string, Approval>;
  escalations: Record<string, Escalation>;
  outcome: { kind: "agreement" | "fallback"; allocation: Allocation } | null;
  events: ProvenanceRecord[];
}
