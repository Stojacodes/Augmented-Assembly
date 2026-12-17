import { createAssembly } from "../src/negotiation/reducer";
import {
  answerParticipant,
  createAITrial,
  runAITrial,
  type AITrial,
} from "../src/representatives/runner";
import { buildStream } from "../src/replay/stream";
import { inventedTrial } from "./ai-scenario";
import { allocation } from "./scenarios";

/** A scripted representative proposes a split. Each representative then backs it for review. */
export async function bringToVote() {
  const { state: initial, inputs, settings } = inventedTrial();
  const state = createAssembly(
    "ratification-example",
    {
      ...initial.rules,
      ratification: { initialRounds: 3, extensionRounds: 1 },
    },
    initial.members,
    Object.values(initial.mandates),
  );
  const trial = createAITrial("Fictional funding round", state, inputs, settings);
  await runAITrial(trial, {
    save() {}, // Keep this trial in memory.
    async call(request) {
      const context = JSON.parse(request.input[0].content);
      const proposal = context.venue.currentProposal;
      return {
        status: "completed",
        responseId: null,
        returnedModel: null,
        usage: null,
        privateNote: "Fictional private note for the replay test.",
        action: proposal
          ? {
              type: "support",
              proposalId: proposal.id,
              mandateVersion: 1,
              explanation: "I can put this split to the person I represent.",
            }
          : {
              type: "propose",
              proposalId: context.nextIds.proposalId,
              allocation,
              explanation: "Fund meals first, with £200 for arts and £125 for sport.",
            },
      };
    },
  });
  if (trial.state.status !== "ratifying") throw new Error("The group did not reach a vote.");
  return trial;
}

export function approve(trial: AITrial, id: string) {
  const review = trial.state.ratification?.reviews.at(-1);
  if (!review) throw new Error("No proposal to review.");
  const record = answerParticipant(trial, id, {
    type: "ratify",
    reviewId: review.id,
    decision: "approve",
    explanation: "I accept this split.",
    representation: "yes",
  });
  if (!record.accepted) throw new Error(record.reason);
}

async function main() {
  const trial = await bringToVote();
  console.log("Scripted vote with fictional participants. No model calls or real payments.");
  console.log("The representatives support the proposal. Group outcome so far:", trial.state.outcome);
  for (const member of trial.state.members) approve(trial, member.id);
  const stream = buildStream(trial);
  for (const step of stream.steps)
    console.log(step.memberId ?? "group", step.kind, step.answer ?? step.outcome ?? step.text);
  console.log("Final allocation in pence:", trial.state.outcome?.allocation);
}

if (require.main === module)
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
