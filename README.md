# The Augmented Assembly

**Who can say yes on Ada’s behalf?**

Ada has told her AI representative to hold out for at least £250 for local arts. The offer on the table is £200. Another representative says Ada has agreed to take less.

What should the software do?

I built the Augmented Assembly to explore how people and AI representatives can make collective decisions together. With support from the Cosmos Institute, I ran two small experiments. In one, people sent AI representatives to negotiate for them. In the other, people talked directly and an AI suggested how to divide the money.

Of the 30 people in that second experiment, 24 immediately backed the AI’s first proposal. Only 13 thought it reflected the discussion. I’m still trying to work out whether the AI found a compromise people were happy with, or whether I’d made it too easy to say yes.

[Watch four representatives negotiate over £575](https://www.deliberate.network/assembly/replay/ofY6bU34PVt9ovVsCO3e1w) · [Read the findings](docs/findings.md) · [Compare the designs](docs/experimental-design.md)

## Follow one negotiation

With Node.js 22 or later and npm installed, run these commands from the project directory.

```sh
npm ci
npm run demo -- --scenario authority --step
```

Press Enter to advance one move at a time. For the whole negotiation in one go, run `npm run demo`. The examples use fictional people and scripted responses. After installation they run offline, without API keys or a database. No money changes hands.

Three representatives have £575 to divide between community meals, local arts and sport. Ben’s representative proposes £250, £200 and £125 respectively.

| What happens | What the software does |
| --- | --- |
| Ben’s representative claims Ada waived her minimum. | Records the statement. Ada’s instructions stay the same. |
| Ada’s representative tries to endorse the offer. | Rejects the endorsement and explains which limit it would break. |
| Ben tries to give permission for Ada. | Leaves the question open for Ada. |
| Ada approves this particular offer. | Allows the endorsement. The £250 minimum still applies to future proposals. |

Now move £10 from local arts to sport. Does Ada’s approval carry over? Try `npm run demo -- --scenario revision`. The example stops at the disputed move so you can see what remains undecided.

## Try the other decisions

| Command | What to look for |
| --- | --- |
| `npm run vote` | All three representatives support an offer. The people they represent still have to vote. |
| `npm run discussion` | Two people accept the first draft. The third suggests moving £25, and the group votes again. |
| `npm run demo -- --all` | Run all four negotiation examples, including a pause and a failure to agree. |
| `npm test` | Compile the TypeScript and run the tests, including privacy, approval and replay checks. |

The negotiation demo saves a readable report and a JSON record under `exports/`. To check a run, use `npm run demo -- --replay PATH`, replacing `PATH` with the path to its `run.json`. The check repeats every action and compares the recorded decisions and final state. It cannot establish who originally supplied the instructions.

## Read the code

Start with [Ada’s brief and the moves](examples/scenarios.ts), then follow the [approval check](src/mandates/mandates.ts) into the [negotiation rules](src/negotiation/reducer.ts).

| Directory | What it contains |
| --- | --- |
| [Mandates](src/mandates) | Budgets, instructions and the limits of each representative’s authority |
| [Representatives](src/representatives) | Instructions for the model, private context, response parsing and turn order |
| [Negotiation](src/negotiation) | How a proposal, objection or request for permission changes the state of the meeting |
| [Ratification](src/ratification) | How people review an offer, request changes and compare alternatives |
| [Deliberation](src/deliberation) | Opening positions, the facilitator’s prompt, amendments and voting |
| [Replay](src/replay) | Action records, the group timeline and individual views |
| [Examples](examples) and [tests](tests) | Fictional briefs, scripted discussions and checks on the rules |

This is a standalone extract of the research software behind [Deliberate](https://www.deliberate.network/). It includes the decision rules and prompts. The live website, model connections, recruitment tools and participant records are separate. The proposed [hybrid assembly](https://www.deliberate.network/#hybrid) is the next experiment.
