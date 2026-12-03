#!/usr/bin/env bun

import { agentSubagent, formatDisplayPath, interruptSubagent, killSubagent, listSubagents, resolveCurrentSessionFile, resolveCurrentTerminalAddress, rmSubagent, sessionSubagent, terminalDetails, type SessionFormat } from "./subagent-core.ts";

function usage(exitCode = 0): never {
	console.log([
		"Subagent commands",
		"",
		"Usage:",
		"  subagent list [--parent [id]] [--self] [--since <cursor>] [--active-only] [--descendants] [--json]",
		"  subagent agent [--self] <id> [--json]",
		"  subagent session <id> [--head <n>] [--tail <n>] [--since <cursor>] [--format entries|messages|tree] [--json]",
		"  subagent interrupt <id> [--reason <text>] [--json]",
		"  subagent kill <id> [--reason <text>] [--json]",
		"  subagent rm <id> [--json]",
		"",
		"Commands:",
		"  list      List subagents",
		"  agent     Show a single subagent with extra session details",
		"  session   Show a subagent session transcript",
		"  interrupt Send an interrupt to a subagent",
		"  kill      Force-terminate a subagent immediately",
		"  rm        Remove a finished subagent artifact",
		"",
		"Examples:",
		"  subagent list",
		"  subagent list --parent self",
		"  subagent list --parent t6f",
		"  subagent agent t6f",
		"  subagent agent --self",
		"  subagent session t6g",
		"  subagent interrupt t7b",
		"  subagent kill t7b",
		"  subagent rm t7b",
	].join("\n"));
	process.exit(exitCode);
	throw new Error("Unreachable.");
}

function parseArgs(argv: string[]) {
	const args = [...argv];
	const opts: Record<string, string | boolean | undefined> = {};
	const rest: string[] = [];
	while (args.length > 0) {
		const arg = args.shift()!;
		if (arg === "--help" || arg === "-h") {
			opts.help = true;
			continue;
		}
		if (arg === "--json") {
			opts.json = true;
			continue;
		}
		if (arg === "--reason") {
			const value = args.shift();
			if (!value) throw new Error(`Missing value for ${arg}`);
			opts.reason = value;
			continue;
		}
		if (arg === "--active-only") {
			opts.activeOnly = true;
			continue;
		}
		if (arg === "--descendants") {
			opts.descendants = true;
			continue;
		}
		if (arg === "--self") {
			opts.self = true;
			continue;
		}
		if (arg === "--parent") {
			const next = args[0];
			if (next && !next.startsWith("-")) {
				const value = args.shift();
				if (value === "self") opts.parentSelf = true;
				else opts.parent = value;
			} else {
				opts.parentSelf = true;
			}
			continue;
		}
		if (arg === "--since" || arg === "--head" || arg === "--tail" || arg === "--format") {
			const value = args.shift();
			if (!value) throw new Error(`Missing value for ${arg}`);
			opts[arg.slice(2)] = value;
			continue;
		}
		if (arg.startsWith("--parent=")) {
			const value = arg.slice("--parent=".length).trim();
			if (!value || value === "self") opts.parentSelf = true;
			else opts.parent = value;
			continue;
		}
		if (arg.startsWith("--since=")) opts.since = arg.slice("--since=".length);
		else if (arg.startsWith("--head=")) opts.head = arg.slice("--head=".length);
		else if (arg.startsWith("--tail=")) opts.tail = arg.slice("--tail=".length);
		else if (arg.startsWith("--format=")) opts.format = arg.slice("--format=".length);
		else if (arg.startsWith("--reason=")) opts.reason = arg.slice("--reason=".length);
		else rest.push(arg);
	}
	return { opts, rest };
}

function fmtRecord(record: {
	id: string;
	name: string;
	state: string;
	mode: string;
	keep: boolean;
	parentId?: string;
	cwd?: string;
	displayCwd?: string;
	cursor?: string;
	labels?: Record<string, string>;
	exitCode?: number;
	reason?: string;
	selfId?: string;
	piSessionId?: string;
	piSessionFile?: string;
}) {
	const lines = [
		`id: ${record.id}`,
		`name: ${record.name}`,
		`state: ${record.state}`,
		`mode: ${record.mode}`,
		`keep: ${record.keep}`,
	];
	if (record.parentId) lines.push(`parent: ${record.parentId}`);
	if (record.cwd) lines.push(`cwd: ${record.displayCwd ?? formatDisplayPath(record.cwd) ?? record.cwd}`);
	if (record.selfId) lines.push(`selfId: ${record.selfId}`);
	if (record.cursor) lines.push(`cursor: ${record.cursor}`);
	if (record.piSessionId) lines.push(`piSessionId: ${record.piSessionId}`);
	if (record.piSessionFile) lines.push(`piSessionFile: ${record.piSessionFile}`);
	if (record.exitCode !== undefined) lines.push(`exitCode: ${record.exitCode}`);
	if (record.reason) lines.push(`reason: ${record.reason}`);
	if (record.labels && Object.keys(record.labels).length > 0) lines.push(`labels: ${JSON.stringify(record.labels)}`);
	return lines.join("\n");
}

