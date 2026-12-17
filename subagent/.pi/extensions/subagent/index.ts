import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	agentSubagent as coreAgentSubagent,
	adoptSubagent as coreAdoptSubagent,
	resolveSubagentTerminal,
	formatDisplayPath,
	interruptSubagent as coreInterruptSubagent,
	killSubagent as coreKillSubagent,
	listSubagents as coreListSubagents,
	resolveCurrentTerminalAddress,
	rmSubagent as coreRmSubagent,
	sessionSubagent as coreSessionSubagent,
} from "../../../subagent-core.ts";

import { presentTerminal, requireHerdrWindow, withStationLock } from "../../../station.ts";
import { prependDubbed, withInit } from "../../../init.ts";
import { buildHarnessArgs, resolveHarness, THINKING_LEVELS, validateShellOptions } from "../../../harness.ts";
import { waitForStartupAck } from "../../../startup-ack.ts";
import { normalizeCwd } from "../../../paths.ts";
import { subagentEnvRows } from "../../../env.ts";

const SUBAGENT_CHILD_ENV = "SUBAGENT_CHILD";

const SUBAGENT_AGENT_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;

type TerminalRecord = {
	address: string;
	agent?: string;
	argv?: string[];
	cols?: number;
	created_ms?: number;
	cwd?: string;
	die_with_parent?: boolean;
	exit_code?: number | null;
	finished_ms?: number | null;
	identity?: string;
	keep?: boolean;
	labels?: Record<string, string>;
	name?: string | null;
	notify?: boolean;
	parent?: string | null;
	reason?: string | null;
	reported?: boolean;
	rm?: boolean;
	rows?: number;
	screen?: string;
	signal?: string | null;
	state?: string;
	status?: { app?: string; state?: string } | null;
	status_ms?: number | null;
	template?: string | null;
	title?: string;
	turn?: number;
};

function validateAgentName(name: string): string {
	const trimmed = name.trim();
	if (!trimmed) throw new Error("Agent name is required.");
	if (!SUBAGENT_AGENT_NAME_PATTERN.test(trimmed)) {
		throw new Error("Agent name must match ^[a-z][a-z0-9_-]{0,31}$.");
	}
	return trimmed;
}

function slugify(value: string, fallback = "subagent"): string {
	const slug = value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return slug || fallback;
}

function makeDisplayName(prompt: string): string {
	const words = prompt.trim().split(/\s+/).filter(Boolean).slice(0, 3).join("-");
	const base = slugify(words || "subagent");
	const suffix = Math.random().toString(36).slice(2, 6);
	const name = `subagent-${base}-${suffix}`.slice(0, 32);
	return validateAgentName(name.replace(/^-+|-+$/g, "") || "subagent");
}

function forbidSelfAction(currentId: string, targetId: string, action: string): void {
	if (currentId === targetId) {
		throw new Error(`Refusing to ${action} the current session (${currentId}). Use subagent_agent with self=true to inspect it first.`);
	}
}

function getPiInvocation(args: string[], harness?: string): { command: string; args: string[] } {
	return { command: resolveHarness(harness), args };
}

function buildKeepPromptBody(input: {
	name: string;
	cwd: string;
	prompt: string;
	parentId?: string;
	labels?: Record<string, string>;
}): string {
	const labelLines = Object.entries(input.labels ?? {}).map(([key, value]) => `${key}: ${value}`);
	return [
		`Name: ${input.name}`,
		...(input.parentId ? [`Parent terminal: ${input.parentId}`] : ["Relationship: peer (no owner)"]),
		`Working directory: ${input.cwd}`,
		...(labelLines.length > 0 ? ["", "Labels:", ...labelLines] : []),
		"",
		...(input.parentId ? [
			"You are a subagent: an owned child.",
			`Report results to your parent at Herdr terminal ${input.parentId}; ask your parent when a decision or clarification is needed.`,
			"To contact your parent, use intercom's session list to find the Pi session in your parent Herdr terminal, then send to that Pi session. The parent terminal address is not a Pi session ID.",
		] : ["You are an agent: an independent peer with no owner. Follow the task's coordination instructions."]),
		"",
		"Task:",
		input.prompt.trim() || "Remain available for intercom follow-up.",
		"",
	].join("\n");
}

async function runProcess(command: string, args: string[], options?: { cwd?: string; input?: string }): Promise<{ stdout: string; stderr: string; exitCode: number | null; signal: NodeJS.Signals | null }> {
	return await new Promise((resolve, reject) => {
		const child = spawn(command, args, {
			cwd: options?.cwd,
			env: process.env,
			stdio: ["pipe", "pipe", "pipe"],
		});

		let stdout = "";
		let stderr = "";

		child.stdout?.setEncoding("utf8");
		child.stderr?.setEncoding("utf8");
		child.stdout?.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr?.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("error", reject);
		child.on("close", (exitCode, signal) => {
			resolve({ stdout, stderr, exitCode, signal });
		});

		if (options?.input !== undefined) {
			child.stdin?.write(options.input);
		}
		child.stdin?.end();
	});
}

async function runHc(args: string[], options?: { cwd?: string }): Promise<{ stdout: string; stderr: string; exitCode: number | null; signal: NodeJS.Signals | null }> {
	return await runProcess("hc", args, { cwd: options?.cwd });
}

