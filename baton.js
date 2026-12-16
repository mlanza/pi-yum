/**
 * baton.js — pi extension: restart a session with context carried forward.
 *
 * Both /baton (slash command) and baton() (LLM tool) seed a fresh session
 * with the last assistant response, then optionally dispatch the agent
 * with an addendum.
 *
 * Usage:
 *   /baton [addendum]                 → store context quietly in a fresh session
 *   /baton --mode stage [addendum]    → explicit quiet staging
 *   /baton -m edit [addendum]         → editable handoff
 *   /baton -m submit [addendum]       → act immediately
 *   tools.baton({})                   → submit immediately (tool default)
 *   tools.baton({ mode: "stage", addendum: "Continue…" }) → quiet staging
 *
 * Based on PRD: leap-prd.md (s/baton/leap)
 * Document version: 1.0.0
 */

import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { installIdleBaton } from "./baton-idle.js";
import { loadBatonConfig } from "./baton-config.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MODES = ["stage", "edit", "submit"];
const MODE_USAGE = "Usage: /baton [pass] [--mode stage|edit|submit | -m stage|edit|submit] [addendum]";
const DEFAULT_PASS_REQUEST = "Please summarize what's happened, what's been learned, and what still remains so that a fresh agent has enough of the important context to continue the work.";

function parseCommand(args) {
  let addendum = (args ?? "").trim();
  let mode = "stage";
  const pass = /^pass(?:\s|$)/.test(addendum);
  if (pass) addendum = addendum.slice(4).trim();
  if (addendum.startsWith("-")) {
    const match = addendum.match(/^(?:--mode|-m)\s+(\S+)(?:\s+|$)/);
    if (!match || !MODES.includes(match[1])) throw new Error(MODE_USAGE);
    mode = match[1];
    addendum = addendum.slice(match[0].length).trim();
  }
  return { mode, addendum, pass };
}

// ---------------------------------------------------------------------------
// Debug logging
// ---------------------------------------------------------------------------

/** @type {string | null} */
let debugLogPath = null;

/**
 * Lazy-init a JSONL debug log adjacent to this extension file.
 * Records each baton invocation with context for post-hoc analysis.
 *
 * @param {string} method - "command" or "tool"
 * @param {{ addendum?: string; branchLength?: number; durationMs?: number; ok?: boolean; error?: string }} info
 */
async function debugLog(method, info) {
  try {
    if (!debugLogPath) {
      const __filename = fileURLToPath(import.meta.url);
      debugLogPath = join(dirname(__filename), "baton-debug.jsonl");
      // Ensure the directory exists
      await mkdir(dirname(debugLogPath), { recursive: true });
    }

    const entry = {
      t: new Date().toISOString(),
      m: method,
      a: (info.addendum ?? "").length > 0,
      al: (info.addendum ?? "").length,
      bl: info.branchLength ?? 0,
      d: info.durationMs ?? 0,
      ok: info.ok ?? true,
      e: info.error ?? null,
    };

    await appendFile(debugLogPath, JSON.stringify(entry) + "\n", "utf8");
  } catch {
    // Debug logging is best-effort; never crash the command.
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Walk the branch backwards and return the most recent assistant
 * (role === "assistant") message, or null if none exists.
 *
 * @param {readonly unknown[]} branch
 * @returns {{ content: unknown; timestamp?: number } | null}
 */
function getLastAssistantMessage(branch) {
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (
      entry &&
      entry.type === "message" &&
      entry.message &&
      entry.message.role === "assistant" &&
      assistantContentToText(entry.message.content)
    ) {
      return {
        content: entry.message.content,
        timestamp: entry.message.timestamp,
      };
    }
  }
  return null;
}

/**
 * Extract plain text from an assistant message's content, which may be
 * a string or an array of content blocks (text, thinking, toolCall, etc.).
 *
 * @param {unknown} content
 * @returns {string}
 */
function assistantContentToText(content) {
  if (!content) return "";
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .filter((block) => block?.type === "text" && typeof block.text === "string")
      .map((block) => block.text)
      .join("\n")
      .trim();
  }
  return String(content).trim();
}

// ---------------------------------------------------------------------------
// Extension entry point
// ---------------------------------------------------------------------------

/**
 * @param {import("@earendil-works/pi-coding-agent").ExtensionAPI} pi
 */
