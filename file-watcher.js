import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const WATCHES = new Map();
const CHECKOUTS = new Set();

const ALL_OPS = ['add', 'mod', 'del'];
const TOOL_NAME = 'watch_files';
const HELPER_TOOL_NAMES = ['unwatch_files', 'checkout', 'checkin', 'watch_status'];
const MESSAGE_TYPE = 'watch-files';
const DEFAULT_REACTION_DELAY = 0;
const DEFAULT_SETTLE_DELAY = 0;

function toPosix(p) {
	return String(p).split(path.sep).join('/');
}

function resolveInputPath(inputPath) {
	return path.resolve(process.cwd(), inputPath);
}

function splitPatterns(value) {
	if (value == null) return [];
	if (Array.isArray(value)) {
		return value.flatMap((item) => splitPatterns(item));
	}
	if (typeof value !== 'string') return [];
	return value
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

function escapeRegexChar(ch) {
	return /[\\^$+?.()|[\]{}]/.test(ch) ? `\\${ch}` : ch;
}

function globToRegexSource(glob) {
	let out = '';
	for (let i = 0; i < glob.length; i += 1) {
		const ch = glob[i];
		if (ch === '*') {
			if (glob[i + 1] === '*') {
				out += '.*';
				i += 1;
			} else {
				out += '[^/]*';
			}
		} else if (ch === '?') {
			out += '[^/]';
		} else {
			out += escapeRegexChar(ch);
		}
	}
	return out;
}

function compileIgnoreRules(patterns) {
	const rules = [];
	for (const raw of patterns) {
		if (typeof raw !== 'string') continue;
		let pattern = raw.trim();
		if (!pattern || pattern.startsWith('#')) continue;

		let negated = false;
		if (pattern.startsWith('!')) {
			negated = true;
			pattern = pattern.slice(1).trim();
			if (!pattern) continue;
		}

		let anchored = false;
		if (pattern.startsWith('/')) {
			anchored = true;
			pattern = pattern.slice(1);
		}

		let directoryOnly = false;
		if (pattern.endsWith('/')) {
			directoryOnly = true;
			pattern = pattern.slice(0, -1);
		}

		pattern = toPosix(pattern);
		const source = globToRegexSource(pattern);
		const prefix = anchored ? '^' : '(^|.*/)';
		const suffix = directoryOnly || !pattern.includes('/') ? '(?:/.*)?$' : '$';
		const regex = new RegExp(`${prefix}${source}${suffix}`);
		rules.push({ negated, regex });
	}
	return rules;
}

function matchesIgnoreRules(relPath, rules) {
	const rel = toPosix(relPath);
	let ignored = false;
	for (const rule of rules) {
		if (rule.regex.test(rel)) {
			ignored = !rule.negated;
		}
	}
	return ignored;
}

function normalizeCheckoutPath(inputPath) {
	return path.resolve(process.cwd(), inputPath);
}

function checkoutMatches(absPath) {
	for (const checkoutPath of CHECKOUTS) {
		if (absPath === checkoutPath) return true;
		if (absPath.startsWith(`${checkoutPath}${path.sep}`)) return true;
	}
	return false;
}

function splitRelativePath(absPath, rootAbs) {
	const rel = path.relative(rootAbs, absPath);
	if (!rel) return '.';
	return toPosix(rel);
}

function parseCount(value) {
	if (value == null) return null;
	if (typeof value === 'number' && Number.isFinite(value)) {
		const n = Math.floor(value);
		return n >= 0 ? n : NaN;
	}
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (!trimmed) return null;
		if (/^\d+$/.test(trimmed)) return parseInt(trimmed, 10);
	}
	return NaN;
}

