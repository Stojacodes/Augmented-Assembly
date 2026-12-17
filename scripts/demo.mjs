import { mkdirSync, writeFileSync, renameSync, readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { reduceAssembly } from "../dist/src/negotiation/reducer.js";
import { canonical } from "../dist/src/replay/records.js";
import { scenarios } from "../dist/examples/scenarios.js";

const args = process.argv.slice(2);
const allowed = new Set(["--scenario", "--all", "--step", "--list", "--replay", "--help"]);
for (let i = 0; i < args.length; i++) {
  if (!allowed.has(args[i])) throw new Error(`Unknown argument: ${args[i]}`);
  if (["--scenario", "--replay"].includes(args[i])) {
    if (!args[i + 1] || args[i + 1].startsWith("--")) throw new Error(`Missing value for ${args[i]}`);
    i++;
  }
}
if (args.includes("--help")) {
  console.log(
    "npm run demo -- [--scenario agreement|authority|revision|fallback] [--step]\n  --all: run all scenarios\n  --list: list checkpoints\n  --replay PATH: verify a saved run.json by replaying its actions",
  );
  process.exit(0);
}
if (args.includes("--step") && !process.stdin.isTTY)
  throw new Error("Run --step in an interactive terminal, or omit it for a complete report.");
const money = (pence) => `£${(pence / 100).toFixed(2)}`;
const escape = (value) => String(value).replaceAll("|", "\\|").replaceAll("\n", " ");
const table = (state, allocation) => [
  "| Option | Allocation |",
  "|---|---:|",
  ...state.rules.options.map((o) => `| ${escape(o.name)} | ${money(allocation[o.id])} |`),
];
function report(scenario, state, completed) {
  const lines = [
    `# ${scenario.title}`,
    "",
    "**SCRIPTED SIMULATION — invented participants, no AI calls, no real approvals or money.**",
    "",
    scenario.description,
    "",
    `Execution: ${completed ? "complete" : "in progress"}. Assembly status: **${state.status}**.`,
    `Budget: ${money(state.rules.budgetPence)}. Representative move limit: ${state.rules.maxRepresentativeMoves}.`,
    `Accepted actions: ${state.revision}. Rejected attempts: ${state.events.filter((e) => !e.accepted).length}.`,
    "",
    "## Starting briefs",
    "",
  ];
  for (const member of scenario.state.members) {
    const m = scenario.state.mandates[member.id];
    lines.push(
      `### ${member.name} — ${m.id}, version ${m.version}`,
      "",
      ...m.priorities.map((p) => `- ${p}`),
      `- Final participant approval required: ${m.requireFinalApproval ? "yes" : "no"}.`,
      `- Minimums: ${JSON.stringify(m.minimums)} (integer pence).`,
      `- Maximums: ${JSON.stringify(m.maximums)} (integer pence).`,
      `- Strict largest share: ${m.strictLargest ?? "none"}.`,
      `- Unresolved: ${m.unresolved.join("; ") || "none"}.`,
      `- Source: ${m.source}`,
      "",
    );
  }
  lines.push("## Action history", "");
  for (const event of state.events) {
    lines.push(
      `### ${event.sequence}. ${event.actor.role} ${event.actor.id}: ${event.action.type} — ${event.accepted ? "ACCEPTED" : "REJECTED"}`,
      "",
      scenario.moves[event.sequence - 1]?.note ?? "",
      "",
      event.reason,
      `State: ${event.before.status} → ${event.after.status}; revision ${event.before.revision} → ${event.after.revision}.`,
      `Authority: ${event.authority.join("; ") || "No authority granted; action rejected."}`,
      "",
    );
    if (event.action.type === "propose") lines.push(...table(state, event.action.allocation), "");
    for (const key of ["text", "question", "explanation", "decision"])
      if (event.action[key]) lines.push(`${key}: ${event.action[key]}`, "");
  }
  lines.push("## Result", "");
  if (state.outcome)
    lines.push(
      `**${state.outcome.kind === "agreement" ? "Simulated unanimous agreement" : "Equal fallback after no agreement"}**`,
      "",
      ...table(state, state.outcome.allocation),
    );
  else if (state.currentProposal)
    lines.push(
      "**No agreement recorded.** Current proposal (not a settlement):",
      "",
      ...table(state, state.currentProposal.allocation),
    );
  else lines.push("No proposal or agreement recorded.");
  lines.push(
    "",
    `Current endorsements: ${Object.keys(state.endorsements).join(", ") || "none"}.`,
    `Pending participant questions: ${
      Object.values(state.escalations)
        .filter((e) => e.status === "pending")
        .map((e) => e.id)
        .join(", ") || "none"
    }.`,
    "",
    "The JSON companion contains initial and final state, every action, actor and authority reference. Replay verifies internal consistency only.",
    "",
  );
  return lines.join("\n");
}
function atomic(file, content) {
  writeFileSync(`${file}.tmp`, content, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}
let terminal;
try {
  if (args.includes("--replay")) {
    const file = args[args.indexOf("--replay") + 1];
    const saved = JSON.parse(readFileSync(file, "utf8"));
    if (saved.formatVersion !== 1) throw new Error("Unsupported report format.");
    let state = saved.initialState;
    for (const event of saved.finalState.events) {
      const result = reduceAssembly(
        state,
        {
          commandId: event.commandId,
          expectedRevision: event.expectedRevision,
          receivedAt: event.receivedAt,
          actor: event.actor,
        },
        event.action,
      );
      if (canonical(result.record) !== canonical(event))
        throw new Error(`Replay mismatch at event ${event.sequence}.`);
      state = result.state;
    }
    if (canonical(state) !== canonical(saved.finalState))
      throw new Error("Final state differs from replay.");
    console.log(
      `Replay verified: ${state.events.length} records; final status ${state.status}. This checks internal consistency, not independent authenticity.`,
    );
  } else {
    const cases = scenarios();
    if (args.includes("--list")) {
      for (const [id, scenario] of Object.entries(cases))
        console.log(`${id}: ${scenario.title}\n  ${scenario.description}`);
    } else {
      const selected = args.includes("--all")
        ? Object.keys(cases)
        : [args.includes("--scenario") ? args[args.indexOf("--scenario") + 1] : "authority"];
      for (const key of selected)
        if (!Object.hasOwn(cases, key)) throw new Error(`Unknown scenario ${key}; use --list.`);
      const root = path.resolve("exports", new Date().toISOString().replaceAll(":", "-"));
      mkdirSync(root, { recursive: true, mode: 0o700 });
      if (args.includes("--step"))
        terminal = createInterface({
          input: process.stdin,
          output: process.stdout,
        });
      console.log("SCRIPTED ASSEMBLY — no AI, no network, invented participants.\n");
      for (const key of selected) {
        const scenario = cases[key],
          out = path.join(root, key);
        mkdirSync(out, { mode: 0o700 });
        let state = scenario.state;
        const save = (completed) => {
          atomic(
            path.join(out, "run.json"),
            JSON.stringify(
              {
                formatVersion: 1,
                scenario: key,
                completed,
                initialState: scenario.state,
                finalState: state,
              },
              null,
              2,
            ),
          );
          atomic(path.join(out, "report.md"), report(scenario, state, completed));
        };
        save(false);
        console.log(
          `${scenario.title}\n${scenario.description}\nReport: ${path.join(out, "report.md")}`,
        );
        for (let i = 0; i < scenario.moves.length; i++) {
          const move = scenario.moves[i];
          if (terminal)
            await terminal.question(`\nNext: ${move.actor.id} / ${move.action.type}. Press Enter… `);
          const result = reduceAssembly(
            state,
            {
              commandId: `move-${i + 1}`,
              expectedRevision: state.revision,
              receivedAt: new Date().toISOString(),
              actor: move.actor,
            },
            move.action,
          );
          state = result.state;
          save(i === scenario.moves.length - 1);
          console.log(
            `${i + 1}. ${result.record.accepted ? "ACCEPT" : "REJECT"} ${move.actor.id} / ${move.action.type}: ${result.record.reason}`,
          );
          console.log(
            `   ${move.note}\n   Status: ${state.status}; revision ${state.revision}; endorsements ${Object.keys(state.endorsements).length}/${state.members.length}.`,
          );
        }
        console.log(`\nResult: ${state.status}`);
        if (state.outcome)
          for (const o of state.rules.options)
            console.log(`  ${o.name}: ${money(state.outcome.allocation[o.id])}`);
        console.log(`Saved report and replayable JSON in ${out}\n`);
      }
    }
  }
} finally {
  terminal?.close();
}