async function runHcJson<T>(args: string[], options?: { cwd?: string }): Promise<T> {
	const result = await runHc(args, options);
	const payload = result.stdout.trim();
	if (result.exitCode !== 0) {
		throw new Error(`hc ${args.join(" ")} failed with exit code ${result.exitCode ?? "unknown"}. ${result.stderr || payload}`.trim());
	}
	if (!payload) {
		throw new Error(`hc ${args.join(" ")} returned no JSON output.`);
	}
	try {
		const parsed = JSON.parse(payload) as T & { error?: { message?: string } };
		if (parsed && typeof parsed === "object" && "error" in parsed) {
			throw new Error((parsed as { error?: { message?: string } }).error?.message ?? `hc ${args.join(" ")} returned an error payload.`);
		}
		return parsed;
	} catch (error) {
		if (error instanceof Error && error.message.startsWith("hc ")) throw error;
		throw new Error(`Failed to parse hc JSON for ${args.join(" ")}: ${payload}`);
	}
}

function getCurrentCursor(record: TerminalRecord): number {
	return record.status_ms ?? record.finished_ms ?? record.created_ms ?? record.turn ?? 0;
}

function getTerminalState(record: TerminalRecord): "running" | "idle" | "waiting" | "finished" | "failed" {
	if (record.state === "finished") {
		if ((record.exit_code ?? 0) !== 0 || (record.reason && record.reason !== "exited")) return "failed";
		return "finished";
	}

	if (record.state === "live") {
		if (record.status?.state === "working") return "running";
		if (record.status?.state === "done") return "idle";
		return "waiting";
	}

	if ((record.exit_code ?? 0) !== 0) return "failed";
	return "waiting";
}

function getTerminalMode(record: TerminalRecord): "print" | "keep" {
	return record.keep ? "keep" : "print";
}

function terminalDetails(record: TerminalRecord): {
	id: string;
	name: string;
	state: "running" | "idle" | "waiting" | "finished" | "failed";
	mode: "print" | "keep";
	keep: boolean;
	background?: boolean;
	visible?: boolean;
	parentId?: string;
	sessionId?: string;
	terminalId?: string;
	exitCode?: number | null;
	reason?: string | null;
	cursor: string;
	cwd?: string;
	labels?: Record<string, string>;
} {
	const name = record.name ?? record.title ?? record.address;
	const state = getTerminalState(record);
	const mode = getTerminalMode(record);
	const cursor = String(getCurrentCursor(record));
	const visible = Boolean(record.labels?.["herdr.space"]);
	const background = visible ? false : undefined;

	return {
		id: record.address,
		name,
		state,
		mode,
		keep: Boolean(record.keep),
		background,
		visible,
		parentId: record.parent ?? undefined,
		sessionId: record.address,
		terminalId: record.address,
		exitCode: record.exit_code ?? undefined,
		reason: record.reason ?? undefined,
		cursor,
		cwd: record.cwd ? normalizeCwd(record.cwd) : undefined,
		labels: record.labels,
	};
}

async function listAllTerminals(): Promise<TerminalRecord[]> {
	const payload = await runHcJson<{ hidden_finished?: number; terminals?: TerminalRecord[] }>(["ls", "--all", "--json"]);
	if (Array.isArray(payload)) return payload as TerminalRecord[];
	return payload.terminals ?? [];
}

async function getTerminalRecord(id: string): Promise<TerminalRecord> {
	return await runHcJson<TerminalRecord>(["get", "--json", id]);
}

async function resolveTerminalRecord(id: string): Promise<TerminalRecord> {
	try {
		return await getTerminalRecord(id);
	} catch {
		const all = await listAllTerminals();
		const exact = all.find((record) => record.address === id || record.name === id || record.title === id);
		if (exact) return exact;

		const prefixMatches = all.filter((record) => record.address.startsWith(id) || (record.name?.startsWith(id) ?? false));
		if (prefixMatches.length === 1) return prefixMatches[0];
		if (prefixMatches.length > 1) {
			throw new Error(`Ambiguous terminal reference: ${id}`);
		}
		throw new Error(`Unknown terminal reference: ${id}`);
	}
}

async function labelTerminal(address: string, labels: Record<string, string>): Promise<void> {
	const pairs = Object.entries(labels)
		.filter(([, value]) => value.trim().length > 0)
		.map(([key, value]) => `${key}=${value}`);
	if (pairs.length === 0) return;
	const result = await runHc(["label", address, ...pairs]);
	if (result.exitCode !== 0) {
		throw new Error(`hc label failed for ${address}: ${result.stderr || result.stdout}`.trim());
	}
}

