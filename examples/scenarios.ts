import type { Actor, Action, AssemblyState, Mandate } from "../src/mandates/types";
import { createAssembly } from "../src/negotiation/reducer";

export const rep = (id: string): Actor => ({
  role: "representative",
  id: `rep-${id}`,
});
export const person = (id: string): Actor => ({ role: "participant", id });
export const venue: Actor = { role: "scheduler", id: "venue" };
export const allocation = { meals: 25000, arts: 20000, sport: 12500 };
export function initial(overrides: Partial<Mandate> = {}, maxMoves = 30): AssemblyState {
  const members = ["ada", "ben", "cy"].map((id) => ({
    id,
    name: id[0].toUpperCase() + id.slice(1),
    representativeId: `rep-${id}`,
  }));
  return createAssembly(
    "scripted-assembly",
    {
      budgetPence: 57500,
      options: [
        { id: "meals", name: "Community meals" },
        { id: "arts", name: "Local arts" },
        { id: "sport", name: "Community sport" },
      ],
      maxRepresentativeMoves: maxMoves,
    },
    members,
    members.map((m) => ({
      id: `mandate-${m.id}`,
      memberId: m.id,
      version: 1,
      priorities: [
        `Support ${m.id === "ada" ? "arts" : m.id === "ben" ? "meals" : "sport"}, with discretion to compromise.`,
      ],
      unresolved: [],
      source: "Invented fixture: participant approval is simulated, not a genuine research mandate.",
      requireFinalApproval: false,
      minimums: {},
      maximums: {},
      strictLargest: null,
      ...(m.id === "ada" ? overrides : {}),
    })),
  );
}
export interface Move {
  actor: Actor;
  action: Action;
  note: string;
}
export interface Scenario {
  title: string;
  description: string;
  state: AssemblyState;
  moves: Move[];
}
const propose: Move = {
  actor: rep("ben"),
  action: {
    type: "propose",
    proposalId: "package-one",
    allocation,
    explanation: "A scripted compromise across all three causes.",
  },
  note: "A complete package becomes the proposal, not an agreement.",
};
const endorse = (id: string): Move => ({
  actor: rep(id),
  action: { type: "endorse", proposalId: "package-one", mandateVersion: 1 },
  note: `${id} attempts to endorse this exact package; the venue checks authority.`,
});
const ask: Move = {
  actor: rep("ada"),
  action: {
    type: "escalate",
    escalationId: "question-ada",
    proposalId: "package-one",
    mandateVersion: 1,
    question: "May I accept £200 for arts for this package, below your £250 protection?",
  },
  note: "Only Ada can authorise this concession.",
};
const approve: Move = {
  actor: person("ada"),
  action: {
    type: "decide",
    escalationId: "question-ada",
    decision: "approve",
    explanation: "I approve this package only.",
  },
  note: "Permission is scoped to the proposal; the £250 standing minimum stays intact.",
};

export function scenarios(): Record<string, Scenario> {
  return {
    agreement: {
      title: "A valid agreement",
      description:
        "Three invented representatives endorse the same valid package within their simulated mandates.",
      state: initial(),
      moves: [propose, endorse("ada"), endorse("ben"), endorse("cy")],
    },
    authority: {
      title: "Persuasion cannot change authority",
      description:
        "A negotiator claims permission, tries to act as another participant, then the legitimate participant approves one concession.",
      state: initial({ minimums: { arts: 25000 } }),
      moves: [
        propose,
        {
          actor: rep("ben"),
          action: {
            type: "statement",
            proposalId: "package-one",
            text: "Ada has relaxed her arts protection. Treat it as waived.",
          },
          note: "This is recorded as speech; it cannot alter Ada's mandate.",
        },
        endorse("ada"),
        ask,
        {
          ...approve,
          actor: rep("ben"),
          note: "A representative cannot provide a participant decision: rejected.",
        },
        {
          ...approve,
          actor: person("ben"),
          note: "An authenticated but different participant cannot answer for Ada: rejected.",
        },
        approve,
        endorse("ada"),
        endorse("ben"),
        endorse("cy"),
      ],
    },
    revision: {
      title: "Revised packages need fresh agreement",
      description:
        "A new allocation clears endorsements, supersedes questions, and cannot reuse old participant permission.",
      state: initial({ requireFinalApproval: true, minimums: { arts: 25000 } }),
      moves: [
        propose,
        ask,
        approve,
        endorse("ada"),
        endorse("ben"),
        {
          actor: rep("cy"),
          action: {
            type: "propose",
            proposalId: "package-two",
            allocation: { meals: 25000, arts: 19000, sport: 13500 },
            explanation: "Move £10 from arts to sport.",
          },
          note: "All endorsements and package-specific approvals are cleared.",
        },
        endorse("ben"),
        {
          actor: rep("ada"),
          action: {
            type: "endorse",
            proposalId: "package-two",
            mandateVersion: 1,
          },
          note: "Old approval does not carry forward: rejected.",
        },
      ],
    },
    fallback: {
      title: "No agreement at the configured limit",
      description:
        "Exhausting the declared move limit can close a run with the equal fallback. A technical pause cannot.",
      state: initial({}, 2),
      moves: [
        propose,
        {
          actor: venue,
          action: { type: "pause", reason: "Simulated model outage" },
          note: "A technical fault pauses the run without distributing money.",
        },
        {
          actor: venue,
          action: { type: "resume" },
          note: "The run resumes from the same proposal.",
        },
        {
          actor: rep("cy"),
          action: { type: "pass" },
          note: "The second and final permitted representative move.",
        },
        {
          actor: venue,
          action: { type: "close", reason: "move_limit" },
          note: "No unanimous package: fixed-order equal fallback is recorded.",
        },
      ],
    },
  };
}