function parseExpireAt(expire) {
	if (expire == null) return null;

	if (typeof expire === 'number' && Number.isFinite(expire)) {
		return Date.now() + Math.max(0, Math.floor(expire)) * 1000;
	}

	if (typeof expire === 'string') {
		const trimmed = expire.trim();
		if (!trimmed) return null;

		if (/^-?\d+$/.test(trimmed)) {
			return Date.now() + Math.max(0, parseInt(trimmed, 10)) * 1000;
		}

		const parsed = Date.parse(trimmed);
		if (Number.isFinite(parsed)) return parsed;
	}

	return NaN;
}

function generateWatchId() {
	let id = '';
	do {
		id = crypto.randomBytes(4).toString('hex').slice(0, 5);
	} while (WATCHES.has(id));
	return id;
}

function formatIsoTime(ms) {
	return new Date(ms).toISOString();
}

function listCheckoutEntries() {
	return [...CHECKOUTS].map((absPath) => {
		const rel = path.relative(process.cwd(), absPath);
		return rel ? toPosix(rel) : '.';
	}).sort();
}

function syncWatcherToolLoadout() {
	if (!pi?.setActiveTools || !pi?.getActiveTools) return;
	const active = pi.getActiveTools();
	const base = active.filter((name) => !HELPER_TOOL_NAMES.includes(name));
	const shouldActivateHelpers = WATCHES.size > 0;
	const next = shouldActivateHelpers ? [...base, ...HELPER_TOOL_NAMES.filter((name) => !base.includes(name))] : base;
	const changed = next.length !== active.length || next.some((name, index) => name !== active[index]);
	if (changed) pi.setActiveTools(next);
}

function cleanupWatch(state, reason = 'stopped') {
	if (!state || state.closed) return false;
	state.closed = true;
	clearAllTimers(state);
	for (const watcher of state.watchers.values()) {
		try {
			watcher.close();
		} catch {
			// Ignore close errors.
		}
	}
	state.watchers.clear();
	state.knownFiles.clear();
	WATCHES.delete(state.id);
	state.lastClosedReason = reason;
	syncWatcherToolLoadout();
	return true;
}

function cleanupExpiredWatches() {
	const now = Date.now();
	const expired = [];
	for (const state of WATCHES.values()) {
		if (state.expireAt != null && now >= state.expireAt) {
			expired.push(state);
		}
	}
	for (const state of expired) {
		cleanupWatch(state, 'expired');
	}
	return expired.map((state) => state.id);
}

function clearReactionTimer(state) {
	if (state.reactionTimer != null) {
		clearTimeout(state.reactionTimer);
		state.reactionTimer = null;
	}
}

function clearSettleTimers(state) {
	if (state.settleQuietTimer != null) {
		clearTimeout(state.settleQuietTimer);
		state.settleQuietTimer = null;
	}
	if (state.settleDeadlineTimer != null) {
		clearTimeout(state.settleDeadlineTimer);
		state.settleDeadlineTimer = null;
	}
}

function clearAllTimers(state) {
	clearReactionTimer(state);
	clearSettleTimers(state);
}

function beginSettling(state) {
	if (state.closed) return;
	clearReactionTimer(state);
	state.settling = true;
	clearSettleTimers(state);
	if (state.settleDelayMs <= 0) {
		flushQueue(state);
		return;
	}
	state.settleQuietTimer = setTimeout(() => flushQueue(state), state.settleDelayMs);
	state.settleDeadlineTimer = setTimeout(() => flushQueue(state), state.settleDelayMs);
}

function armReaction(state) {
	if (state.closed || state.reactionTimer != null || state.settling) return;
	if (state.reactionDelayMs <= 0) {
		beginSettling(state);
		return;
	}
	state.reactionTimer = setTimeout(() => beginSettling(state), state.reactionDelayMs);
}

function scheduleQuietWait(state) {
	if (state.closed || !state.settling) return;
	if (state.settleDelayMs <= 0) {
		flushQueue(state);
		return;
	}
	if (state.settleQuietTimer != null) clearTimeout(state.settleQuietTimer);
	state.settleQuietTimer = setTimeout(() => flushQueue(state), state.settleDelayMs);
}

