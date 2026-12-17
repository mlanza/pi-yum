#!/usr/bin/env -S deno run --no-config --no-lock --allow-read --allow-write --allow-env --allow-run

import { Command, EnumType } from "jsr:@cliffy/command@1.2.1";
import { Table } from "jsr:@cliffy/table@1.0.0";
import { adoptSubagent, agentSubagent, hideSubagent, showSubagent, interruptSubagent, killSubagent, listSubagents, resolveCurrentSessionFile, resolveCurrentTerminalAddress, rmSubagent, sessionSubagent, SUBAGENT_STATES, type SubagentState, type SessionFormat } from "./subagent-core.ts";
import { subagentEnvRows } from "./env.ts";
import { THINKING_LEVELS, type ThinkingLevel } from "./harness.ts";

import { launchSubagent, type LaunchOptions } from "./launch.ts";

type JsonOptions = { json?: boolean; format?: "table" | "json" };

function printTable(value: object) {
 new Table()
  .header(["FIELD", "VALUE"])
  .body(Object.entries(value).filter(([, value]) => value !== undefined).map(([key, value]) => [key, typeof value === "object" ? JSON.stringify(value) : String(value)]))
  .padding(2)
  .render();
}

function wantsJson(opts: JsonOptions | void) {
 return opts?.json || opts?.format === "json";
}

function printJson(value: unknown) {
 console.log(JSON.stringify(value, null, 2));
}

async function envCommand(opts: JsonOptions | void) {
 const rows = subagentEnvRows();
 if (wantsJson(opts)) return printJson(rows);
 new Table()
  .header(["STATUS", "VAR", "DESCRIPTION", "DEFAULT"])
  .body(rows.map(row => [row.set === "yes" ? "✅" : "❌", row.name, row.description, row.defaultValue]))
  .padding(2)
  .render();
}

async function sessionContext() {
 const [currentSessionFile, currentTerminalId] = await Promise.all([
  resolveCurrentSessionFile({ cwd: process.cwd() }),
  resolveCurrentTerminalAddress().catch(() => undefined),
 ]);
 return { cwd: process.cwd(), currentSessionFile, currentTerminalId };
}

function preprocessListOptions({ active, inactive, hidden, visible = [], status = [], ...opts }: JsonOptions & { parent?: string | true; self?: boolean; descendants?: boolean; active?: boolean; inactive?: boolean; status?: SubagentState[]; hidden?: boolean; visible?: boolean[]; since?: string }) {
 return { ...opts, visible: [...new Set([...visible, ...(hidden ? [false] : [])])], status: [...new Set<SubagentState>([
  ...status,
  ...(active ? ["running", "idle", "waiting"] as const : []),
  ...(inactive ? ["finished", "failed"] as const : []),
 ])] };
}

async function listCommand(options: Parameters<typeof preprocessListOptions>[0]) {
 const opts = preprocessListOptions(options);
 const selfId = opts.self || opts.parent === true || opts.parent === "self" ? await resolveCurrentTerminalAddress() : undefined;
 const parentId = opts.parent === true || opts.parent === "self" ? selfId
  : typeof opts.parent === "string" && opts.parent.trim() ? opts.parent.trim() : undefined;
 const parentIds = [parentId, opts.self ? selfId : undefined].filter((id): id is string => Boolean(id));
 const result = await listSubagents({ parentIds, descendants: opts.descendants, status: opts.status, visible: opts.visible, since: opts.since });
 if (wantsJson(opts)) return printJson(result);
 if (!result.records.length) return;
 new Table()
  .header(["ID", "NAME", "STATE", "MODE", "PARENT", "VISIBLE", "CWD"])
  .body(result.records.map(record => [record.id, record.name, record.state, record.keep ? "keep" : "print", record.parentId ?? "-", record.visible === undefined ? "unknown" : record.visible ? "yes" : "no", record.displayCwd ?? "-"]))
  .padding(2)
  .render();
}

