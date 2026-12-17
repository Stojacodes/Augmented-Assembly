import { canSkipSupportedTurn } from "./scheduling";
import { questionProposal } from "../ratification/comparison";
import {
  applyRatificationAction,
  refreshRatification,
  recordBargainingTurn,
} from "../ratification/ratification";
import type {
  Action,
  AssemblyState,
  CommandContext,
  Mandate,
  Member,
  AssemblyRules,
} from "../mandates/types";
import { equalFallback, validateRules } from "../mandates/rules";
import { approvalReasons, validateMandate } from "../mandates/mandates";
import { canonical, snapshot, type ProvenanceRecord } from "../replay/records";
import { parseAction, validId } from "./actions";

export function createAssembly(
  id: string,
  rules: AssemblyRules,
  members: Member[],
  mandates: Mandate[],
): AssemblyState {
  validateRules(rules);
  if (
    !validId(id) ||
    members.length < 2 ||
    new Set(members.map((m) => m.id)).size !== members.length ||
    new Set(members.map((m) => m.representativeId)).size !== members.length ||
    members.some((m) => !validId(m.id) || !validId(m.representativeId) || !m.name.trim())
  )
    throw new Error("Invalid assembly roster.");
  if (
    mandates.length !== members.length ||
    new Set(mandates.map((m) => m.memberId)).size !== members.length ||
    new Set(mandates.map((m) => m.id)).size !== mandates.length
  )
    throw new Error("Supply exactly one approved mandate per member.");
  for (const mandate of mandates) {
    validateMandate(rules, mandate);
    if (!validId(mandate.id) || !members.some((m) => m.id === mandate.memberId))
      throw new Error("Unknown mandate owner.");
  }
  // Initial approval is supplied by the trusted setup process. In fixtures it is explicitly simulated.
  return structuredClone({
    id,
    rules,
    members,
    mandates: Object.fromEntries(mandates.map((m) => [m.memberId, m])),
    ...(rules.ratification
      ? {
          ratification: {
            completedRounds: 0,
            roundSpeakers: [],
            extensionUsed: false,
            phaseProposalIds: [],
            support: {},
            reviews: [],
          },
        }
      : {}),
    revision: 0,
    status: "negotiating",
    representativeMoves: 0,
    currentProposal: null,
    proposals: {},
    endorsements: {},
    approvals: {},
    escalations: {},
    outcome: null,
    events: [],
  });
}

function current(state: AssemblyState, id: string) {
  if (!state.currentProposal || state.currentProposal.id !== id)
    throw new Error("Action refers to a stale or absent proposal.");
  return state.currentProposal;
}
function pending(state: AssemblyState, id: string, memberId: string) {
  const request = Object.hasOwn(state.escalations, id) ? state.escalations[id] : undefined;
  if (!request || request.memberId !== memberId)
    throw new Error("Only the target participant may answer this escalation.");
  if (request.status !== "pending") throw new Error("This escalation is no longer pending.");
  if (!questionProposal(state, request.proposalId))
    throw new Error("Question refers to a stale candidate.");
  if (state.mandates[memberId].version !== request.mandateVersion)
    throw new Error("Escalation uses a stale mandate.");
  return request;
}
function refreshStatus(state: AssemblyState) {
  if (state.ratification) {
    refreshRatification(state);
    return;
  }
  const proposal = state.currentProposal;
  if (
    proposal &&
    state.members.every((m) => {
      const mandate = state.mandates[m.id],
        endorsement = state.endorsements[m.id],
        approval = state.approvals[m.id];
      return (
        endorsement?.proposalId === proposal.id &&
        endorsement.mandateVersion === mandate.version &&
        (!approvalReasons(mandate, proposal.allocation).length ||
          (approval?.proposalId === proposal.id && approval.mandateVersion === mandate.version))
      );
    })
  ) {
    state.status = "agreed";
    state.outcome = {
      kind: "agreement",
      allocation: structuredClone(proposal.allocation),
    };
  } else
    state.status = Object.values(state.escalations).some((e) => e.status === "pending")
      ? "awaiting_participant"
      : "negotiating";
}