function ensureDirExists(dirAbs) {
	if (!fs.existsSync(dirAbs)) return false;
	try {
		return fs.statSync(dirAbs).isDirectory();
	} catch {
		return false;
	}
}

function scanDirectory(state, dirAbs) {
	let entries = [];
	try {
		entries = fs.readdirSync(dirAbs, { withFileTypes: true });
	} catch {
		return;
	}

	for (const entry of entries) {
		const childAbs = path.join(dirAbs, entry.name);
		if (entry.isDirectory()) {
			ensureWatcherForDir(state, childAbs);
		} else {
			state.knownFiles.add(childAbs);
		}
	}
}

function removeWatchersUnder(state, absPath) {
	const suffix = `${absPath}${path.sep}`;
	for (const [dirAbs, watcher] of state.watchers.entries()) {
		if (dirAbs === absPath || dirAbs.startsWith(suffix)) {
			try {
				watcher.close();
			} catch {
				// Ignore close errors.
			}
			state.watchers.delete(dirAbs);
		}
	}

	for (const fileAbs of [...state.knownFiles]) {
		if (fileAbs === absPath || fileAbs.startsWith(suffix)) {
			state.knownFiles.delete(fileAbs);
		}
	}
}

function ensureWatcherForDir(state, dirAbs) {
	if (state.closed || state.watchers.has(dirAbs)) return;
	if (!ensureDirExists(dirAbs)) return;

	let watcher;
	try {
		watcher = fs.watch(dirAbs, { persistent: true }, (eventType, filename) => {
			handleFsEvent(state, dirAbs, eventType, filename);
		});
	} catch {
		return;
	}

	watcher.on('error', () => {
		removeWatchersUnder(state, dirAbs);
	});

	state.watchers.set(dirAbs, watcher);
	scanDirectory(state, dirAbs);
}

function classifyFileEvent(state, absPath, eventType, existedBefore) {
	if (eventType === 'change') {
		return existedBefore ? 'mod' : 'add';
	}
	return existedBefore ? 'mod' : 'add';
}

function queueEvent(state, event) {
	state.queue.set(event.path, event);
	if (!state.settling) {
		armReaction(state);
		return;
	}
	scheduleQuietWait(state);
}

function formatFlushMessage(state, events) {
	const lines = [];
	lines.push(`watch_files wake-up (${state.id})`);
	lines.push(`dir: ${state.dirDisplay}`);
	if (state.reminder) lines.push(`reminder: ${state.reminder}`);
	if (state.limitRemaining != null) lines.push(`remaining_wakes: ${state.limitRemaining}`);
	lines.push('events:');
	for (const event of events) {
		lines.push(JSON.stringify({ type: event.type, path: event.path }));
	}
	return lines.join('\n');
}

function flushQueue(state) {
	if (state.closed) return;
	clearAllTimers(state);
	state.settling = false;
	cleanupExpiredWatches();
	if (state.closed) return;
	if (state.queue.size === 0) return;
	if (state.limitRemaining === 0) {
		cleanupWatch(state, 'limit-reached');
		return;
	}

	const events = [...state.queue.values()];
	state.queue.clear();

	if (state.limitRemaining != null) {
		state.limitRemaining -= 1;
	}

	const message = formatFlushMessage(state, events);
	pi.sendMessage(
		{
			customType: MESSAGE_TYPE,
			content: message,
			display: true,
			details: {
				watchId: state.id,
				dir: state.dirDisplay,
				dirAbs: state.dirAbs,
				reminder: state.reminder,
				limitRemaining: state.limitRemaining,
				events,
			},
		},
		{ triggerTurn: true },
	);

	if (state.limitRemaining === 0) {
		cleanupWatch(state, 'limit-reached');
	}
}