async function agentCommand(opts: JsonOptions & { self?: boolean }, id?: string) {
 const result = await agentSubagent({ id, self: opts.self || !id, ...await sessionContext() });
 if (wantsJson(opts)) return printJson(result);
 printTable(result);
}

async function sessionCommand(opts: JsonOptions & { head?: number; tail?: number; since?: string; representation?: SessionFormat }, id: string) {
 if (opts.head === undefined && opts.tail === undefined && opts.since === undefined) {
  throw new Error("subagent session requires --head, --tail, or --since to avoid an unfiltered read.");
 }
 for (const name of ["head", "tail"] as const) {
  if (opts[name] !== undefined && opts[name]! < 0) throw new Error(`--${name} must be a non-negative integer.`);
 }
 const result = await sessionSubagent({ id, head: opts.head, tail: opts.tail, since: opts.since, format: opts.representation, ...await sessionContext() });
 if (wantsJson(opts)) return printJson(result);
 printTable(result);
}

async function adoptCommand(opts: JsonOptions & { parent?: string; name?: string; label?: string[] }, id: string) {
 const labels: Record<string, string> = {};
 for (const label of opts.label ?? []) {
  const split = label.indexOf("=");
  if (split < 1) throw new Error("--label requires key=value.");
  labels[label.slice(0, split)] = label.slice(split + 1);
 }
 const result = await adoptSubagent(id, { parent: opts.parent, name: opts.name, labels });
 if (wantsJson(opts)) return printJson(result);
 printTable(result);
}

async function removeCommand(opts: JsonOptions | void, id: string) {
 const result = await rmSubagent(id);
 if (wantsJson(opts)) return printJson(result);
 printTable(result);
}

async function interruptCommand(opts: JsonOptions & { reason?: string }, id: string) {
 const result = await interruptSubagent(id, { reason: opts.reason });
 if (wantsJson(opts)) return printJson(result);
 printTable(result);
}

async function killCommand(opts: JsonOptions & { reason?: string }, id: string) {
 const result = await killSubagent(id, { reason: opts.reason });
 if (wantsJson(opts)) return printJson(result);
 printTable(result);
}

async function launchCommand(opts: JsonOptions & Omit<LaunchOptions, "labels" | "terms" | "keep" | "init" | "dubbed" | "currentTerminalId"> & { label?: string[]; profile?: boolean; arg?: string[]; term?: string[]; mode?: "interactive" | "batch"; bootstrap?: string[]; tabname?: string[] }) {
 const labels: Record<string, string> = {};
 for (const label of opts.label ?? []) {
  const split = label.indexOf("=");
  if (split < 1) throw new Error("--label requires key=value.");
  labels[label.slice(0, split)] = label.slice(split + 1);
 }
 const result = await launchSubagent({ ...opts, keep: opts.mode !== "batch", init: opts.bootstrap, dubbed: opts.tabname, args: opts.arg, terms: opts.term, labels, noProfile: opts.profile === false });
 if (wantsJson(opts)) printJson(result);
 else printTable(result);
 if (result.state === "failed") Deno.exitCode = 1;
}

async function showCommand(opts: JsonOptions | void, id: string) {
 const result = await showSubagent(id);
 if (wantsJson(opts)) return printJson(result);
 printTable(result);
}

async function hideCommand(opts: JsonOptions | void, id: string) {
 const result = await hideSubagent(id);
 if (wantsJson(opts)) return printJson(result);
 printTable(result);
}

const command = new Command()
 .name("subagent")
 .version("0.1.0")
 .description("Inspect and manage terminals marked labels.subagent=true in Herdr App. Use adopt to opt in an existing terminal.")
 .type("outputFormat", new EnumType(["table", "json"] as const), { global: true })
 .globalOption("--format <format:outputFormat>", "Output format.", { default: "table" as const })
 .globalOption("--json", "Shortcut for --format json.")
 .globalOption("--agent", "Identify an agent caller (accepted by every command).")
 .action(() => command.showHelp());