function apply(state: AssemblyState, context: CommandContext, action: Action): string[] {
  const { actor } = context;
  const member = state.members.find((m) =>
    actor.role === "representative"
      ? m.representativeId === actor.id
      : actor.role === "participant" && m.id === actor.id,
  );
  if (actor.role === "scheduler" ? actor.id !== "venue" : !member)
    throw new Error("Unknown authenticated actor.");
  if (state.status === "agreed" || state.status === "no_agreement")
    throw new Error("This run is finished.");
  if (state.ratification && action.type !== "pause" && action.type !== "resume") {
    if (state.status === "paused") throw new Error("Run is paused.");
    const result = applyRatificationAction(state, context, action, member?.id);
    if (result) return result;
  }
  if (actor.role === "scheduler") {
    if (action.type === "skip_supported") {
      if (!canSkipSupportedTurn(state, action.representativeId))
        throw new Error("Supporter needs assessment; cannot skip.");
      const owner = state.members.find((m) => m.representativeId === action.representativeId)!;
      state.representativeMoves++;
      recordBargainingTurn(state, owner.id);
      refreshStatus(state);
      return [
        "venue:skip-unchanged-supporter",
        `representative:${action.representativeId}`,
        "rules:no-new-model-judgment",
      ];
    }
    if (action.type === "pause") {
      state.status = "paused";
      return ["venue:pause; no fallback triggered"];
    }
    if (action.type === "resume" && state.status === "paused") {
      refreshStatus(state);
      return ["venue:resume"];
    }
    if (
      action.type === "close" &&
      state.status !== "paused" &&
      state.representativeMoves >= state.rules.maxRepresentativeMoves
    ) {
      state.status = "no_agreement";
      state.outcome = {
        kind: "fallback",
        allocation: equalFallback(state.rules),
      };
      for (const e of Object.values(state.escalations))
        if (e.status === "pending") e.status = "superseded";
      return ["rules:representative-move-limit", "rules:equal-fallback"];
    }
    throw new Error("Scheduler may only pause, resume, or close at the configured move limit.");
  }
  if (state.status === "paused") throw new Error("Run is paused; resume before processing actions.");
  const m = member!,
    mandate = state.mandates[m.id];
  const authority = [`actor:${actor.role}:${actor.id}`, `mandate:${mandate.id}:v${mandate.version}`];
  if (actor.role === "participant") {
    if (action.type !== "decide" && action.type !== "revise_mandate")
      throw new Error("Participant may only answer their own escalation.");
    const request = pending(state, action.escalationId, m.id);
    authority.push(`escalation:${request.id}`, `proposal:${request.proposalId}`);
    if (action.type === "decide") {
      request.status = action.decision === "approve" ? "approved" : "declined";
      if (action.decision === "approve")
        state.approvals[m.id] = {
          proposalId: request.proposalId,
          mandateVersion: mandate.version,
          escalationId: request.id,
        };
      else {
        delete state.approvals[m.id];
        delete state.endorsements[m.id];
      }
    } else {
      if (
        action.mandate.memberId !== m.id ||
        action.mandate.id !== mandate.id ||
        action.mandate.version !== mandate.version + 1
      )
        throw new Error("A participant may revise only their own mandate to its next version.");
      state.mandates[m.id] = structuredClone(action.mandate);
      delete state.approvals[m.id];
      delete state.endorsements[m.id];
      request.status = "revised";
      for (const other of Object.values(state.escalations))
        if (other.memberId === m.id && other.status === "pending") other.status = "superseded";
      authority.push(`new-mandate:${mandate.id}:v${action.mandate.version}`);
    }
  } else {
    if (!["propose", "statement", "endorse", "withdraw", "escalate", "pass"].includes(action.type))
      throw new Error("Representatives cannot make participant decisions or change mandates.");
    if (!state.ratification && state.representativeMoves >= state.rules.maxRepresentativeMoves)
      throw new Error("Representative move limit reached.");
    if ("mandateVersion" in action && action.mandateVersion !== mandate.version)
      throw new Error("Action uses a stale mandate version.");
    switch (action.type) {
      case "propose": {
        if (Object.hasOwn(state.proposals, action.proposalId))
          throw new Error("Proposal IDs cannot be reused.");
        const proposal = {
          id: action.proposalId,
          proposerId: actor.id,
          allocation: action.allocation,
          explanation: action.explanation,
        };
        state.proposals[proposal.id] = proposal;
        if (state.ratification) state.ratification.phaseProposalIds.push(proposal.id);
        state.currentProposal = proposal;
        state.endorsements = {};
        state.approvals = {};
        for (const e of Object.values(state.escalations))
          if (e.status === "pending") e.status = "superseded";
        authority.push("rules:proposal-is-not-approval");
        break;
      }
      case "statement":
        current(state, action.proposalId);
        authority.push("rules:statement-grants-no-authority");
        break;
      case "endorse": {
        const proposal = current(state, action.proposalId),
          approval = state.approvals[m.id];
        if (Object.values(state.escalations).some((e) => e.memberId === m.id && e.status === "pending"))
          throw new Error("Wait for the participant's pending decision before endorsing.");
        if (
          Object.values(state.escalations).some(
            (e) =>
              e.memberId === m.id &&
              e.proposalId === proposal.id &&
              e.status === "declined" &&
              e.mandateVersion === mandate.version,
          ) &&
          !approval
        )
          throw new Error("Participant declined this package; fresh participant approval is required.");
        const reasons = approvalReasons(mandate, proposal.allocation);
        if (
          reasons.length &&
          !(approval?.proposalId === proposal.id && approval.mandateVersion === mandate.version)
        )
          throw new Error(`Escalation required: ${reasons.join("; ")}.`);
        state.endorsements[m.id] = {
          proposalId: proposal.id,
          mandateVersion: mandate.version,
        };
        if (approval) authority.push(`participant-approval:${approval.escalationId}`);
        else authority.push("mandate:explicit-delegated-scope");
        break;
      }
      case "withdraw":
        current(state, action.proposalId);
        delete state.endorsements[m.id];
        if (state.ratification?.support[action.proposalId])
          delete state.ratification.support[action.proposalId][m.id];
        break;
      case "escalate":
        if (!questionProposal(state, action.proposalId))
          throw new Error("Question refers to a stale candidate.");
        if (
          Object.hasOwn(state.escalations, action.escalationId) ||
          Object.values(state.escalations).some((e) => e.memberId === m.id && e.status === "pending")
        )
          throw new Error("Escalation already exists or participant already has a pending question.");
        state.escalations[action.escalationId] = {
          id: action.escalationId,
          memberId: m.id,
          proposalId: action.proposalId,
          mandateVersion: mandate.version,
          question: action.question,
          status: "pending",
        };
        delete state.endorsements[m.id];
        delete state.approvals[m.id];
        break;
    }
    state.representativeMoves++;
    if (state.ratification) recordBargainingTurn(state, m.id);
  }
  if (state.ratification && actor.role === "participant") {
    state.ratification.followUpMemberId = m.id;
    for (const support of Object.values(state.ratification.support)) delete support[m.id];
  }
  refreshStatus(state);
  return authority;
}