function handleFsEvent(state, watchedDirAbs, eventType, filename) {
	if (state.closed) return;
	cleanupExpiredWatches();
	if (state.closed) return;
	if (!filename) return;

	const absPath = path.resolve(watchedDirAbs, String(filename));
	let existedBefore = state.knownFiles.has(absPath);
	let stat = null;
	try {
		stat = fs.statSync(absPath);
	} catch {
		stat = null;
	}

	if (stat && stat.isDirectory()) {
		ensureWatcherForDir(state, absPath);
		return;
	}

	if (stat && (stat.isFile() || stat.isSymbolicLink())) {
		state.knownFiles.add(absPath);
	} else {
		state.knownFiles.delete(absPath);
		removeWatchersUnder(state, absPath);
	}

	const relPath = splitRelativePath(absPath, state.dirAbs);
	if (relPath.startsWith('..')) return;
	const ignored = matchesIgnoreRules(relPath, state.ignoreRules) || checkoutMatches(absPath);
	if (ignored) return;

	const kind = stat ? classifyFileEvent(state, absPath, eventType, existedBefore) : 'del';
	if (!state.ops.has(kind)) return;

	queueEvent(state, { type: kind, path: relPath });
}

function normalizeOps(ops) {
	if (!Array.isArray(ops) || ops.length === 0) return new Set(ALL_OPS);
	const normalized = new Set();
	for (const op of ops) {
		if (typeof op !== 'string') continue;
		const trimmed = op.trim();
		if (ALL_OPS.includes(trimmed)) normalized.add(trimmed);
	}
	return normalized.size > 0 ? normalized : new Set(ALL_OPS);
}

function normalizeIgnoreInput(ignore) {
	if (typeof ignore === 'string' || Array.isArray(ignore)) {
		return splitPatterns(ignore);
	}
	return [];
}

function activeWatchSummary(state) {
	return {
		id: state.id,
		dir: state.dirDisplay,
		dirAbs: state.dirAbs,
		ops: [...state.ops],
		reaction_delay: state.reactionDelayMs / 1000,
		settle_delay: state.settleDelayMs / 1000,
		reminder: state.reminder || null,
		limit: state.limitRemaining,
		expire: state.expireAt != null ? formatIsoTime(state.expireAt) : null,
		queued: state.queue.size,
		watching: state.watchers.size,
	};
}

function statusPayload() {
	const watches = [...WATCHES.values()]
		.sort((a, b) => a.id.localeCompare(b.id))
		.map((state) => activeWatchSummary(state));
	return {
		watches,
		checkouts: listCheckoutEntries(),
	};
}

function textResult(content, details = {}) {
	return { content: [{ type: 'text', text: content }], details };
}

function startWatch(params) {
	cleanupExpiredWatches();

	const dirInput = String(params.dir ?? '').trim();
	if (!dirInput) {
		return { error: 'dir is required' };
	}

	const dirAbs = resolveInputPath(dirInput);
	if (!ensureDirExists(dirAbs)) {
		return { error: `dir does not exist or is not a directory: ${dirInput}` };
	}

	const reactionDelayValue = Number(params.reaction_delay ?? DEFAULT_REACTION_DELAY);
	const reactionDelaySeconds = Number.isFinite(reactionDelayValue) && reactionDelayValue >= 0 ? reactionDelayValue : DEFAULT_REACTION_DELAY;
	const reactionDelayMs = Math.floor(reactionDelaySeconds * 1000);
	const settleDelayValue = Number(params.settle_delay ?? DEFAULT_SETTLE_DELAY);
	const settleDelaySeconds = Number.isFinite(settleDelayValue) && settleDelayValue >= 0 ? settleDelayValue : DEFAULT_SETTLE_DELAY;
	const settleDelayMs = Math.floor(settleDelaySeconds * 1000);

	const expireAt = parseExpireAt(params.expire);
	if (Number.isNaN(expireAt)) {
		return { error: 'expire must be null, an integer seconds-from-now value, or an ISO date string' };
	}

	const limit = parseCount(params.limit);
	if (Number.isNaN(limit)) {
		return { error: 'limit must be null or a non-negative integer' };
	}

	const id = generateWatchId();
	const state = {
		id,
		dirDisplay: dirInput,
		dirAbs,
		ignoreRules: compileIgnoreRules(normalizeIgnoreInput(params.ignore)),
		ops: normalizeOps(params.ops),
		reactionDelayMs,
		settleDelayMs,
		reminder: typeof params.reminder === 'string' && params.reminder.trim() ? params.reminder.trim() : '',
		limitRemaining: limit,
		expireAt,
		queue: new Map(),
		reactionTimer: null,
		settleQuietTimer: null,
		settleDeadlineTimer: null,
		settling: false,
		watchers: new Map(),
		knownFiles: new Set(),
		closed: false,
		lastClosedReason: null,
	};

	WATCHES.set(id, state);
	syncWatcherToolLoadout();
	ensureWatcherForDir(state, dirAbs);

	return {
		watchId: id,
		dir: dirInput,
		dirAbs,
		reaction_delay: reactionDelaySeconds,
		settle_delay: settleDelaySeconds,
		ops: [...state.ops],
		limit: state.limitRemaining,
		expire: state.expireAt != null ? formatIsoTime(state.expireAt) : null,
		ignore_count: state.ignoreRules.length,
	};
}