command.command("launch", new Command()
 .description("Launch an independent Pi peer by default, or an owned child with --parent. Batch launches wait for completion and return output; interactive (the default) leaves the agent available for follow-up.")
 .type("thinkingLevel", new EnumType(THINKING_LEVELS))
 .type("launchMode", new EnumType(["interactive", "batch"] as const))
 .option("--parent <id:string>", "Owner terminal address/name; omitted means independent peer.")
 .option("--name <name:string>", "Stable agent name; generated when omitted.")
 .option("--cwd <path:string>", "Child working directory; defaults to the current directory.")
 .option("--prompt <text:string>", "Initial task; required when --submit is true (the default). Omit with --submit false in interactive mode for standby.")
 .option("--model <pattern:string>", "Model pattern or ID for the Pi harness (for example, provider/id or id).")
 .option("--thinking <level:thinkingLevel>", "Thinking level for the Pi harness: off, minimal, low, medium, high, xhigh, or max.")
 .option("--term <name:string>", "Notebook term name to preload via nt bootstrap (--terms); repeat for multiple terms.", { collect: true })
 .option("--bootstrap <command:string>", "Run after tab presentation, before Pi in the same shell; repeat for ordered commands. PowerShell on Windows, sh elsewhere. Failure stops launch; environment/cwd changes carry into Pi.", { collect: true })
 .option("--tabname <name:string>", "Names shown on the Herdr tab; repeat for multiple names.", { collect: true })
 .option("--dissolve", "Leave no shell open after Pi exits. With bootstrap, run setup first in the same shell; otherwise launch Pi directly.", { default: false })
 .option("--arg <value:string>", "Extra harness argv element; repeat in order. Use --arg=--flag for flag-like values; not shell init.", { collect: true })
 .option("--harness <executable:string>", "Pi-compatible executable name/path; defaults to SUBAGENT_PI_BINARY or pi.")
 .option("--no-profile", "Skip PowerShell profiles for init commands; profiles load by default on Windows.")
 .option("--submit <value:boolean>", "Submit the startup prompt; false stages it and requires interactive mode.", { default: true })
 .option("--mode <mode:launchMode>", "Interactive (the default) leaves the agent available for follow-up; batch waits for completion and returns output.", { default: "interactive" as const })
 .option("--background", "Launch without a pane in Herdr App.", { default: false })
 .option("--label <label:string>", "Bookkeeping key=value; repeat for multiple labels. subagent=true is reserved and cannot be overridden.", { collect: true })
 .option("--pi-binary <path:string>", "Pi executable; defaults to SUBAGENT_PI_BINARY or pi on PATH.")
 .example("One-shot review", "subagent launch --mode batch --prompt 'Review the changes' --format json")
 .example("Owned persistent worker", "subagent launch --parent t13x --name reviewer --prompt 'Review the changes'")
 .example("Stage a prompt", "subagent launch --submit false --prompt 'Wait for approval'")
 .example("Empty standby agent", "subagent launch --submit false")
 .action(launchCommand));

command.command("env", new Command()
 .description("Show the subagent environment knobs and whether they are set, without revealing values.")
 .example("Check env knobs", "subagent env")
 .action(envCommand));

command.command("list", new Command()
 .description("List subagents. Filters combine with AND; statuses and shortcuts combine with OR.")
 .type("status", new EnumType(SUBAGENT_STATES))
 .option("--parent=[id:string]", "List children of this terminal; omitted id means self.")
 .option("--self", "List children of the current terminal.")
 .option("--since <cursor:string>", "Only include records changed after this cursor.")
 .option("--active", "Shortcut for --status running --status idle --status waiting.")
 .option("--inactive", "Shortcut for --status finished --status failed.")
 .option("--status <status:status>", "Match a display status; repeat to select multiple statuses.", { collect: true })
 .option("--visible [value:boolean]", "Filter by pane visibility; omitted value means true. Repeat to select both.", { collect: true })
 .option("--hidden", "Shortcut for --visible false.")
 .option("--descendants", "Include nested children recursively.")
 .example("All subagents", "subagent list")
 .example("Current children", "subagent list --parent=self")
 .example("Stopped hidden artifacts", "subagent list --inactive --hidden")
 .example("Selected statuses", "subagent list --status finished --status failed")
 .example("Active descendants", "subagent list --parent=t6f --descendants --active --hidden")
 .action(listCommand));