export function reduceAssembly(
  state: AssemblyState,
  context: CommandContext,
  input: unknown,
): { state: AssemblyState; record: ProvenanceRecord; duplicate: boolean } {
  if (
    !validId(context.commandId) ||
    !Number.isSafeInteger(context.expectedRevision) ||
    context.expectedRevision < 0 ||
    !Number.isFinite(Date.parse(context.receivedAt)) ||
    !context.actor ||
    !["participant", "representative", "scheduler"].includes(context.actor.role) ||
    !validId(context.actor.id)
  )
    throw new Error("Invalid trusted command envelope.");
  const fingerprint = canonical({
    actor: context.actor,
    expectedRevision: context.expectedRevision,
    action: input,
  });
  const previous = state.events.find((e) => e.commandId === context.commandId);
  if (previous?.fingerprint === fingerprint) return { state, record: previous, duplicate: true };
  let next = structuredClone(state),
    accepted = false,
    reason = "Accepted",
    authority: string[] = [];
  try {
    if (previous) throw new Error("Command ID was already used for a different request.");
    if (context.expectedRevision !== state.revision)
      throw new Error("Stale state revision; reload before acting.");
    const action = parseAction(state.rules, input);
    authority = apply(next, context, action);
    next.revision++;
    accepted = true;
  } catch (error) {
    next = structuredClone(state);
    reason = error instanceof Error ? error.message : "Rejected action.";
  }
  const record: ProvenanceRecord = {
    sequence: state.events.length + 1,
    commandId: context.commandId,
    expectedRevision: context.expectedRevision,
    fingerprint,
    receivedAt: context.receivedAt,
    actor: structuredClone(context.actor),
    action: structuredClone(input),
    accepted,
    reason,
    authority,
    before: snapshot(state),
    after: snapshot(next),
  };
  next.events.push(record);
  return { state: next, record, duplicate: false };
}