export default function (pi) {
  pi.registerFlag("baton-config", {
    type: "string",
    description: "Path to baton.toml configuration",
  });
  // Composition root: only this boundary knows where configuration comes from.
  // Idle lifecycle receives resolved values, never paths, flags, or a loader.
  const resolvedConfig = { idle: 30, warn: { enabled: true }, interrupt: { enabled: true } };
  pi.on("session_start", (_event, ctx) => {
    try {
      Object.assign(resolvedConfig, loadBatonConfig(pi.getFlag("baton-config"), ctx.cwd));
    } catch (error) {
      Object.assign(resolvedConfig, { idle: 30, warn: { enabled: false }, interrupt: { enabled: false } });
      ctx.ui.notify(`Invalid baton config: ${error.message}`, "error");
    }
  });
  const idleBaton = installIdleBaton(pi, { config: resolvedConfig });

  // Keep this alongside baton so existing extension registrations load it.
  pi.registerTool({
    name: "context_use",
    label: "Context Usage",
    description: "Report estimated current context tokens, context-window size, and percentage used. Token count and percentage may be unknown.",
    promptSnippet: "Inspect current context usage",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      const usage = ctx.getContextUsage();
      return {
        content: [{
          type: "text",
          text: usage ? JSON.stringify(usage) : "Context usage is currently unavailable.",
        }],
        details: { usage: usage ?? null },
      };
    },
  });

  let pendingCommand = null;
  let pendingPass = null;
  const clearPending = () => { pendingCommand = null; pendingPass = null; };
  pi.on("session_shutdown", clearPending);
  pi.on("session_tree", clearPending);
  pi.on("input", event => { if (event.source !== "extension") clearPending(); });
  pi.on("tool_call", () => {
    if (!pendingPass) return;
    pendingPass.failed = true;
    return { block: true, reason: "Baton pass requires a summary-only reply.", terminate: true };
  });
  pi.on("message_end", event => {
    if (!pendingPass || event.message.role !== "assistant") return;
    const message = event.message;
    if (message.stopReason !== "stop" || !assistantContentToText(message.content)) pendingPass.failed = true;
    else pendingPass.complete = true;
  });

  pi.on("agent_settled", (event, ctx) => {
    if (pendingPass) {
      const pass = pendingPass;
      clearPending();
      if (event.aborted || pass.failed || !pass.complete || ctx?.hasPendingMessages?.()) {
        ctx?.ui.notify("Baton pass cancelled: preparation did not complete successfully.", "warning");
        return;
      }
      pi.sendUserMessage(pass.command, { expandPromptTemplates: true });
      return;
    }
    if (!pendingCommand) return;
    const command = pendingCommand;
    pendingCommand = null;
    if (event.aborted) return;
    // Dispatch only when idle: queued follow-ups do not execute commands.
    pi.sendUserMessage(command, { expandPromptTemplates: true });
  });

  pi.registerCommand("baton:disable", {
    description: "Disable automatic baton for the remainder of this session.",
    handler: async (_args, ctx) => {
      const preparing = !!pendingPass;
      clearPending();
      if (preparing) ctx.abort();
      idleBaton.disable(ctx);
    },
  });

  pi.registerCommand("baton:enable", {
    description: "Enable automatic baton for the remainder of this session.",
    handler: async (_args, ctx) => {
      clearPending();
      idleBaton.enable(ctx);
    },
  });

  // ---- Slash command: /baton [addendum] -----------------------------------

  pi.registerCommand("baton", {
    description:
      "Restart the session with the last assistant response carried forward. " +
      "Use pass to request a summary first. Optionally append an addendum. Use --mode or -m with stage (default), edit, or submit. Use /baton:disable or /baton:enable to control automatic baton for this session.",

    /** @param {string} args @param {import("@earendil-works/pi-coding-agent").ExtensionCommandContext} ctx */
    handler: async (args, ctx) => {
      const startTs = performance.now();
      let mode, addendum, pass, config;
      try {
        ({ mode, addendum, pass } = parseCommand(args));
        config = loadBatonConfig(pi.getFlag("baton-config"), ctx.cwd);
      } catch (error) {
        ctx.ui.notify(error.message, "error");
        return;
      }

      if (pendingPass) {
        ctx.ui.notify("Baton pass is already preparing a handoff.", "warning");
        return;
      }

      // 1. Wait for the agent to finish if it's still working.
      if (typeof ctx.waitForIdle === "function") {
        await ctx.waitForIdle();
      }

      if (pass) {
        let request = DEFAULT_PASS_REQUEST;
        const passFile = config["pass-file"];
        if (passFile) {
          try {
            request = (await readFile(resolve(ctx.cwd, passFile), "utf8")).trim();
            if (!request) throw new Error("preparation request is empty");
          } catch (error) {
            ctx.ui.notify(`Cannot baton: unable to read pass-file: ${error.message}`, "error");
            return;
          }
        }
        pendingCommand = null;
        pendingPass = { command: `/baton -m ${mode}` + (addendum ? ` ${addendum}` : ""), complete: false, failed: false };
        try {
          pi.sendMessage({ customType: "baton", content: request, display: true }, { triggerTurn: true });
        } catch (error) {
          clearPending();
          ctx.ui.notify(`Cannot prepare baton: ${error.message}`, "error");
        }
        return;
      }

      // 2. Find the last assistant message in the current branch.
      const branch = ctx.sessionManager.getBranch();
      const lastAssistant = getLastAssistantMessage(branch);

      if (!lastAssistant) {
        ctx.ui.notify(
          "Cannot baton: no previous assistant response found.",
          "error",
        );
        await debugLog("command", {
          addendum,
          branchLength: branch.length,
          durationMs: Math.round(performance.now() - startTs),
          ok: false,
          error: "no previous assistant response",
        });
        return;
      }

      // 3. Extract the last assistant content as plain text.
      const lastText = assistantContentToText(lastAssistant.content);
      let prefix = "";
      const batonFile = config["preamble-file"];
      if (batonFile) {
        try {
          const contents = await readFile(resolve(ctx.cwd, batonFile), "utf8");
          prefix = contents.trimEnd() + "\n\n";
        } catch (error) {
          ctx.ui.notify(`Cannot baton: unable to read preamble-file: ${error.message}`, "error");
          return;
        }
      }

      // 4. Start a fresh session.
      //    Store quietly, leave editable, or submit immediately.
      let cancelled = false;
      try {
        const result = await ctx.newSession({
          parentSession: ctx.sessionManager.getSessionFile() ?? undefined,

          withSession: async (replacementCtx) => {
            const prompt = prefix + `[Carrying forward from previous session]\n\n${lastText}` +
              (addendum ? `\n\n🔔 Heads-Up:\n${addendum}` : "");
            if (mode === "submit") {
              await replacementCtx.sendUserMessage(prompt);
            } else if (mode === "stage") {
              await replacementCtx.sendMessage({
                customType: "baton",
                content: prompt,
                display: true,
              }, { triggerTurn: false });
            } else {
              replacementCtx.ui.setEditorText(prompt);
              replacementCtx.ui.notify(
                "baton ready. Waiting for your input.",
                "info",
              );
            }
          },
        });

        cancelled = result.cancelled;
        if (cancelled) {
          ctx.ui.notify("baton cancelled.", "info");
        }
      } finally {
        await debugLog("command", {
          addendum,
          branchLength: branch.length,
          durationMs: Math.round(performance.now() - startTs),
          ok: !cancelled,
        });
      }
    },
  });

  // ---- Tool: baton(addendum?) --------------------------------------------

  pi.registerTool({
    name: "baton",
    label: "baton",
    description:
      "Start a new session seeded with the last assistant response, " +
      "optionally with an addendum to guide the next turn. " +
      "Use this when you want to continue work in a fresh session " +
      "with context carried forward.",

    promptSnippet: "Start a new session carrying forward the last response",
    promptGuidelines: [
      "Use baton when the conversation is getting long and you want a fresh session seeded with the last response.",
      "Call baton on its own after writing a handoff summary. It ends the run and creates a fresh session.",
      "Use baton with mode=stage to store context without acting, mode=edit to leave the handoff editable, or mode=submit to act immediately. The tool defaults to submit. Addendum is optional in every mode.",
    ],

    parameters: Type.Object({
      mode: Type.Optional(Type.String({
        enum: MODES,
        description: "Delivery mode: stage stores context without acting; edit leaves an editor draft; submit acts immediately (tool default).",
      })),
      addendum: Type.Optional(
        Type.String({
          description: "Optional guidance for the next turn, preserved in full.",
        }),
      ),
    }),

    /**
     * @param {string} _toolCallId
     * @param {{ addendum?: string; mode?: string }} params
     * @param {AbortSignal} _signal
     * @param {(update: any) => void} _onUpdate
     * @param {import("@earendil-works/pi-coding-agent").ExtensionContext} ctx
     */
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const startTs = performance.now();

      // Validate / sanitise.
      const mode = params.mode ?? "submit";
      if (!MODES.includes(mode)) {
        return {
          content: [{ type: "text", text: "Invalid baton mode. Choose stage, edit, or submit." }],
          details: {},
          isError: true,
        };
      }
      const addendum = (params.addendum ?? "").trim();

      // Quick pre-flight: is there anything to baton from?
      const branch = ctx.sessionManager.getBranch();
      const lastMsg = getLastAssistantMessage(branch);
      if (!lastMsg) {
        await debugLog("tool", {
          addendum,
          branchLength: branch.length,
          durationMs: Math.round(performance.now() - startTs),
          ok: false,
          error: "no previous assistant response",
        });

        return {
          content: [
            {
              type: "text",
              text:
                "Cannot baton: no previous assistant response found in the " +
                "current session.",
            },
          ],
          details: {},
          isError: true,
        };
      }

      // End this run, then dispatch the command from agent_settled.
      pendingCommand = `/baton --mode ${mode}` +
        (addendum ? ` ${addendum}` : "");

      await debugLog("tool", {
        addendum,
        branchLength: branch.length,
        durationMs: Math.round(performance.now() - startTs),
        ok: true,
      });

      const summary = "baton requested. After this run settles, a fresh session will " +
        (mode === "submit" ? "submit the carried response and addendum immediately." :
          mode === "stage" ? "store the carried response and addendum without starting a turn." :
          "leave the carried response and addendum in the editor for you to edit.");

      return {
        content: [{ type: "text", text: summary }],
        details: { mode, addendum },
        terminate: true,
      };
    },
  });
}
