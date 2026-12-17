# Where should people step in?

In one group, two people’s minimum requests came to £600. There was only £575 to share. Their representatives went back to ask what could change. Both people relaxed a limit and the group reached a deal.

That incident leaves a question open. What might those two people have learned if they had heard each other’s reasons directly?

## EXP-02A · AI representation

Each person briefed a representative. The representatives negotiated a complete allocation. A person could be asked to authorise a concession, and the people in the group had the final vote.

The [negotiation example](../examples/scenarios.ts) isolates one rule. Giving permission on one proposal leaves the original instructions intact. The simple examples allow agreement through authorised endorsements. The [ratification example](../examples/ratification.ts) adds a separate vote, as in the pilot. It pauses after the representatives have agreed on what to recommend.

To trace a move, start at [reduceAssembly](../src/negotiation/reducer.ts). The caller identifies the actor. A move includes the revision it expects to change. The rules check the move and record the result, including rejected attempts. Instructions and limits live in [mandates](../src/mandates). A sentence in the negotiation has no power to edit them.

The [runner](../src/representatives/runner.ts) builds a separate request for each representative and takes a caller-supplied function to answer it. The examples supply a script. The model names and settings in the request builders describe the research configuration. They are never used to contact a provider here. One example phrase in Seren’s prompt has been generalised for this release.

## EXP-02B · AI-mediated deliberation

Each person started with 23 blocks of £25. The group saw where their splits differed, then talked. Seren, the AI facilitator, proposed a split and gave reasons. People could accept the draft, propose changes and vote for every version they would accept.

In the [fictional example](../examples/discussion.ts), C wants £150 for sport. The first proposal offers £125. C points out that A had already been willing to accept £225 for meals. A small amendment wins all three votes.

- [Opening positions](../src/deliberation/agreement.ts) show the biggest disagreements first.
- [Seren’s instructions and response checks](../src/deliberation/seren.ts) link reasons to messages and check the total. The code can check a reference exists. It cannot judge whether the reason fairly describes it.
- [The voting rules](../src/deliberation/model.ts) determine how the room moves from a draft to a vote. If the draft fails validation or arrives too late, the group votes on a split calculated from the opening positions.

**A detail about silence.** In this version of the discussion code, if no option wins unanimous support but one has some support, a leading option goes to a final vote against the equal split. An unanswered vote at that final deadline counts as an automatic approval and is marked as such. This can happen even with a clear leader. Earlier votes follow different rules. The [tests](../tests/discussion.test.ts) preserve this distinction. The published group totals alone cannot tell us how often anyone timed out.

## EXP-03 · Proposed hybrid

The next experiment would compare three ways of reaching a decision.

1. People brief representatives individually.
2. People discuss the projects in small groups before briefing their representatives.
3. Representatives negotiate first. People come together when their representatives identify a specific trade they cannot resolve.

The question is whether people understand what was given up, can spot a concession they never authorised and can get it corrected before the vote. The proposed larger assembly would count silence as abstention. This design is still being developed.

## Working with the examples

The negotiation engine represents money in integer pence. The discussion uses whole £25 blocks and converts them to pence at the boundary. The £10 revision belongs to the negotiation example only.

These are local research examples. They assume trusted actor identities and use fictional inputs. A live deployment would need its own identity checks, access controls, data retention rules and consent process. Raw trial objects and local reports can include private material. The default [replay](../src/replay/stream.ts) omits private notes and questions, but public statements may themselves contain sensitive information. Review any material before sharing it.

[Back to the examples](../README.md) · [Pilot findings](findings.md)
