import { readFile } from "node:fs/promises";
import { publishStartupAck } from "./startup-ack.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Loaded only by workers spawned with the subagent_spawn tool. Text goes through Pi,
// not a terminal key-name parser, preserving Unicode, punctuation and newlines.
export default function startupPrompt(pi: ExtensionAPI) {
 pi.registerFlag("subagent-prompt-file", { type: "string", description: "Internal startup prompt file." });
 pi.registerFlag("subagent-prompt-mode", { type: "string", default: "submit", description: "Internal startup mode: stage or submit." });
 pi.on("session_start", async (event, ctx) => {
  if (event.reason !== "startup") return;
  const file = pi.getFlag("subagent-prompt-file");
  if (typeof file !== "string" || !file) return;
  try {
   const text = await readFile(file, "utf8");
   const mode = pi.getFlag("subagent-prompt-mode");
   if (mode === "stage") {
    if (!ctx.hasUI) throw new Error("Staging a prompt requires an interactive worker.");
    ctx.ui.setEditorText(text);
   } else if (mode === "submit") {
    pi.sendUserMessage(text);
   } else throw new Error(`Unknown startup prompt mode: ${mode}`);
   await publishStartupAck(file, { mode });
  } catch (error) {
   // Kept terminals may restart with the old argv after the file was consumed.
   if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
   await publishStartupAck(file, { error: String(error) });
  }
 });
}