command.command("agent", new Command()
 .description("Inspect one subagent; defaults to the current terminal when no id is supplied.")
 .arguments("[id:string]")
 .option("--self", "Inspect the current terminal instead of a supplied id.")
 .example("Inspect", "subagent agent t6f")
 .example("Self", "subagent agent --self")
 .action(agentCommand));

command.command("session", new Command()
 .description("Read a Pi session transcript. Requires --head, --tail, or --since.")
 .arguments("<id:string>")
 .type("representation", new EnumType(["entries", "messages", "tree"] as const))
 .option("--head <count:integer>", "Read the first count entries (non-negative).")
 .option("--tail <count:integer>", "Read the last count entries (non-negative).")
 .option("--since <cursor:string>", "Read entries after this cursor.")
 .option("--representation <representation:representation>", "Transcript representation.", { default: "entries" as const })
 .example("Recent messages", "subagent session t6g --tail 10 --representation messages")
 .action(sessionCommand));

command.command("interrupt", new Command()
 .description("Send an interrupt to a subagent.")
 .arguments("<id:string>")
 .option("--reason <text:string>", "Reason for the interrupt.")
 .example("Interrupt", "subagent interrupt t7b --reason 'Task changed'")
 .action(interruptCommand));

command.command("kill", new Command()
 .description("Force-terminate a subagent immediately.")
 .arguments("<id:string>")
 .option("--reason <text:string>", "Reason for terminating the worker.")
 .example("Terminate", "subagent kill t7b")
 .action(killCommand));

command.command("show", new Command()
 .description("Show a hidden terminal with status running, idle, or waiting by giving it a pane in Herdr App. Already-visible terminals are unchanged. Cannot reveal finished or failed terminals.")
 .arguments("<id:string>")
 .example("Show", "subagent show t6f")
 .action(showCommand));

command.command("hide", new Command()
 .description("Hide a visible terminal with status running, idle, or waiting by removing its pane without killing it. Already-hidden terminals are unchanged. Also disables core keep.")
 .arguments("<id:string>")
 .example("Hide", "subagent hide t6f")
 .action(hideCommand));

command.command("adopt", new Command()
 .description("Adopt an existing terminal into subagent accounting. Like launch, omitted --parent means peer; explicit --parent means owned child. Idempotent; does not launch, attach, or change the running process or core parent. Visual nesting requires the compatible App ownership adapter.")
 .arguments("<id:string>")
 .option("--parent <id:string>", "Owner terminal address/name; omitted means independent peer, as in launch.")
 .option("--name <name:string>", "Stable subagent name for accounting; otherwise preserve the existing name.")
 .option("--label <label:string>", "Bookkeeping key=value; repeat. Marker and relationship labels are reserved.", { collect: true })
 .example("Adopt a manual Pi terminal", "subagent adopt t91 --agent")
 .action(adoptCommand));

command.command("rm", new Command()
 .description("Remove a finished subagent artifact.")
 .arguments("<id:string>")
 .example("Remove", "subagent rm t7b")
 .action(removeCommand));

// Cliffy's standalone help/version options reject bookkeeping flags. Agent identity
// has no parsing side effects, so permit it alongside these standalone requests.
const argv = Deno.args.includes("--help") || Deno.args.includes("-h") || Deno.args.includes("--version")
 ? Deno.args.filter(arg => arg !== "--agent") : Deno.args;
command.parse(argv).catch(error => {
 console.error(error instanceof Error ? error.message : String(error));
 Deno.exit(1);
});