async function spawnInteractiveKeepSubagent(input: {
	args?: string[];
	harness?: string;
	dissolve?: boolean;
	init?: string[];
	noProfile?: boolean;
	name: string;
	prompt: string;
	cwd?: string;
	cleanup?: boolean;
	hcBinary?: string;
	noNotify?: boolean;
	submit?: boolean;
	parentId?: string;
	labels?: Record<string, string>;
}): Promise<{ address: string; command: string; args: string[]; code: number; stdout: string; stderr: string }> {
	const command = input.hcBinary?.trim() || process.env.HERDR_HC_BINARY?.trim() || "hc";
	const cwd = normalizeCwd(input.cwd?.trim() || process.cwd());
	if (!input.noNotify) await requireHerdrWindow();
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "subagent-startup-"));
	const promptPath = path.join(tempDir, "prompt.md");
	const args = [
		"run",
		"--json",
		"--bg",
		"--outlive-parent",
		"--keep",
		...(input.parentId ? ["--parent", input.parentId] : ["--no-parent"]),
		...(input.noNotify ? ["--no-notify"] : []),
		...(input.cleanup ? ["--rm"] : []),
		"--name",
		validateAgentName(input.name),
		"--cwd",
		cwd,
		resolveHarness(input.harness),
		"--extension", fileURLToPath(new URL("../../../startup-prompt.ts", import.meta.url)),
		"--subagent-prompt-file", promptPath,
		"--subagent-prompt-mode", input.submit === false ? "stage" : "submit",
	] as const;

	const promptBody = !input.prompt.trim() ? "" : buildKeepPromptBody({
		name: input.name,
		cwd,
		prompt: input.prompt,
		parentId: input.parentId,
		labels: input.labels,
	});

	await writeFile(promptPath, promptBody, { encoding: "utf8", mode: 0o600 });
	const piIndex = args.indexOf("--extension") - 1;
	const gateFile = path.join(tempDir, "presented.ready");
	const invocation = await withInit({ command: resolveHarness(input.harness), args: [...(input.args ?? []), ...args.slice(piIndex + 1)] }, input.init, tempDir, { noProfile: input.noProfile, gateFile, keep: true, dissolve: input.dissolve });
	const launchArgs = [...args.slice(0, piIndex), invocation.command, ...invocation.args];
	return await new Promise((resolve, reject) => {
		const child = spawn(command, launchArgs, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout?.on("data", (chunk: Buffer | string) => {
			stdout += chunk.toString();
		});
		child.stderr?.on("data", (chunk: Buffer | string) => {
			stderr += chunk.toString();
		});
		child.on("error", reject);
		child.on("close", async (code) => {
			if (code !== 0) {
				reject(new Error(`hc spawn failed with exit code ${code ?? "unknown"}. ${stderr || stdout}`.trim()));
				return;
			}
			try {
				const parsed = JSON.parse(stdout) as { address?: string };
				if (!parsed.address) throw new Error(`Missing terminal address in hc output: ${stdout}`);

				await labelTerminal(parsed.address, {
					...(input.parentId ? { "subagent.parentId": input.parentId } : {}),
					"subagent.name": input.name,
					"subagent.mode": "keep",
					...(input.labels ?? {}),
					subagent: "true",
					"subagent.relationship": input.parentId ? "child" : "peer",
				});

				if (!input.noNotify) await presentTerminal(parsed.address, cwd);
				await writeFile(gateFile, "ready", { mode: 0o600 });
				await waitForStartupAck(parsed.address, promptPath, input.submit === false ? "stage" : "submit");
				await rm(tempDir, { recursive: true, force: true });
				resolve({
					address: parsed.address,
					command,
					args: [...launchArgs],
					code: 0,
					stdout,
					stderr,
				});
			} catch (error) {
				reject(error);
			}
		});
	});
}

async function spawnVisibleHerdrAgent(input: {
	args?: string[];
	harness?: string;
	dissolve?: boolean;
	init?: string[];
	noProfile?: boolean;
	submit?: boolean;
	name: string;
	prompt: string;
	cwd?: string;
	cleanup?: boolean;
	hcBinary?: string;
	parentId?: string;
	labels?: Record<string, string>;
}): Promise<{ address: string; command: string; args: string[]; code: number; stdout: string; stderr: string }> {
	return await spawnInteractiveKeepSubagent({
		args: input.args,
		harness: input.harness,
		dissolve: input.dissolve,
		init: input.init,
		noProfile: input.noProfile,
		name: input.name,
		prompt: input.prompt,
		cwd: input.cwd,
		cleanup: input.cleanup,
		hcBinary: input.hcBinary,
		noNotify: false,
		submit: input.submit,
		parentId: input.parentId,
		labels: input.labels,
	});
}

