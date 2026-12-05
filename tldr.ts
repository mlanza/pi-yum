import { randomUUID } from "node:crypto";

const CUSTOM_TYPE = "tldr";
const CONFIG_TYPE = "tldr-config";
const DEFAULT_LIMIT = 100;

const textBlocks = (content) => {
	if (typeof content === "string") return [content];
	if (!Array.isArray(content)) return [];
	return content
		.filter((part) => part && typeof part === "object" && part.type === "text" && typeof part.text === "string")
		.map((part) => part.text);
};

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


export default async function tldrExtension(pi) {
	const { Box, Text } = await import("@earendil-works/pi-tui");
	let limit = Number(process.env.TLDR_LIMIT ?? DEFAULT_LIMIT);
	if (!Number.isFinite(limit) || limit < 0) limit = DEFAULT_LIMIT;
	limit = Math.floor(limit);

	let enabled = String(process.env.TLDR_ENABLED ?? "true").toLowerCase() !== "false";
	let busy = false;

	pi.registerMessageRenderer(CUSTOM_TYPE, (message, options, theme) => {
		const body = typeof message.content === "string" ? message.content.trim() : "";
		const lines = body ? body.split(/\r?\n/) : [];
		const preview = lines[0] ?? "";
		const box = new Box(options.outputPad, 0, (line) => theme.bg("toolSuccessBg", line));
		const title = `${theme.fg("success", "[TLDR]")} ${theme.fg("text", preview)}`;
		if (!options.expanded && lines.length > 1) {
			const hint = options.keyHint("app.tools.expand", "expand");
			box.addChild(new Text(`${title} ${theme.fg("dim", `... (${lines.length - 1} more line${lines.length - 1 === 1 ? "" : "s"}, ${hint})`)}`, 0, 0));
		} else {
			box.addChild(new Text(body ? `${title}\n\n${theme.fg("text", body)}` : title, 0, 0));
		}
		return box;
	});

	pi.on("session_start", async (_event, ctx) => {
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type !== "custom" || entry.customType !== CONFIG_TYPE) continue;
			const data = entry.data;
			if (!data || typeof data !== "object") continue;
			if (typeof data.limit === "number" && Number.isFinite(data.limit) && data.limit >= 0) {
				limit = Math.floor(data.limit);
			}
			if (typeof data.enabled === "boolean") {
				enabled = data.enabled;
			}
		}
	});

	const filterTldr = (messages) => messages.filter((message) => message.customType !== CUSTOM_TYPE);

	pi.on("context", async (event) => {
		return {
			messages: filterTldr(event.messages),
		};
	});

	pi.on("context_with_system", async (event) => {
		return {
			messages: filterTldr(event.messages),
		};
	});

	pi.registerCommand("tldr-limit", {
		description: "Set the TLDR word limit (usage: /tldr-limit 150 | off)",
		handler: async (args, ctx) => {
			const next = parseLimit(args);
			if (next === null) {
				ctx.ui.notify(`Usage: /tldr-limit <number|off> (current: ${enabled ? limit : "off"})`, "warning");
				return;
			}

			enabled = next > 0;
			if (enabled) limit = next;
			pi.appendEntry(CONFIG_TYPE, { limit, enabled, updatedAt: Date.now() });
			ctx.ui.notify(`TLDR ${enabled ? `enabled at ${limit} words` : "disabled"}`, "info");
		},
	});

	pi.registerCommand("tldr-status", {
		description: "Show the current TLDR settings",
		handler: async (_args, ctx) => {
			ctx.ui.notify(`TLDR is ${enabled ? `on (${limit} words)` : "off"}`, "info");
		},
	});

	pi.on("message_end", async (event, ctx) => {
		if (!enabled || busy) return;
		if (event.message.role !== "assistant") return;

		const body = textBlocks(event.message.content).join("\n").trim();
		if (!body) return;

		const words = wordCount(body);
		if (words <= limit) return;

		const model = ctx.model;
		if (!model) return;

		busy = true;
		try {
			const targetWords = Math.max(40, Math.min(120, Math.ceil(limit / 2) || 40));
			const prompt = [
				`Summarize the assistant response for the user in at most ${targetWords} words.`,
				"Preserve the main answer, key facts, decisions, and next steps.",
				"Be concise. No preamble, no label, no quotes, no markdown heading.",
				"",
				"<assistant_response>",
				body,
				"</assistant_response>",
			].join("\n");

			const response = await ctx.modelRegistry.complete(
				model,
				{
					messages: [
						{
							role: "user",
							content: [{ type: "text", text: prompt }],
							timestamp: Date.now(),
						},
					],
				},
				{
					sessionId: randomUUID(),
					cacheRetention: "none",
					maxTokens: Math.max(64, Math.min(256, targetWords * 2)),
				},
			);

			const summary = response.content
				.filter((part) => part && typeof part === "object" && part.type === "text" && typeof part.text === "string")
				.map((part) => part.text)
				.join("\n")
				.trim();

			if (!summary) return;

			pi.sendMessage(
				{
					customType: CUSTOM_TYPE,
					content: summary,
					display: true,
					details: {
						words,
						limit,
						model: `${model.provider}/${model.id}`,
					},
				},
				{ triggerTurn: false },
			);
		} catch (_error) {
			// Quiet failure: the main response should still pass through.
		} finally {
			busy = false;
		}
	});
};