let pi;

export default function fileWatcherExtension(api) {
	pi = api;

	pi.on('session_shutdown', async () => {
		for (const state of [...WATCHES.values()]) {
			cleanupWatch(state, 'shutdown');
		}
		CHECKOUTS.clear();
	});

	pi.registerTool({
		name: TOOL_NAME,
		label: 'Watch Files',
		description: 'Watch a directory and wake up after file adds, modifications, or deletions that survive ignore rules and checkout suppression.',
		defaultActive: false,
		exposure: "deferred",
		promptSnippet: 'Use watch_files to watch a directory, then use checkout before you write so you do not ping yourself.',
		promptGuidelines: [
			'Dir may be relative, including . and ..',
			'checkout is just a dynamic ignore list for your own writes; use it if watch_files is active and you plan to write.',
			'If you are not watching, checkout is optional.',
			'Use unwatch_files with the returned 5-character watch id to stop a watch.',
		],
		parameters: {
			type: 'object',
			properties: {
				dir: { type: 'string', description: 'Directory to watch. May be relative, such as ., .., or src.' },
				ignore: {
					anyOf: [
						{ type: 'string', description: 'Gitignore-style patterns, one per line.' },
						{ type: 'array', items: { type: 'string' }, description: 'Gitignore-style patterns.' },
					],
					description: 'Ignore patterns supplied directly, not from a file.',
				},
				ops: {
					type: 'array',
					items: { type: 'string', enum: ALL_OPS },
					description: 'Which operations should wake the watch.',
				},
				reaction_delay: {
					type: 'number',
					minimum: 0,
					default: 0,
					description: 'Time in seconds before the watch starts reacting after the first matching file event. Zero means start immediately.',
				},
				settle_delay: {
					type: 'number',
					minimum: 0,
					default: 0,
					description: 'Maximum time in seconds to wait for quiet after reaction starts. Quiet earlier fires sooner; otherwise the watch fires when the timer expires.',
				},
				reminder: { type: 'string', description: 'Optional reminder shown with the wake-up message.' },
				limit: {
					anyOf: [
						{ type: 'null' },
						{ type: 'integer', minimum: 0, description: 'Number of times this watch may wake up.' },
						{ type: 'number', minimum: 0, description: 'Number of times this watch may wake up.' },
					],
					description: 'Null means unlimited wake-ups.',
				},
				expire: {
					anyOf: [
						{ type: 'null' },
						{ type: 'integer', minimum: 0, description: 'Seconds from now.' },
						{ type: 'number', minimum: 0, description: 'Seconds from now.' },
						{ type: 'string', description: 'ISO 8601 date string.' },
					],
					description: 'Null, seconds from now, or an absolute date. Expiry is checked lazily on reveals and triggers.',
				},
			},
			required: ['dir'],
			additionalProperties: false,
		},
		async execute(_toolCallId, params) {
			const result = startWatch(params);
			if (result.error) {
				return textResult(result.error, { ok: false });
			}
			return textResult(
				`watch started: ${result.watchId}\ndir: ${result.dir}\nreaction_delay: ${result.reaction_delay}s\nsettle_delay: ${result.settle_delay}s\nops: ${result.ops.join(', ')}\nlimit: ${result.limit ?? 'unlimited'}\nexpire: ${result.expire ?? 'never'}`,
				{ ok: true, ...result },
			);
		},
	});

	pi.registerTool({
		name: 'unwatch_files',
		label: 'Unwatch',
		description: 'Stop a watch by its 5-character watch id.',
		defaultActive: false,
		exposure: "direct",
		parameters: {
			type: 'object',
			properties: {
				id: { type: 'string', minLength: 5, maxLength: 5, description: 'The 5-character watch id returned by watch_files.' },
			},
			required: ['id'],
			additionalProperties: false,
		},
		async execute(_toolCallId, params) {
			cleanupExpiredWatches();
			const id = String(params.id ?? '').trim();
			const state = WATCHES.get(id);
			if (!state) {
				return textResult(`watch not found: ${id}`, { ok: false });
			}
			cleanupWatch(state, 'unwatch');
			return textResult(`watch stopped: ${id}`, { ok: true, id });
		},
	});

	pi.registerTool({
		name: 'checkout',
		label: 'Checkout',
		description: 'Temporarily suppress your own writes so watch_files does not ping you. This adds the path to the global checkout ignore list.',
		defaultActive: false,
		exposure: "direct",
		promptSnippet: 'Use checkout before writing to a file while watch_files is active so you do not wake yourself.',
		parameters: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'File or directory path to suppress. Relative paths are resolved from the current working directory.' },
			},
			required: ['path'],
			additionalProperties: false,
		},
		async execute(_toolCallId, params) {
			cleanupExpiredWatches();
			const inputPath = String(params.path ?? '').trim();
			if (!inputPath) return textResult('path is required', { ok: false });
			const absPath = normalizeCheckoutPath(inputPath);
			const existed = CHECKOUTS.has(absPath);
			CHECKOUTS.add(absPath);
			return textResult(
				existed ? `already checked out: ${inputPath}` : `checked out: ${inputPath}`,
				{ ok: true, path: inputPath, absPath, existed },
			);
		},
	});

	pi.registerTool({
		name: 'checkin',
		label: 'Checkin',
		description: 'Remove a path from the global checkout ignore list after you are done writing.',
		defaultActive: false,
		exposure: "direct",
		parameters: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'File or directory path to remove from checkout.' },
			},
			required: ['path'],
			additionalProperties: false,
		},
		async execute(_toolCallId, params) {
			cleanupExpiredWatches();
			const inputPath = String(params.path ?? '').trim();
			if (!inputPath) return textResult('path is required', { ok: false });
			const absPath = normalizeCheckoutPath(inputPath);
			const removed = CHECKOUTS.delete(absPath);
			return textResult(removed ? `checked in: ${inputPath}` : `not checked out: ${inputPath}`, { ok: removed, path: inputPath, absPath });
		},
	});

	pi.registerTool({
		name: 'watch_status',
		label: 'Watch Status',
		description: 'Show active watches, queued events, and the current global checkout ignore list. Expired watches are cleaned up first.',
		defaultActive: false,
		exposure: "direct",
		parameters: {
			type: 'object',
			properties: {},
			additionalProperties: false,
		},
		async execute() {
			const expired = cleanupExpiredWatches();
			const payload = statusPayload();
			return textResult(JSON.stringify({ expired, ...payload }, null, 2), { ok: true, expired, ...payload });
		},
	});
};