async function runPrintSubagent(options: {
	args?: string[];
	harness?: string;
	dissolve?: boolean;
	init?: string[];
	noProfile?: boolean;
	cwd: string;
	name: string;
	prompt: string;
	labels?: Record<string, string>;
	background?: boolean;
	parentId?: string;
}): Promise<{ stdout: string; stderr: string; exitCode: number | null; signal: NodeJS.Signals | null; terminalId?: string; launch: { command: string; args: string[] } }> {
	const tempDir = await mkdtemp(path.join(os.tmpdir(), "subagent-child-"));
	const promptPath = path.join(tempDir, "prompt.md");
	const labelLines = Object.entries(options.labels ?? {}).map(([key, value]) => `${key}: ${value}`);
	const promptBody = [
		"# Subagent task",
		"",
		`Name: ${options.name}`,
		`Working directory: ${options.cwd}`,
		...(labelLines.length > 0 ? ["", "Labels:", ...labelLines] : []),
		"",
		"Task:",
		options.prompt.trim(),
		"",
	].join("\n");

	try {
		await writeFile(promptPath, promptBody, { encoding: "utf8", mode: 0o600 });
		const gateFile = path.join(tempDir, "presented.ready");
		const invocation = await withInit(getPiInvocation([...(options.args ?? []), "-p", "--name", validateAgentName(options.name), `@${promptPath}`], options.harness), options.init, tempDir, { noProfile: options.noProfile, gateFile, dissolve: options.dissolve });
		{
			if (!options.background) await requireHerdrWindow();
			const resultPath = path.join(tempDir, "result.json");
			const runnerPath = path.join(tempDir, "runner.cjs");
			await writeFile(runnerPath, `const {spawn}=require('node:child_process'); const fs=require('node:fs');
const child=spawn(${JSON.stringify(invocation.command)},${JSON.stringify(invocation.args)}, {env:{...process.env,SUBAGENT_CHILD:'1'},stdio:['ignore','pipe','pipe']});
let stdout='',stderr=''; child.stdout.on('data',c=>{stdout+=c;process.stdout.write(c)}); child.stderr.on('data',c=>{stderr+=c;process.stderr.write(c)});
child.on('error',e=>{fs.writeFileSync(${JSON.stringify(resultPath)},JSON.stringify({stdout,stderr:String(e),exitCode:1,signal:null}));process.exitCode=1});
child.on('close',(exitCode,signal)=>{fs.writeFileSync(${JSON.stringify(resultPath)},JSON.stringify({stdout,stderr,exitCode,signal}));process.exitCode=exitCode||0});`);
			const args = ["run", "--json", "--bg", "--keep", "--outlive-parent", ...(options.parentId ? ["--parent", options.parentId] : ["--no-parent"]), "--name", options.name, "--cwd", options.cwd, process.execPath, runnerPath];
			const launched = await runHcJson<{ address: string }>(args);
			await labelTerminal(launched.address, { ...options.labels, subagent: "true", "subagent.relationship": options.parentId ? "child" : "peer", "subagent.name": options.name, "subagent.mode": "print", ...(options.parentId ? { "subagent.parentId": options.parentId } : {}) });
			if (!options.background) await presentTerminal(launched.address, options.cwd);
			await writeFile(gateFile, "ready", { mode: 0o600 });
			let output;
			for (;;) {
				try { output = JSON.parse(await readFile(resultPath, "utf8")); break; }
				catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
					const record = await getTerminalRecord(launched.address);
					if (record.state === "finished") throw new Error(`Worker ${launched.address} exited without a result.`);
					await new Promise(resolve => setTimeout(resolve, 100));
				}
			}
			return { ...output, terminalId: launched.address, launch: { command: "hc", args } };
		}

	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
}

function selectTerminalRecords(records: TerminalRecord[], parentId: string, descendants = false): TerminalRecord[] {
	const directChildren = records.filter((record) => record.parent === parentId);
	if (!descendants) return directChildren;

	const selected = new Map<string, TerminalRecord>();
	const queue = [...directChildren];
	while (queue.length > 0) {
		const record = queue.shift()!;
		if (selected.has(record.address)) continue;
		selected.set(record.address, record);
		for (const child of records) {
			if (child.parent === record.address && !selected.has(child.address)) {
				queue.push(child);
			}
		}
	}

	return [...selected.values()].sort((a, b) => getCurrentCursor(a) - getCurrentCursor(b));
}

function applyLineWindow(lines: string[], head?: number, tail?: number): { lines: string[]; truncated: boolean } {
	const hasHead = typeof head === "number" && head >= 0;
	const hasTail = typeof tail === "number" && tail >= 0;

	if (!hasHead && !hasTail) {
		return { lines, truncated: false };
	}

	if (hasHead && hasTail) {
		const tailCount = tail ?? 0;
		if (lines.length <= (head ?? 0) + tailCount) {
			return { lines, truncated: false };
		}
		return {
			lines: [...lines.slice(0, head), "…", ...lines.slice(-tailCount)],
			truncated: true,
		};
	}

	if (hasHead) {
		return {
			lines: lines.slice(0, head),
			truncated: lines.length > head,
		};
	}

	const tailCount = tail ?? 0;
	return {
		lines: lines.slice(-tailCount),
		truncated: lines.length > tailCount,
	};
}

function parseSince(value?: string): number | null {
	if (!value) return null;
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : null;
}

