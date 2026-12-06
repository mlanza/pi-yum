// @ts-nocheck

const CONFIG_TYPE = "tldr-config";
const DEFAULT_LIMIT = 100;

const normalizeNewlines = (text) => text.replace(/\r\n?/g, "\n");

const wordCount = (text) => {
	const trimmed = text.trim();
	if (!trimmed) return 0;
	return trimmed.split(/\s+/).length;
};

const parseLimit = (value) => {
	if (typeof value !== "string") return null;
	const trimmed = value.trim().toLowerCase();
	if (!trimmed) return null;
	if (trimmed === "off" || trimmed === "disable" || trimmed === "disabled") return 0;
	const n = Number(trimmed);
	return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
};

const isHeadingLine = (line) => /^\s{0,3}#{1,6}\s+/.test(line);
const isTableLine = (line) => /^\s*\|/.test(line) || /^\s*:?[-]{3,}:?/.test(line);
const isListLine = (line) => /^\s{0,3}(?:[-*+]|\d+[.)])\s+/.test(line);
const isQuoteLine = (line) => /^\s{0,3}>/.test(line);

const firstSentence = (text) => {
	const trimmed = text.replace(/\s+/g, " ").trim();
	if (!trimmed) return "";

	for (let i = 0; i < trimmed.length; i++) {
		const ch = trimmed[i];
		if (ch !== "." && ch !== "!" && ch !== "?") continue;

		let j = i + 1;
		while (j < trimmed.length && /["')\]]/.test(trimmed[j])) j++;
		if (j === trimmed.length || /\s/.test(trimmed[j])) {
			return trimmed.slice(0, j).trim();
		}
	}

	return trimmed.length > 180 ? `${trimmed.slice(0, 177).trimEnd()}…` : trimmed;
};

const crunchLine = (line) => {
	const quote = line.match(/^(\s{0,3}>\s?)(.*)$/);
	if (quote) return `${quote[1]}${firstSentence(quote[2] ?? "")}`.trimEnd();

	const list = line.match(/^(\s{0,3}(?:[-*+]|\d+[.)])\s+)(.*)$/);
	if (list) return `${list[1]}${firstSentence(list[2] ?? "")}`.trimEnd();

	if (isHeadingLine(line) || isTableLine(line)) return line;
	return firstSentence(line);
};

const crunchBlock = (block) => {
	const lines = block.split("\n");
	const nonBlank = lines.filter((line) => line.trim().length > 0);
	if (nonBlank.length === 0) return block;

	if (nonBlank.every(isHeadingLine) || nonBlank.every(isTableLine)) {
		return lines.join("\n");
	}

	if (nonBlank.every((line) => isListLine(line) || isQuoteLine(line) || line.trim().startsWith("- ") || line.trim().startsWith("* "))) {
		return lines.map(crunchLine).join("\n");
	}

	if (nonBlank.length === 1 && (isHeadingLine(nonBlank[0]) || isTableLine(nonBlank[0]))) {
		return nonBlank[0];
	}

	return firstSentence(lines.join(" "));
};

const crunchMarkdown = (markdown) => {
	const text = normalizeNewlines(markdown).trim();
	if (!text) return text;

	const lines = text.split("\n");
	const chunks = [];
	let block = [];
	let fenceMarker = null;

	const flushBlock = () => {
		if (block.length === 0) return;
		chunks.push(crunchBlock(block.join("\n")));
		block = [];
	};

	for (const line of lines) {
		if (fenceMarker) {
			block.push(line);
			if (new RegExp(`^\\s{0,3}${fenceMarker}`).test(line)) {
				chunks.push(block.join("\n"));
				block = [];
				fenceMarker = null;
			}
			continue;
		}

		const fence = line.match(/^\s{0,3}(`{3,}|~{3,})/);
		if (fence) {
			flushBlock();
			block.push(line);
			fenceMarker = fence[1] ?? null;
			continue;
		}

		if (line.trim().length === 0) {
			flushBlock();
			if (chunks[chunks.length - 1] !== "") chunks.push("");
			continue;
		}

		block.push(line);
	}

	flushBlock();

	while (chunks.length > 0 && chunks[0] === "") chunks.shift();
	while (chunks.length > 0 && chunks[chunks.length - 1] === "") chunks.pop();

	return chunks.join("\n\n");
};

const persistConfig = (pi, enabled, limit, expanded) => {
	pi.appendEntry(CONFIG_TYPE, {
		enabled,
		limit,
		expanded,
		updatedAt: Date.now(),
	});
};

export default function tldrExtension(pi) {
	let limit = Number(process.env.TLDR_LIMIT ?? DEFAULT_LIMIT);
	if (!Number.isFinite(limit) || limit < 0) limit = DEFAULT_LIMIT;
	limit = Math.floor(limit);

	let enabled = String(process.env.TLDR_ENABLED ?? "true").toLowerCase() !== "false";
	let expanded = false;

	const syncStatus = (ctx) => {
		if (!ctx?.ui) return;
		ctx.ui.setStatus("tldr", enabled ? `TLDR ${expanded ? "full" : "crunched"}` : "TLDR off");
	};

	const applyConfig = (data) => {
		if (!data || typeof data !== "object") return;
		if (typeof data.limit === "number" && Number.isFinite(data.limit) && data.limit >= 0) {
			limit = Math.floor(data.limit);
		}
		if (typeof data.enabled === "boolean") {
			enabled = data.enabled;
		}
		if (typeof data.expanded === "boolean") {
			expanded = data.expanded;
		}
	};

	pi.on("session_start", async (_event, ctx) => {
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type !== "custom" || entry.customType !== CONFIG_TYPE) continue;
			applyConfig(entry.data);
		}
		syncStatus(ctx);
	});

	pi.registerMarkdownTransformer((markdown, { messageType, isStreaming }) => {
		if (!enabled || expanded || isStreaming || messageType !== "assistant") return markdown;

		const text = typeof markdown === "string" ? markdown.trim() : "";
		if (!text) return markdown;
		if (wordCount(text) <= limit) return markdown;
		return crunchMarkdown(markdown);
	}, {
		messageTypes: ["assistant"],
	});

	const toggleView = (ctx) => {
		expanded = !expanded;
		persistConfig(pi, enabled, limit, expanded);
		syncStatus(ctx);
		ctx.ui.notify(`TLDR view: ${expanded ? "full" : "crunched"}`, "info");
	};

	pi.registerShortcut("ctrl+o", {
		description: "Toggle crunched assistant replies",
		handler: async (ctx) => {
			toggleView(ctx);
		},
	});

	pi.registerCommand("tldr-limit", {
		description: "Set the crunched-view word limit (usage: /tldr-limit 150 | off)",
		handler: async (args, ctx) => {
			const next = parseLimit(args);
			if (next === null) {
				ctx.ui.notify(`Usage: /tldr-limit <number|off> (current: ${enabled ? limit : "off"})`, "warning");
				return;
			}

			enabled = next > 0;
			if (enabled) limit = next;
			persistConfig(pi, enabled, limit, expanded);
			syncStatus(ctx);
			ctx.ui.notify(`TLDR ${enabled ? `enabled at ${limit} words` : "disabled"}`, "info");
		},
	});

	pi.registerCommand("tldr-toggle", {
		description: "Toggle crunched/full view",
		handler: async (_args, ctx) => {
			toggleView(ctx);
		},
	});

	pi.registerCommand("tldr-status", {
		description: "Show the current TLDR settings",
		handler: async (_args, ctx) => {
			ctx.ui.notify(
				`TLDR is ${enabled ? `on (${limit} words, ${expanded ? "full" : "crunched"})` : "off"}`,
				"info",
			);
		},
	});
}
