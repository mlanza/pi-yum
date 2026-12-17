import { spawn } from "node:child_process";
import { presentTerminal, requireHerdrWindow, setTerminalVisibility, visibleTerminalIds, withStationLock } from "./station.ts";
import { readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import { displayCwd, normalizeCwd, sameCwd } from "./paths.ts";
import path from "node:path";

export type TerminalRecord = {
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

export const SUBAGENT_STATES = ["running", "idle", "waiting", "finished", "failed"] as const;
export type SubagentState = typeof SUBAGENT_STATES[number];
export type SubagentMode = "print" | "keep";
export type SessionFormat = "entries" | "messages" | "tree";

export function formatDisplayPath(value?: string): string | undefined {
	return displayCwd(value);
}

function runProcess(command: string, args: string[], options?: { cwd?: string; input?: string }) {
	return new Promise<{ stdout: string; stderr: string; exitCode: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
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

async function runHc(args: string[], options?: { cwd?: string }) {
	return await runProcess("hc", args, { cwd: options?.cwd });
}

async function waitForTerminalState(address: string, timeoutMs = 5000, intervalMs = 200) {
	let record = await resolveTerminalRecord(address);
	const deadline = Date.now() + timeoutMs;
	while (record.state === "live" && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, intervalMs));
		record = await resolveTerminalRecord(address);
	}
	return record;
}

async function settleKeptTerminal(address: string) {
	let record = await resolveTerminalRecord(address);
	if (record.state === "live") {
		const exitResult = await runHc(["send", record.address, "exit"]);
		if (exitResult.exitCode !== 0) {
			throw new Error(`hc send failed for ${record.address}: ${exitResult.stderr || exitResult.stdout}`.trim());
		}
		await runHc(["wait", record.address]).catch(() => undefined);
		record = await waitForTerminalState(address);
	}
	return record;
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

export function getCurrentCursor(record: TerminalRecord): number {
	return record.status_ms ?? record.finished_ms ?? record.created_ms ?? record.turn ?? 0;
}

export function getTerminalState(record: TerminalRecord): SubagentState {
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

export function getTerminalMode(record: TerminalRecord): SubagentMode {
	return record.keep ? "keep" : "print";
}

export function terminalDetails(record: TerminalRecord) {
	const name = record.labels?.["subagent.name"] ?? record.name ?? record.title ?? record.address;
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
		parentId: subagentParentId(record),
		sessionId: record.address,
		terminalId: record.address,
		exitCode: record.exit_code ?? undefined,
		reason: record.reason ?? undefined,
		cursor,
		cwd: record.cwd ? normalizeCwd(record.cwd) : undefined,
		displayCwd: formatDisplayPath(record.cwd),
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

function selectLatestTerminalRecord(records: TerminalRecord[]): TerminalRecord | undefined {
	return [...records].sort((left, right) => {
		const cursorDiff = getCurrentCursor(right) - getCurrentCursor(left);
		if (cursorDiff !== 0) return cursorDiff;
		return left.address.localeCompare(right.address);
	})[0];
}

export async function resolveTerminalRecord(id: string): Promise<TerminalRecord> {
	try {
		return await getTerminalRecord(id);
	} catch {
		const all = await listAllTerminals();
		const exactMatches = all.filter((record) => record.address === id || record.name === id || record.title === id);
		const exact = selectLatestTerminalRecord(exactMatches);
		if (exact) return exact;

		const prefixMatches = all.filter((record) =>
			record.address.startsWith(id) || (record.name?.startsWith(id) ?? false) || (record.title?.startsWith(id) ?? false),
		);
		if (prefixMatches.length === 1) return prefixMatches[0];
		if (prefixMatches.length > 1) {
			throw new Error(`Ambiguous terminal reference: ${id}`);
		}
		throw new Error(`Unknown terminal reference: ${id}`);
	}
}

export function isSubagentTerminal(record: TerminalRecord): boolean {
	return record.labels?.subagent === "true";
}

export async function resolveSubagentTerminal(id: string): Promise<TerminalRecord> {
	const record = await resolveTerminalRecord(id);
	if (!isSubagentTerminal(record)) {
		throw new Error(`Terminal ${record.address} is not a subagent (labels.subagent must be 'true'). Use subagent adopt ${record.address} to opt in explicitly.`);
	}
	return record;
}

export function subagentParentId(record: TerminalRecord): string | undefined {
	if (record.labels?.["subagent.relationship"] === "peer") return undefined;
	if (record.labels?.["subagent.relationship"] === "child") return record.labels["subagent.parentId"] || undefined;
	return record.parent ?? undefined;
}

export async function adoptSubagent(id: string, options: { parent?: string; name?: string; labels?: Record<string, string> } = {}) {
	if (options.parent !== undefined && !options.parent.trim()) throw new Error("parent must be a terminal reference; omit it for a peer.");
	if (options.parent?.trim() === "self") throw new Error("parent 'self' is no longer supported; omit parent for a peer or pass the caller's tid explicitly.");
	const record = await resolveTerminalRecord(id);
	const parentId = options.parent === undefined ? undefined : (await resolveTerminalRecord(options.parent.trim())).address;
	if (parentId === record.address) throw new Error("A subagent cannot be its own parent.");
	const labels: Record<string, string> = { ...options.labels };
	for (const key of ["parentId", "subagent.parentId", "herdr.space", "herdr.tab"]) delete labels[key];
	Object.assign(labels, { subagent: "true", "subagent.relationship": parentId ? "child" : "peer" });
	if (parentId) labels["subagent.parentId"] = parentId;
	if (options.name !== undefined) {
		if (!/^[a-z][a-z0-9_-]{0,31}$/.test(options.name.trim())) throw new Error("Agent name must match ^[a-z][a-z0-9_-]{0,31}$.");
		labels["subagent.name"] = options.name.trim();
	}
	const changed = Object.fromEntries(Object.entries(labels).filter(([key, value]) => record.labels?.[key] !== value));
	if (Object.keys(changed).length) await labelTerminal(record.address, changed);
	// Peer adoption clears stale accounting ownership, not the core terminal's parent/process.
	if (!parentId && record.labels?.["subagent.parentId"]) {
		const result = await runHc(["label", record.address, "subagent.parentId="]);
		if (result.exitCode !== 0) throw new Error(`hc label failed for ${record.address}: ${result.stderr || result.stdout}`.trim());
	}
	const updatedLabels = { ...record.labels, ...labels };
	if (!parentId) delete updatedLabels["subagent.parentId"];
	return { ...terminalDetails({ ...record, labels: updatedLabels }), adopted: true };
}

export async function resolveCurrentTerminalAddress(currentTerminalId?: string): Promise<string> {
	// Caller identity is not a terminal name/prefix or a list of candidate owners.
	// A supplied identity must validate; never fall back to another terminal.
	const identity = currentTerminalId ?? process.env.HC_TERMINAL_ID;
	const target = identity?.trim();
	const help = "Pass an explicit parent terminal address, or launch from within the caller terminal so HC_TERMINAL_ID or hc inference can resolve it.";
	if (identity !== undefined && !target) throw new Error(`Unable to resolve current terminal address: blank caller identity. ${help}`);
	const result = await runHc(["get", "--json", ...(target ? [target] : [])]).catch((error) => {
		throw new Error(`Unable to resolve current terminal address: ${String(error)}. ${help}`);
	});
	if (result.exitCode !== 0 || result.signal) {
		throw new Error(`Unable to resolve current terminal address: ${(result.stderr || result.stdout).trim() || `hc get exited ${result.exitCode}`}. ${help}`);
	}
	let record: TerminalRecord;
	try { record = JSON.parse(result.stdout); }
	catch { throw new Error(`Unable to resolve current terminal address: hc get returned invalid JSON. ${help}`); }
	if (!record || typeof record.address !== "string" || !record.address.trim() || record.state !== "live"
		|| (target && record.address !== target)) {
		throw new Error(`Unable to resolve current terminal address: hc get did not confirm the live caller${target ? ` ${target}` : ""}. ${help}`);
	}
	return record.address;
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

function selectTerminalRecords(records: TerminalRecord[], parentId: string, descendants = false): TerminalRecord[] {
	const directChildren = records.filter((record) => subagentParentId(record) === parentId);
	if (!descendants) return directChildren;

	const selected = new Map<string, TerminalRecord>();
	const queue = [...directChildren];
	while (queue.length > 0) {
		const record = queue.shift()!;
		if (selected.has(record.address)) continue;
		selected.set(record.address, record);
		for (const child of records) {
			if (subagentParentId(child) === record.address && !selected.has(child.address)) {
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

type JsonSessionEntry = {
	type: string;
	timestamp?: string;
	id?: string;
	parentId?: string | null;
	message?: {
		role?: string;
		content?: unknown;
		[key: string]: unknown;
	};
	[key: string]: unknown;
};

type ResolvedSessionLaunch = {
	name: string;
	cwd?: string;
	parentId?: string;
};

type SessionFileResolutionOptions = {
	cwd?: string;
	currentSessionFile?: string;
	sessionDir?: string;
	currentTerminalId?: string;
};

function getPiSessionsRoot(): string {
	return path.join(process.env.HOME ?? os.homedir(), ".pi", "agent", "sessions");
}

function encodeSessionCwd(cwd: string): string {
	const normalized = path.resolve(cwd).replace(/^\/+/, "");
	return `--${normalized.replace(/\//g, "-")}--`;
}

export async function resolveCurrentSessionFile(options: SessionFileResolutionOptions = {}): Promise<string | undefined> {
	const explicit = options.currentSessionFile?.trim() || process.env.PI_SESSION_FILE?.trim();
	if (explicit) return explicit;

	const cwd = path.resolve(options.cwd ?? process.cwd());
	const root = options.sessionDir?.trim() || getPiSessionsRoot();

	if (options.currentTerminalId) {
		try {
			const record = await resolveTerminalRecord(options.currentTerminalId);
			const parentSessionId = record.labels?.["subagent.parentId"];
			if (typeof parentSessionId === "string" && parentSessionId.trim()) {
				const exact = await findSessionFileBySessionId(parentSessionId.trim(), { cwd, sessionDir: root });
				if (exact) return exact;
			}
		} catch {
			// Ignore terminal lookup failures and fall back to filesystem heuristics.
		}
	}

	const preferredDir = path.join(root, encodeSessionCwd(cwd));
	const searchDirs = [preferredDir, root];
	const candidates = new Set<string>();

	for (const dir of searchDirs) {
		for (const filePath of await collectJsonlFiles(dir)) {
			candidates.add(path.resolve(filePath));
		}
		if (candidates.size > 0 && dir !== root) break;
	}

	if (candidates.size === 0) return undefined;

	const scored: Array<{ filePath: string; headerTime: number; mtime: number }> = [];
	for (const filePath of candidates) {
		let entries: JsonSessionEntry[];
		try {
			entries = await readJsonlEntries(filePath);
		} catch {
			continue;
		}
		const header = entries.find((entry) => entry.type === "session");
		if (!header) continue;
		if (typeof header.cwd === "string" && !sameCwd(header.cwd, cwd)) continue;
		let mtime = 0;
		try {
			mtime = (await stat(filePath)).mtimeMs;
		} catch {
			mtime = 0;
		}
		scored.push({ filePath, headerTime: getEntryTimestamp(header), mtime });
	}

	if (scored.length === 0) return undefined;
	scored.sort((a, b) => b.headerTime - a.headerTime || b.mtime - a.mtime || a.filePath.localeCompare(b.filePath));
	return scored[0].filePath;
}

function getEntryTimestamp(entry: JsonSessionEntry): number {
	if (!entry.timestamp) return 0;
	const parsed = Date.parse(entry.timestamp);
	return Number.isFinite(parsed) ? parsed : 0;
}

function messageContentToText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((block) => {
			if (typeof block === "string") return block;
			if (!block || typeof block !== "object") return "";
			const typed = block as { text?: unknown; content?: unknown };
			if (typeof typed.text === "string") return typed.text;
			if (typeof typed.content === "string") return typed.content;
			return "";
		})
		.join("");
}

async function readJsonlEntries(filePath: string): Promise<JsonSessionEntry[]> {
	const raw = await readFile(filePath, "utf8");
	return raw
		.split(/\r?\n/)
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line) as JsonSessionEntry);
}

async function findSessionFileBySessionId(sessionId: string, options: { cwd?: string; sessionDir?: string } = {}): Promise<string | undefined> {
	const cwd = options.cwd ? path.resolve(options.cwd) : undefined;
	const root = options.sessionDir?.trim() || getPiSessionsRoot();
	const searchDirs = cwd ? [path.join(root, encodeSessionCwd(cwd)), root] : [root];
	const candidates = new Set<string>();

	for (const dir of searchDirs) {
		for (const filePath of await collectJsonlFiles(dir)) {
			candidates.add(path.resolve(filePath));
		}
		if (candidates.size > 0 && dir !== root) break;
	}

	for (const filePath of candidates) {
		let entries: JsonSessionEntry[];
		try {
			entries = await readJsonlEntries(filePath);
		} catch {
			continue;
		}
		const header = entries.find((entry) => entry.type === "session");
		if (header?.id === sessionId) return filePath;
	}
	return undefined;
}

async function collectJsonlFiles(root: string): Promise<string[]> {
	const results: string[] = [];
	async function visit(dir: string): Promise<void> {
		let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
		try {
			entries = (await readdir(dir, { withFileTypes: true })) as Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				await visit(full);
			} else if (entry.isFile() && full.endsWith(".jsonl")) {
				results.push(full);
			}
		}
	}
	await visit(root);
	return results;
}

function applyEntryWindow<T>(items: T[], head?: number, tail?: number): { items: T[]; truncated: boolean } {
	const hasHead = typeof head === "number" && head >= 0;
	const hasTail = typeof tail === "number" && tail >= 0;

	if (!hasHead && !hasTail) {
		return { items, truncated: false };
	}

	if (hasHead && hasTail) {
		const tailCount = tail ?? 0;
		if (items.length <= (head ?? 0) + tailCount) {
			return { items, truncated: false };
		}
		return {
			items: [...items.slice(0, head), ...items.slice(-tailCount)],
			truncated: true,
	};
	}

	if (hasHead) {
		return {
			items: items.slice(0, head),
			truncated: items.length > head,
		};
	}

	const tailCount = tail ?? 0;
	return {
		items: items.slice(-tailCount),
		truncated: items.length > tailCount,
	};
}

function toTextPreview(entry: JsonSessionEntry): string {
	if (entry.type === "message" && entry.message) {
		const role = entry.message.role ?? "message";
		const content = messageContentToText(entry.message.content);
		return `${role}: ${content}`.trim();
	}
	if (entry.type === "custom_message") {
		return `custom_message: ${messageContentToText((entry as { content?: unknown }).content)}`.trim();
	}
	return JSON.stringify(entry);
}

async function findLaunchSessionInfo(entries: JsonSessionEntry[], currentSessionFile: string, targetId: string): Promise<{ launch: ResolvedSessionLaunch; parentSessionId: string }> {
	const currentHeader = entries.find((entry) => entry.type === "session");
	const parentSessionId = currentHeader?.id ?? path.basename(currentSessionFile).replace(/\.jsonl$/, "");
	for (let index = entries.length - 1; index >= 0; index -= 1) {
		const entry = entries[index] as JsonSessionEntry & { message?: { role?: string; toolName?: string; details?: { sessionId?: string; terminalId?: string; name?: string; cwd?: string; parentId?: string } } };
		if (entry.type !== "message" || entry.message?.role !== "toolResult") continue;
		if (entry.message.toolName !== "subagent") continue;
		const details = entry.message.details;
		if (!details) continue;
		if (details.sessionId !== targetId && details.terminalId !== targetId) continue;
		const launch = {
			name: typeof details.name === "string" ? details.name : targetId,
			cwd: typeof details.cwd === "string" ? details.cwd : undefined,
			parentId: typeof details.parentId === "string" ? details.parentId : undefined,
		};
		return { launch, parentSessionId };
	}
	throw new Error(`Unable to resolve launch metadata for subagent ${targetId} from ${currentSessionFile}.`);
}

async function findChildSessionFile(options: { launch: ResolvedSessionLaunch; parentSessionId: string; currentSessionFile: string }) {
	const root = getPiSessionsRoot();
	const files = await collectJsonlFiles(root);
	const matches: Array<{ filePath: string; headerTime: number }> = [];
	for (const filePath of files) {
		if (path.resolve(filePath) === path.resolve(options.currentSessionFile)) continue;
		let entries: JsonSessionEntry[];
		try {
			entries = await readJsonlEntries(filePath);
		} catch {
			continue;
		}
		const header = entries.find((entry) => entry.type === "session");
		if (!header) continue;
		const userMessages = entries.filter((entry) => entry.type === "message" && (entry.message?.role === "user"));
		const launchParentLine = `Parent session: ${options.parentSessionId}`;
		const launchNameLine = `Name: ${options.launch.name}`;
		const launchCwd = options.launch.cwd;
		const matched = userMessages.some((entry) => {
			const content = messageContentToText(entry.message?.content);
			if (!content.includes(launchNameLine)) return false;
			if (options.launch.parentId
				? !content.includes(`Parent terminal: ${options.launch.parentId}`)
					&& !content.includes(`Parent session: ${options.launch.parentId}`) && !content.includes(launchParentLine)
				: !content.includes("Relationship: peer (no owner)")) return false;
			if (launchCwd) {
				const recordedCwd = content.match(/^Working directory: (.+)$/m)?.[1]?.trim();
				if (!recordedCwd || !sameCwd(recordedCwd, launchCwd)) return false;
			}
			return true;
		});
		if (!matched) continue;
		matches.push({ filePath, headerTime: getEntryTimestamp(header) });
	}
	if (matches.length === 0) {
		throw new Error(`Could not locate the Pi session JSONL for ${options.launch.name} (parent ${options.parentSessionId}).`);
	}
	matches.sort((a, b) => b.headerTime - a.headerTime || a.filePath.localeCompare(b.filePath));
	return matches[0].filePath;
}

async function resolveSessionFileForTarget(targetId: string, options: SessionFileResolutionOptions = {}) {
	const currentFile = await resolveCurrentSessionFile(options);
	if (!currentFile) {
		throw new Error(`Cannot resolve Pi session JSON for ${targetId} without a live session file.`);
	}

	const entries = await readJsonlEntries(currentFile);
	const currentHeader = entries.find((entry) => entry.type === "session");
	const currentSessionId = currentHeader?.id ?? path.basename(currentFile).replace(/\.jsonl$/, "");
	if (targetId === "self" || targetId === currentSessionId || targetId === options.currentTerminalId) {
		return {
			sessionFile: currentFile,
			launch: {
				name: currentSessionId,
				cwd: typeof currentHeader?.cwd === "string" ? currentHeader.cwd : options.cwd,
				parentId: typeof currentHeader?.parentSession === "string" ? currentHeader.parentSession : undefined,
			},
			parentSessionId: currentSessionId,
		};
	}

	const directSessionFile = await findSessionFileBySessionId(targetId, { cwd: options.cwd, sessionDir: options.sessionDir });
	if (directSessionFile) {
		const directEntries = await readJsonlEntries(directSessionFile);
		const directHeader = directEntries.find((entry) => entry.type === "session");
		const directSessionId = directHeader?.id ?? targetId;
		return {
			sessionFile: directSessionFile,
			launch: {
				name: directSessionId,
				cwd: typeof directHeader?.cwd === "string" ? directHeader.cwd : options.cwd,
				parentId: typeof directHeader?.parentSession === "string" ? directHeader.parentSession : undefined,
			},
			parentSessionId: typeof directHeader?.parentSession === "string" ? directHeader.parentSession : directSessionId,
		};
	}

	try {
		const { launch, parentSessionId } = await findLaunchSessionInfo(entries, currentFile, targetId);
		const sessionFile = await findChildSessionFile({ launch, parentSessionId, currentSessionFile: currentFile });
		return { sessionFile, launch, parentSessionId };
	} catch (error) {
		const root = options.sessionDir?.trim() || getPiSessionsRoot();
		for (const filePath of await collectJsonlFiles(root)) {
			if (path.resolve(filePath) === path.resolve(currentFile)) continue;
			let candidateEntries: JsonSessionEntry[];
			try {
				candidateEntries = await readJsonlEntries(filePath);
			} catch {
				continue;
			}
			try {
				const { launch, parentSessionId } = await findLaunchSessionInfo(candidateEntries, filePath, targetId);
				const sessionFile = await findChildSessionFile({ launch, parentSessionId, currentSessionFile: filePath });
				return { sessionFile, launch, parentSessionId };
			} catch {
				continue;
			}
		}
		throw error;
	}
}

function projectSessionEntries(entries: JsonSessionEntry[], head?: number, tail?: number, since?: string) {
	const header = entries.find((entry) => entry.type === "session");
	const body = entries.filter((entry) => entry.type !== "session");
	const sinceCursor = parseSince(since);
	const filtered = sinceCursor === null ? body : body.filter((entry) => getEntryTimestamp(entry) > sinceCursor);
	const window = applyEntryWindow(filtered, head, tail);
	const selected = window.items;
	const cursor = String(selected.length > 0 ? getEntryTimestamp(selected[selected.length - 1]) : getEntryTimestamp(header ?? body[body.length - 1] ?? { type: "session" }));
	const text = JSON.stringify(selected, null, 2);
	return {
		header,
		entries: selected,
		messages: selected
			.filter((entry) => entry.type === "message")
			.map((entry) => entry.message)
			.filter(Boolean),
		tree: {
			id: header?.id ?? "unknown",
			name: header?.id ?? "unknown",
			state: "idle",
			mode: "keep",
			keep: true,
			parentId: header?.parentSession ?? undefined,
			terminalId: header?.id ?? undefined,
			sessionId: header?.id ?? undefined,
			children: [],
			transcript: selected,
		},
		cursor,
		complete: true,
		how: "jsonl",
		truncated: window.truncated,
		totalLines: body.length,
		visibleLines: selected.length,
		text,
	};
}

export async function sessionSubagent(options: {
	id: string;
	head?: number;
	tail?: number;
	since?: string;
	format?: SessionFormat;
	cwd?: string;
	currentSessionFile?: string;
	currentTerminalId?: string;
}) {
	if (options.head === undefined && options.tail === undefined && options.since === undefined) {
		throw new Error("subagent_session requires --head, --tail, or --since to avoid an unfiltered read.");
	}

	// Authorize the terminal before reading any transcript, including self and Pi-session aliases.
	let targetId = options.id === "self" ? await resolveCurrentTerminalAddress(options.currentTerminalId) : options.id;
	let target: TerminalRecord | undefined;
	try { target = await resolveTerminalRecord(targetId); } catch { /* A Pi session id may not be an hc reference. */ }
	if (target) {
		targetId = (await resolveSubagentTerminal(target.address)).address;
	} else {
		const candidates = (await listAllTerminals()).filter(isSubagentTerminal);
		let matched: string | undefined;
		for (const candidate of candidates) {
			try {
				const linked = await resolveSessionFileForTarget(candidate.address, options);
				const header = (await readJsonlEntries(linked.sessionFile)).find(entry => entry.type === "session");
				if (header?.id === options.id) { matched = candidate.address; break; }
			} catch { /* Unlinked marked terminals cannot authorize this alias. */ }
		}
		if (!matched) throw new Error(`No marked subagent terminal is linked to session ${options.id}. Adopt its terminal explicitly first.`);
		targetId = (await resolveSubagentTerminal(matched)).address;
	}
	const { sessionFile, launch, parentSessionId } = await resolveSessionFileForTarget(targetId, {
		cwd: options.cwd,
		currentSessionFile: options.currentSessionFile,
		currentTerminalId: options.currentTerminalId,
	});
	const entries = await readJsonlEntries(sessionFile);
	const payload = projectSessionEntries(entries, options.head, options.tail, options.since);
	const header = payload.header as JsonSessionEntry | undefined;
	const piSessionId = header?.id ?? undefined;
	const displayCwd = formatDisplayPath(header?.cwd as string | undefined);
	const text =
		options.format === "messages"
			? JSON.stringify(payload.messages, null, 2)
			: options.format === "tree"
				? JSON.stringify(payload.tree, null, 2)
				: payload.text;

	return {
		id: options.id,
		name: launch.name,
		state: "idle",
		keep: true,
		mode: "keep",
		parentId: launch.parentId,
		sessionId: piSessionId,
		terminalId: options.id,
		piSessionId,
		piSessionFile: sessionFile,
		cursor: payload.cursor,
		complete: payload.complete,
		how: payload.how,
		truncated: payload.truncated,
		totalLines: payload.totalLines,
		visibleLines: payload.visibleLines,
		format: options.format ?? "entries",
		entries: payload.entries,
		messages: payload.messages,
		tree: payload.tree,
		cwd: typeof header?.cwd === "string" ? normalizeCwd(header.cwd) : undefined,
		displayCwd,
		labels: undefined,
		exitCode: undefined,
		reason: undefined,
		text,
	};
}

export async function agentSubagent(options: {
	id?: string;
	self?: boolean;
	cwd?: string;
	currentSessionFile?: string;
	currentTerminalId?: string;
}) {
	const targetId = options.self
		? options.currentTerminalId ?? (await resolveCurrentTerminalAddress())
		: options.id;
	if (!targetId) {
		throw new Error("subagent_agent requires an id or --self.");
	}

	const record = await resolveSubagentTerminal(targetId);
	const details = terminalDetails(record);
	// Placement labels may outlive the pane; only the App roster establishes visibility.
	const visible = await visibleTerminalIds().then(ids => ids.has(record.address)).catch(() => undefined);
	let piSessionId: string | undefined;
	let piSessionFile: string | undefined;

	try {
		const resolved = await resolveSessionFileForTarget(record.address, {
			cwd: options.cwd,
			currentSessionFile: options.currentSessionFile,
			currentTerminalId: options.currentTerminalId,
		});
		const entries = await readJsonlEntries(resolved.sessionFile);
		const header = entries.find((entry) => entry.type === "session");
		piSessionId = header?.id ?? undefined;
		piSessionFile = resolved.sessionFile;
	} catch {
		// Session linkage is optional for the listing view.
	}

	const selfId = options.self || options.currentTerminalId === record.address ? record.address : undefined;
	return {
		selfId,
		...details,
		visible,
		piSessionId,
		piSessionFile,
	};
}

export async function listSubagents(options: {
	parentId?: string;
	parentIds?: string[];
	since?: string;
	includeFinished?: boolean;
	descendants?: boolean;
	hidden?: boolean;
	visible?: boolean[];
	inactive?: boolean;
	status?: SubagentState[];
}) {
	const includeFinished = options.includeFinished ?? true;
	const descendants = options.descendants ?? false;
	const since = parseSince(options.since);
	if (options.since !== undefined && since === null) throw new Error("since must be a numeric cursor.");
	const visibility = new Set([...(options.visible ?? []), ...(options.hidden ? [false] : [])]);
	const statuses = new Set(options.status ?? []);
	for (const status of statuses) if (!SUBAGENT_STATES.includes(status)) throw new Error(`Invalid status: ${status}. Use ${SUBAGENT_STATES.join(", ")}.`);
	const summaries = await listAllTerminals();
	const all = await Promise.all(summaries.map(record => resolveTerminalRecord(record.address)));
	let visible: Set<string> | undefined;
	let visibilityError: string | undefined;
	try { visible = await visibleTerminalIds(); }
	catch (error) {
		if (visibility.size) throw error;
		visibilityError = error instanceof Error ? error.message : String(error);
	}
	const parents = [...new Set([...(options.parentIds ?? []), ...(options.parentId ? [options.parentId] : [])])];
	const scopes = parents.map(parent => new Set(selectTerminalRecords(all, parent, descendants).map(record => record.address)));
	const filters: Array<(record: TerminalRecord) => boolean> = [
		...scopes.map(scope => (record: TerminalRecord) => scope.has(record.address)),
		record => isSubagentTerminal(record),
		record => includeFinished || record.state === "live",
		record => !options.inactive || record.state === "finished",
		record => statuses.size === 0 || statuses.has(getTerminalState(record)),
		record => since === null || getCurrentCursor(record) > since,
		record => visibility.size === 0 || visibility.has(visible!.has(record.address)),
	];
	// Every enabled predicate narrows the same set; selected statuses and visibility values match with OR.
	const filtered = filters.reduce((records, predicate) => records.filter(predicate), all);
	const records = filtered.map(record => ({ ...terminalDetails(record), visible: visible?.has(record.address) }));
	return {
		records,
		cursor: records.length > 0 ? String(Math.max(...filtered.map(getCurrentCursor))) : String(Date.now()),
		parentId: options.parentId,
		parentIds: parents,
		includeFinished,
		descendants,
		hidden: options.hidden ?? false,
		visible: [...visibility],
		inactive: options.inactive ?? false,
		status: [...statuses],
		visibilityError,
		since: options.since,
	};
}

export async function showSubagent(id: string) {
 const record = await resolveSubagentTerminal(id);
 await setTerminalVisibility(record.address, true);
 return { ...terminalDetails(await resolveTerminalRecord(record.address)), visible: true };
}

export async function hideSubagent(id: string) {
 const record = await resolveSubagentTerminal(id);
 await setTerminalVisibility(record.address, false);
 return { ...terminalDetails(await resolveTerminalRecord(record.address)), visible: false };
}

export async function rmSubagent(id: string) {
	const record = await resolveSubagentTerminal(id);
	const result = await runHc(["rm", record.address]);
	if (result.exitCode !== 0) {
		throw new Error(`hc rm failed for ${record.address}: ${result.stderr || result.stdout}`.trim());
	}
	return {
		removed: true,
		id: record.address,
		state: record.state ?? "unknown",
		status: record.status?.state ?? undefined,
		keep: record.keep ?? undefined,
		rm: record.rm ?? undefined,
		stdout: result.stdout || undefined,
		stderr: result.stderr || undefined,
	};
}

export async function interruptSubagent(id: string, options: { reason?: string } = {}) {
	const record = await resolveSubagentTerminal(id);
	const result = await runHc(["interrupt", record.address]);
	if (result.exitCode !== 0) {
		throw new Error(`hc interrupt failed for ${record.address}: ${result.stderr || result.stdout}`.trim());
	}
	return {
		id: record.address,
		state: (await resolveTerminalRecord(record.address)).state ?? "unknown",
		interrupted: true,
		reason: options.reason,
	};
}

export async function killSubagent(id: string, options: { reason?: string } = {}) {
	const record = await resolveSubagentTerminal(id);
	const result = await runHc(["kill", record.address]);
	if (result.exitCode !== 0) {
		throw new Error(`hc kill failed for ${record.address}: ${result.stderr || result.stdout}`.trim());
	}
	return {
		id: record.address,
		state: (await resolveTerminalRecord(record.address)).state ?? "unknown",
		killed: true,
		reason: options.reason,
	};
}

export async function launchKeepSubagent(input: {
	name: string;
	prompt: string;
	cwd?: string;
	background?: boolean;
	parentId?: string;
	labels?: Record<string, string>;
}) {
	const cwd = normalizeCwd(input.cwd?.trim() || process.cwd());
	return await withStationLock(cwd, async () => {
	if (!input.background) await requireHerdrWindow();
	const command = process.env.HERDR_HC_BINARY?.trim() || "hc";
	const args = [
		"run",
		"--json",
		"--bg",
		"--outlive-parent",
		"--keep",
		...(input.parentId ? ["--parent", input.parentId] : ["--no-parent"]),
		...(input.background ? ["--no-notify"] : []),
		"--name",
		input.name,
		"--cwd",
		cwd,
		"pi",
	];

	return await new Promise<{ address: string; command: string; args: string[]; code: number; stdout: string; stderr: string }>((resolve, reject) => {
		const child = spawn(command, args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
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
					...Object.fromEntries(Object.entries(input.labels ?? {}).filter(([key]) => key !== "parentId" && key !== "subagent.parentId")),
					subagent: "true",
					"subagent.relationship": input.parentId ? "child" : "peer",
				});
				if (!input.background) await presentTerminal(parsed.address, cwd);
				resolve({
					address: parsed.address,
					command,
					args: [...args],
					code: 0,
					stdout,
					stderr,
				});
			} catch (error) {
				reject(error);
			}
		});
	});
	});
}