function readSessionPayload(input: {
	record: TerminalRecord;
	read: { complete?: boolean; how?: string; text?: string };
	format: "entries" | "messages" | "tree";
	head?: number;
	tail?: number;
	since?: string;
}) {
	const text = input.read.text ?? "";
	const allLines = text.length > 0 ? text.split(/\r?\n/) : [];
	const sinceCursor = parseSince(input.since);
	const cursor = String(getCurrentCursor(input.record));
	if (sinceCursor !== null && Number(cursor) <= sinceCursor) {
		return {
			cursor,
			truncated: false,
			entries: [],
			messages: [],
			tree: {
				id: input.record.address,
				name: input.record.name ?? input.record.title ?? input.record.address,
				state: getTerminalState(input.record),
				mode: getTerminalMode(input.record),
				keep: Boolean(input.record.keep),
				parentId: input.record.parent ?? undefined,
				terminalId: input.record.address,
				sessionId: input.record.address,
				children: [],
			},
		};
	}

	const window = applyLineWindow(allLines, input.head, input.tail);
	const transcriptText = window.lines.join("\n");
	const base = {
		cursor,
		complete: input.read.complete ?? false,
		how: input.read.how,
		truncated: window.truncated,
		totalLines: allLines.length,
		visibleLines: window.lines.length,
	};

	if (input.format === "messages") {
		return {
			...base,
			entries: window.lines.map((line, index) => ({ index, cursor, role: "assistant", text: line })),
			messages: [
				{
					role: "assistant",
					cursor,
					content: transcriptText,
				},
			],
			tree: {
				id: input.record.address,
				name: input.record.name ?? input.record.title ?? input.record.address,
				state: getTerminalState(input.record),
				mode: getTerminalMode(input.record),
				keep: Boolean(input.record.keep),
				parentId: input.record.parent ?? undefined,
				terminalId: input.record.address,
				sessionId: input.record.address,
				children: [],
				message: transcriptText,
			},
		};
	}

	if (input.format === "tree") {
		return {
			...base,
			entries: window.lines.map((line, index) => ({ index, cursor, kind: "screen", text: line })),
			messages: [
				{
					role: "assistant",
					cursor,
					content: transcriptText,
				},
			],
			tree: {
				id: input.record.address,
				name: input.record.name ?? input.record.title ?? input.record.address,
				state: getTerminalState(input.record),
				mode: getTerminalMode(input.record),
				keep: Boolean(input.record.keep),
				parentId: input.record.parent ?? undefined,
				terminalId: input.record.address,
				sessionId: input.record.address,
				children: [],
				transcript: window.lines,
			},
		};
	}

	return {
		...base,
		entries: window.lines.map((line, index) => ({ index, cursor, kind: "screen", text: line })),
		messages: [
			{
				role: "assistant",
				cursor,
				content: transcriptText,
			},
		],
		tree: {
			id: input.record.address,
			name: input.record.name ?? input.record.title ?? input.record.address,
			state: getTerminalState(input.record),
			mode: getTerminalMode(input.record),
			keep: Boolean(input.record.keep),
			parentId: input.record.parent ?? undefined,
			terminalId: input.record.address,
			sessionId: input.record.address,
			children: [],
		},
	};
}

async function stopOrKillTerminal(id: string, kind: "interrupt" | "kill"): Promise<TerminalRecord> {
	const target = await resolveSubagentTerminal(id);
	const command = kind === "interrupt" ? "interrupt" : "kill";
	const result = await runHc([command, target.address]);
	if (result.exitCode !== 0) {
		throw new Error(`hc ${command} failed for ${target.address}: ${result.stderr || result.stdout}`.trim());
	}
	try {
		return await resolveTerminalRecord(target.address);
	} catch {
		return {
			...target,
			state: "finished",
			reason: kind === "kill" ? "killed" : "interrupted",
			exit_code: kind === "kill" ? (target.exit_code ?? 1) : target.exit_code,
		};
	}
}