function padTable(rows: Array<{ id: string; name: string; state: string; mode: string; parent: string; cwd: string }>) {
	const headers = ["ID", "NAME", "STATE", "MODE", "PARENT", "CWD"];
	const columns = [
		["id", ...rows.map((r) => r.id)],
		["name", ...rows.map((r) => r.name)],
		["state", ...rows.map((r) => r.state)],
		["mode", ...rows.map((r) => r.mode)],
		["parent", ...rows.map((r) => r.parent)],
		["cwd", ...rows.map((r) => r.cwd)],
	] as const;
	const widths = columns.map(([header, ...values]) => Math.max(header.length, ...values.map((v) => String(v).length)));
	const row = (values: string[]) => values.map((v, i) => v.padEnd(widths[i])).join("  ").trimEnd();
	return [row(headers), ...rows.map((r) => row([r.id, r.name, r.state, r.mode, r.parent, r.cwd]))].join("\n");
}

function printJson(value: unknown) {
	console.log(JSON.stringify(value, null, 2));
}

async function agentCommand(argv: string[]) {
	const { opts, rest } = parseArgs(argv);
	if (opts.help) usage(0);
	const id = opts.self ? await resolveCurrentTerminalAddress() : rest[0];
	if (!id) throw new Error("subagent agent requires an id or --self.");
	const [currentSessionFile, currentTerminalId] = await Promise.all([
		resolveCurrentSessionFile({ cwd: process.cwd() }),
		resolveCurrentTerminalAddress().catch(() => undefined),
	]);
	const details = await agentSubagent({
		id,
		self: Boolean(opts.self),
		cwd: process.cwd(),
		currentSessionFile,
		currentTerminalId,
	});
	if (opts.json) return printJson(details);
	console.log(fmtRecord(details));
}

async function listCommand(argv: string[]) {
	const { opts } = parseArgs(argv);
	if (opts.help) usage(0);

	const json = Boolean(opts.json);
	const descendants = Boolean(opts.descendants);
	const includeFinished = !Boolean(opts.activeOnly);
	const since = typeof opts.since === "string" ? opts.since : undefined;
	const parentId = opts.parentSelf || opts.self
		? await resolveCurrentTerminalAddress()
		: typeof opts.parent === "string" && opts.parent.trim() && opts.parent.trim() !== "self"
			? opts.parent.trim()
			: undefined;

	const result = await listSubagents({ parentId, descendants, includeFinished, since });
	if (json) return printJson(result);
	if (result.records.length === 0) {
		console.log("(no subagents)");
		return;
	}
	const rows = result.records.map((record: any) => ({
		id: record.id,
		name: record.name,
		state: record.state,
		mode: record.keep ? "keep" : "print",
		parent: record.parentId ?? "-",
		cwd: record.displayCwd ?? "-",
	}));
	console.log(padTable(rows));
}

async function sessionCommand(argv: string[]) {
	const { opts, rest } = parseArgs(argv);
	if (opts.help) usage(0);
	const id = rest[0];
	if (!id) throw new Error("subagent session requires an id.");
	const head = typeof opts.head === "string" ? Number(opts.head) : undefined;
	const tail = typeof opts.tail === "string" ? Number(opts.tail) : undefined;
	const since = typeof opts.since === "string" ? opts.since : undefined;
	if (head === undefined && tail === undefined && since === undefined) {
		throw new Error("subagent session requires --head, --tail, or --since to avoid an unfiltered read.");
	}
	const [currentSessionFile, currentTerminalId] = await Promise.all([
		resolveCurrentSessionFile({ cwd: process.cwd() }),
		resolveCurrentTerminalAddress().catch(() => undefined),
	]);
	const result = await sessionSubagent({
		id,
		head,
		tail,
		since,
		format: (typeof opts.format === "string" ? opts.format : "entries") as SessionFormat,
		cwd: process.cwd(),
		currentSessionFile,
		currentTerminalId,
	});
	if (opts.json) return printJson(result);
	console.log(result.text);
}

async function passthroughCommand(argv: string[], action: "rm" | "interrupt" | "kill") {
	const { opts, rest } = parseArgs(argv);
	if (opts.help) usage(0);
	const id = rest[0];
	if (!id) throw new Error(`subagent ${action} requires an id.`);
	const json = Boolean(opts.json);
	const reason = typeof opts.reason === "string" ? opts.reason : undefined;

	if (action === "rm") {
		const result = await rmSubagent(id);
		if (json) return printJson(result);
		const stateBits = [
			result.state ? `state=${result.state}` : null,
			result.status ? `status=${result.status}` : null,
			result.keep === undefined ? null : `keep=${String(result.keep)}`,
			result.rm === undefined ? null : `rm=${String(result.rm)}`,
		].filter((value): value is string => Boolean(value));
		console.log(`Removed subagent ${result.id}${stateBits.length > 0 ? ` (${stateBits.join(", ")})` : ""}.`);
		return;
	}

	if (action === "interrupt") {
		const result = await interruptSubagent(id, { reason });
		if (json) return printJson(result);
		console.log(result.interrupted ? `Interrupted subagent ${result.id}.` : `Interrupt requested for subagent ${result.id}.`);
		return;
	}

	const result = await killSubagent(id, { reason });
	if (json) return printJson(result);
	console.log(result.killed ? `Killed subagent ${result.id}.` : `Kill requested for subagent ${result.id}.`);
}

async function main() {
	const [command, ...rest] = process.argv.slice(2);
	if (!command || command === "--help" || command === "-h") usage(0);
	if (command === "list") return listCommand(rest);
	if (command === "agent") return agentCommand(rest);
	if (command === "session") return sessionCommand(rest);
	if (command === "rm") return passthroughCommand(rest, "rm");
	if (command === "interrupt") return passthroughCommand(rest, "interrupt");
	if (command === "kill") return passthroughCommand(rest, "kill");
	throw new Error(`Unknown subagent command: ${command}`);
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});