export default function (pi: ExtensionAPI) {
	if (process.env[SUBAGENT_CHILD_ENV] === "1") return;

	pi.registerTool({
		name: "subagent",
		label: "Subagent",
		executionMode: "sequential",
		description: "Launch an independent peer by default, or an owned child with an explicit parent, in Herdr App.",
		promptSnippet: "Launch a delegated Subagent for a one-shot (batch) or interactive task.",
		promptGuidelines: [
			"Omit subagent parent for an independent peer; pass your own terminal tid explicitly for an owned child.",
			"Use subagent with mode=\"batch\" for disposable one-shot work that returns output.",
			"Use subagent with mode=\"interactive\" (the default) when the work must remain inspectable in Herdr App and coordinate over pi-intercom.",
			"Use subagent_agent with self=true to identify your own session before using interrupt, kill, or rm.",
			"Use subagent with background=true when the child should not be presented in Herdr App.",
			"Use subagent to run work in Herdr App, not the herdr CLI/TUI.",
		],
		parameters: Type.Object({
			parent: Type.Optional(Type.String({ description: "Owner Herdr terminal address/name (not a Pi session ID). Omit for an unowned peer." })),
			name: Type.Optional(Type.String({ description: "Optional stable display name." })),
			cwd: Type.Optional(Type.String({ description: "Working directory for the child subagent." })),
			prompt: Type.Optional(Type.String({ description: "Initial task prompt. Required when submit is true (the default); omit with submit=false for an empty standby agent." })),
			bootstrap: Type.Optional(Type.Array(Type.String({ description: "Command to run before Pi." }), { description: "Ordered commands after tab presentation, before Pi, in one shell: PowerShell with profiles on Windows, sh elsewhere. Failure stops launch; environment and cwd changes carry into Pi." })),
			tabname: Type.Optional(Type.Array(Type.String(), { description: "Names shown on the Herdr tab." })),
			submit: Type.Optional(Type.Boolean({ description: "Submit the prompt immediately (press Enter). Defaults to true. False stages it in the editor without acting and requires interactive mode." })),
			dissolve: Type.Optional(Type.Boolean({ description: "Leave no shell open after Pi exits. With bootstrap, run setup first in the same shell; otherwise launch Pi directly. Defaults to false." })),
			model: Type.Optional(Type.String({ description: "Model pattern or ID for the Pi harness (for example, provider/id or id)." })),
			thinking: Type.Optional(Type.Union(THINKING_LEVELS.map(level => Type.Literal(level)), { description: "Thinking level for the Pi harness: off, minimal, low, medium, high, xhigh, or max." })),
			terms: Type.Optional(Type.Array(Type.String(), { description: "Notebook term names to preload via nt bootstrap (--terms). Omitted or empty adds nothing." })),
			args: Type.Optional(Type.Array(Type.String(), { description: "Extra harness argv elements in order, preserving boundaries (including empty strings). Not shell bootstrap. Omitted or empty adds nothing." })),
			harness: Type.Optional(Type.String({ description: "Pi-compatible executable name or path. Defaults to SUBAGENT_PI_BINARY or pi; not an arbitrary agent protocol." })),
			noProfile: Type.Optional(Type.Boolean({ description: "Skip PowerShell profiles for bootstrap commands; profiles load by default on Windows." })),
			mode: Type.Optional(Type.Union([Type.Literal("interactive"), Type.Literal("batch")], { description: "Interactive (the default) keeps the subagent session around after the task finishes; batch runs one-shot and returns output." })),
			background: Type.Optional(Type.Boolean({ description: "Launch without Herdr-visible presentation. Defaults to false." })),
			labels: Type.Optional(Type.Record(Type.String(), Type.String({ description: "Bookkeeping metadata for Herdr App. subagent=true is reserved and cannot be overridden." }))),
		}),
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			if (signal?.aborted) throw new Error("Subagent launch was aborted.");
			const bootstrap = prependDubbed(params.bootstrap, params.tabname);
			const keep = (params.mode ?? "interactive") !== "batch";
			params = { ...params, args: buildHarnessArgs(params) };
			validateShellOptions(params.dissolve, bootstrap);
			resolveHarness(params.harness);
			if (bootstrap?.some(command => !command.trim())) throw new Error("bootstrap commands must not be blank.");

			if (params.submit === false && !keep) throw new Error("submit=false requires interactive mode so the staged prompt remains available.");
			if (params.submit !== false && !params.prompt?.trim()) {
				throw new Error("subagent requires a prompt when submitting.");
			}
			if (params.parent !== undefined && !params.parent.trim()) throw new Error("parent must be a terminal reference; omit it for a peer.");
			if (params.parent?.trim() === "self") throw new Error("parent 'self' is no longer supported; omit parent for a peer or pass the caller's tid explicitly, e.g. parent: 't13x'.");

			const cwd = normalizeCwd(params.cwd ?? ".", ctx.cwd);
			return await withStationLock(cwd, async () => {
			const name = params.name?.trim() || makeDisplayName(params.prompt ?? "subagent");
			const parentId = params.parent === undefined ? undefined
				: (await resolveTerminalRecord(params.parent.trim())).address;
			// Best-effort caller identity for reporting: never block a launch on it.
			let callerTid: string | undefined;
			try { callerTid = await resolveCurrentTerminalAddress(); } catch { callerTid = undefined; }
			const labels: Record<string, string> = { ...(params.labels ?? {}), subagent: "true", "subagent.relationship": parentId ? "child" : "peer" };
			delete labels.parentId;
			delete labels["subagent.parentId"];
			delete labels["herdr.space"];
			delete labels["herdr.tab"];

			if (keep) {
				const background = params.background ?? false;
				const result = await (background ? spawnInteractiveKeepSubagent : spawnVisibleHerdrAgent)({
					cwd,
					name,
					prompt: params.prompt ?? "",
					noNotify: background,
					submit: params.submit ?? true,
					args: params.args,
					harness: params.harness,
					dissolve: params.dissolve,
					init: bootstrap,
					noProfile: params.noProfile,
					labels,
					parentId,
				});

				onUpdate?.({
					content: [{ type: "text", text: background ? `Launched background interactive subagent ${name} (tid ${result.address}, caller tid ${callerTid ?? "unknown"}) at ${formatDisplayPath(cwd) ?? cwd}.` : `Launched interactive subagent ${name} (tid ${result.address}, caller tid ${callerTid ?? "unknown"}) in Herdr App at ${formatDisplayPath(cwd) ?? cwd}.` }],
					details: {
						id: name,
						name,
						state: "running",
						mode: "keep",
						keep: true,
						background,
						visible: !background,
						parentId,
						callerTid,
						cwd,
						displayCwd: formatDisplayPath(cwd),
						sessionId: result.address,
						terminalId: result.address,
						labels,
						launch: { command: result.command, args: result.args },
						command: result.command,
						args: result.args,
						code: result.code,
						stdout: result.stdout,
						stderr: result.stderr,
					},
				});

				return {
					content: [{ type: "text", text: background ? `Background interactive subagent launched: ${name} (tid ${result.address}, caller tid ${callerTid ?? "unknown"}) at ${formatDisplayPath(cwd) ?? cwd}` : `Interactive subagent launched: ${name} (tid ${result.address}, caller tid ${callerTid ?? "unknown"}) at ${formatDisplayPath(cwd) ?? cwd}` }],
					details: {
						id: name,
						name,
						state: "running",
						mode: "keep",
						keep: true,
						background,
						visible: !background,
						parentId,
						callerTid,
						cwd,
						displayCwd: formatDisplayPath(cwd),
						sessionId: result.address,
						terminalId: result.address,
						labels,
						launch: { command: result.command, args: result.args },
						command: result.command,
						args: result.args,
						code: result.code,
						stdout: result.stdout,
						stderr: result.stderr,
					},
				};
			}

			const outputState = await runPrintSubagent({ cwd, name, prompt: params.prompt ?? "", labels, background: params.background ?? false, parentId, init: bootstrap, noProfile: params.noProfile, harness: params.harness, args: params.args, dissolve: params.dissolve });
			const output = outputState.stdout.trim();
			const stderr = outputState.stderr.trim();
			const ok = outputState.exitCode === 0 && outputState.signal === null;

			if (!ok) {
				throw new Error(
					[
						`Subagent ${name} failed.`,
						outputState.exitCode !== null ? `exitCode: ${outputState.exitCode}` : null,
						outputState.signal ? `signal: ${outputState.signal}` : null,
						stderr ? `stderr:\n${stderr}` : null,
					]
						.filter(Boolean)
						.join("\n\n"),
				);
			}

			return {
				content: [{ type: "text", text: output || "(no output)" }],
				details: {
					id: name,
					name,
					state: "finished",
					mode: "print",
					keep: false,
					terminalId: outputState.terminalId,
					visible: !params.background,
					background: params.background ?? false,
					parentId,
					callerTid,
					cwd,
					displayCwd: formatDisplayPath(cwd),
					labels,
					launch: { command: outputState.launch.command, args: outputState.launch.args },
					exitCode: outputState.exitCode,
					signal: outputState.signal,
					stderr: stderr || undefined,
					stdout: output || undefined,
				},
			};
			});
		},
	});

	pi.registerTool({
		name: "subagent_adopt",
		label: "Subagent Adopt",
		description: "Adopt an existing terminal into subagent accounting. Like launch, omitted parent means peer; explicit parent means owned child. Idempotent; does not launch, attach, or change the running process or core parent.",
		parameters: Type.Object({
			id: Type.String({ description: "Existing terminal address/name to adopt, including an unmarked terminal." }),
			parent: Type.Optional(Type.String({ description: "Owner Herdr terminal address/name. Omit for an independent peer, as in launch." })),
			name: Type.Optional(Type.String({ description: "Stable subagent name for accounting; otherwise preserve the existing name." })),
			labels: Type.Optional(Type.Record(Type.String(), Type.String({ description: "Bookkeeping metadata; marker and relationship labels are reserved." }))),
		}),
		async execute(_toolCallId, params) {
			const result = await coreAdoptSubagent(params.id, params);
			return { content: [{ type: "text", text: `Adopted subagent ${result.id}.` }], details: result };
		},
	});

	pi.registerTool({
		name: "subagent_env",
		label: "Subagent Env",
		description: "Show the subagent environment knobs and whether they are set, without revealing values.",
		promptSnippet: "Show which subagent environment vars are set and their defaults.",
		parameters: Type.Object({}),
		async execute(_toolCallId, _params, _signal, _onUpdate) {
			const rows = subagentEnvRows();
			return {
				content: [{ type: "text", text: rows.map((row) => `${row.set === "yes" ? "✅" : "❌"} ${row.name} — ${row.description} (default: ${row.defaultValue})`).join("\n") }],
				details: rows,
			};
		},
	});

	pi.registerTool({
		name: "subagent_agent",
		label: "Subagent Agent",
		description: "Return a single subagent with added session details.",
		promptSnippet: "Inspect one subagent by id, or use self=true to inspect the current session.",
		parameters: Type.Object({
			id: Type.Optional(Type.String({ description: "Subagent id, session id, or terminal id." })),
			self: Type.Optional(Type.Boolean({ description: "When true, inspect the current session instead of a supplied id." })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const currentTerminalId = await resolveCurrentTerminalAddress();
			const result = await coreAgentSubagent({
				id: params.id,
				self: params.self,
				cwd: ctx.cwd,
				currentSessionFile: ctx.sessionManager.getSessionFile(),
				currentTerminalId,
			});
			return {
				content: [{ type: "text", text: `${result.id} ${result.name} ${result.state} ${result.mode} ${result.displayCwd ?? result.cwd ?? ""}`.trim() }],
				details: result,
			};
		},
	});

	pi.registerTool({
		name: "subagent_list",
			label: "Subagent List",
			description: "List subagents, or narrow to the current session's children.",
			promptSnippet: "List subagents, optionally narrowing to children of the current session.",
			parameters: Type.Object({
				parentId: Type.Optional(Type.String({ description: "Optional parent id to list children for. Omit to list everything." })),
				self: Type.Optional(Type.Boolean({ description: "When true, list children of the current session." })),
				since: Type.Optional(Type.String({ description: "Optional cursor for incremental listing." })),
				includeFinished: Type.Optional(Type.Boolean({ description: "When false, only active children are returned." })),
				inactive: Type.Optional(Type.Boolean({ description: "When true, only return stopped terminals (finished or failed). ANDed with all other filters." })),
				status: Type.Optional(Type.Array(Type.Union([Type.Literal("running"), Type.Literal("idle"), Type.Literal("waiting"), Type.Literal("finished"), Type.Literal("failed")]), { description: "Return any of these display statuses; this group is ANDed with all other filters." })),
				descendants: Type.Optional(Type.Boolean({ description: "When true, include nested children recursively." })),
				hidden: Type.Optional(Type.Boolean({ description: "When true, only return terminals without a pane in the current Herdr App roster. All supplied filters are ANDed." })),
			}),
			async execute(_toolCallId, params, _signal, _onUpdate) {
				const selfId = params.self || params.parentId?.trim() === "self" ? await resolveCurrentTerminalAddress() : undefined;
				const parentId = params.parentId?.trim() === "self" ? selfId : params.parentId?.trim();
				const parentIds = [parentId, params.self ? selfId : undefined].filter((id): id is string => Boolean(id));
				const result = await coreListSubagents({
					parentIds,
					since: params.since,
					includeFinished: params.includeFinished,
					inactive: params.inactive,
					status: params.status,
					descendants: params.descendants,
					hidden: params.hidden,
				});

			return {
				content: [{ type: "text", text: result.records.length > 0 ? result.records.map((record) => `${record.id} ${record.name} ${record.state}${record.keep ? " keep" : ""}${record.displayCwd ? ` ${record.displayCwd}` : ""}`).join("\n") : "(no subagents)" }],
				details: result,
			};
		},
	});

	pi.registerTool({
		name: "subagent_session",
		label: "Subagent Session",
		description: "Return the latest matching subagent session record plus transcript data; require a window filter.",
		promptSnippet: "Read the latest matching subagent session by id, session id, or terminal id with --head, --tail, or --since.",
		parameters: Type.Object({
			id: Type.String({ description: "Subagent id, session id, or terminal id." }),
			head: Type.Optional(Type.Number({ description: "Number of leading entries/messages to return." })),
			tail: Type.Optional(Type.Number({ description: "Number of trailing entries/messages to return." })),
			since: Type.Optional(Type.String({ description: "Return entries after this cursor." })),
			format: Type.Optional(Type.Union([
				Type.Literal("entries"),
				Type.Literal("messages"),
				Type.Literal("tree"),
			], { description: "Transcript format to return." })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const currentTerminalId = await resolveCurrentTerminalAddress();
			const result = await coreSessionSubagent({
				id: params.id,
				head: params.head,
				tail: params.tail,
				since: params.since,
				format: params.format,
				cwd: ctx.cwd,
				currentSessionFile: ctx.sessionManager.getSessionFile(),
				currentTerminalId,
			});

			return {
				content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
				details: result,
			};
		},
	});

	pi.registerTool({
		name: "subagent_rm",
		label: "Subagent RM",
		description: "Remove a subagent artifact.",
		promptSnippet: "Remove a subagent artifact by id, session id, or terminal id.",
		parameters: Type.Object({
			id: Type.String({ description: "Subagent id, session id, or terminal id." }),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const currentId = await resolveCurrentTerminalAddress();
			const target = await resolveSubagentTerminal(params.id);
			forbidSelfAction(currentId, target.address, "remove");
			const result = await coreRmSubagent(target.address);
			const stateBits = [
				result.state ? `state=${result.state}` : null,
				result.status ? `status=${result.status}` : null,
				result.keep === undefined ? null : `keep=${String(result.keep)}`,
				result.rm === undefined ? null : `rm=${String(result.rm)}`,
			].filter((value): value is string => Boolean(value));
			const detailText = `Removed subagent ${result.id}${stateBits.length > 0 ? ` (${stateBits.join(", ")})` : ""}.`;
			ctx.ui.notify(`Removed ${result.id}`, "info");
			return {
				content: [{ type: "text", text: detailText }],
				details: result,
			};
		},
	});

	pi.registerTool({
		name: "subagent_interrupt",
		label: "Subagent Interrupt",
		description: "Send an interrupt to a subagent.",
		promptSnippet: "Interrupt a subagent by id, session id, or terminal id.",
		parameters: Type.Object({
			id: Type.String({ description: "Subagent id, session id, or terminal id." }),
			reason: Type.Optional(Type.String({ description: "Optional human-readable reason." })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate) {
			const currentId = await resolveCurrentTerminalAddress();
			const target = await resolveSubagentTerminal(params.id);
			forbidSelfAction(currentId, target.address, "interrupt");
			const result = await coreInterruptSubagent(target.address, { reason: params.reason });
			return {
				content: [{ type: "text", text: result.interrupted ? `Interrupted subagent ${result.id}.` : `Interrupt requested for subagent ${result.id}.` }],
				details: { ...result, reason: params.reason },
			};
		},
	});

	pi.registerTool({
		name: "subagent_kill",
		label: "Subagent Kill",
		description: "Force termination of a subagent immediately.",
		promptSnippet: "Force-kill a subagent by id, session id, or terminal id.",
		parameters: Type.Object({
			id: Type.String({ description: "Subagent id, session id, or terminal id." }),
			reason: Type.Optional(Type.String({ description: "Optional human-readable reason." })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate) {
			const currentId = await resolveCurrentTerminalAddress();
			const target = await resolveSubagentTerminal(params.id);
			forbidSelfAction(currentId, target.address, "kill");
			const result = await coreKillSubagent(target.address, { reason: params.reason });
			return {
				content: [{ type: "text", text: result.killed ? `Killed subagent ${result.id}.` : `Kill requested for subagent ${result.id}.` }],
				details: { ...result, reason: params.reason },
			};
		},
	});
}
