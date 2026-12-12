import { spawn } from "node:child_process";
import path from "node:path";
import { cwdKey, normalizeCwd } from "./paths.ts";
import os from "node:os";
import { mkdir, rm } from "node:fs/promises";
import { createHash } from "node:crypto";

async function command(bin: string, args: string[]): Promise<any> {
 return await new Promise((resolve, reject) => {
  const child = spawn(bin, args, { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk.toString(); });
  child.stderr.on("data", chunk => { stderr += chunk.toString(); });
  child.on("error", reject);
  child.on("close", code => {
   try {
    const data = JSON.parse(stdout);
    if (code !== 0 || data.error) throw new Error(data.error || stderr || stdout);
    resolve(data);
   } catch (error) { reject(new Error(`${bin} ${args[0]} failed: ${String(error)}`)); }
  });
 });
}
const app = (args: string[]) => command(process.env.HERDR_APP_BINARY?.trim() || "herdr-app", args);
const hc = (args: string[]) => command(process.env.HERDR_HC_BINARY?.trim() || "hc", args);
const key = cwdKey;
export async function requireHerdrWindow(): Promise<void> { await app(["ls"]); }

export async function visibleTerminalIds(): Promise<Set<string>> {
 const snapshot = await app(["ls"]);
 if (!Array.isArray(snapshot.spaces)) throw new Error("Herdr App returned no space roster; cannot determine hidden workers.");
 return new Set(snapshot.spaces.flatMap((space: any) => (space.tabs ?? []).flatMap((tab: any) =>
  (tab.terminals ?? []).filter((record: any) => typeof record.pane === "string" && typeof record.terminal === "string").map((record: any) => record.terminal))));
}

export async function setTerminalVisibility(terminal: string, visible: boolean): Promise<void> {
 const current = await visibleTerminalIds();
 if (current.has(terminal) === visible) return;
 await app(["do", visible ? "terminal.keep" : "terminal.park", JSON.stringify({ terminal })]);
 for (let attempt = 0; attempt < 30; attempt++) {
  if ((await visibleTerminalIds()).has(terminal) === visible) return;
  await new Promise(resolve => setTimeout(resolve, 100));
 }
 throw new Error(`Herdr App did not confirm terminal ${terminal} is ${visible ? "visible" : "hidden"}.`);
}

// A filesystem lock serializes launches from Pi processes sharing a cwd.
export async function withStationLock<T>(cwd: string, run: () => Promise<T>): Promise<T> {
 const lock = path.join(os.tmpdir(), `pi-subagent-station-${createHash("sha256").update(key(cwd)).digest("hex")}.lock`);
 const started = Date.now();
 for (;;) {
  try { await mkdir(lock); break; }
  catch (error) {
   if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
   if (Date.now() - started > 30_000) throw new Error(`Agent station ${cwd} is busy. Retry. If a launcher crashed, inspect the stale lock ${lock}.`);
   await new Promise(resolve => setTimeout(resolve, 100));
  }
 }
 try { return await run(); } finally { await rm(lock, { recursive: true, force: true }); }
}

function findPane(snapshot: any, terminal: string): string | undefined {
 for (const space of snapshot.spaces ?? []) for (const tab of space.tabs ?? [])
  for (const record of tab.terminals ?? []) if (record.terminal === terminal && typeof record.pane === "string") return record.pane;
}

export async function presentTerminal(terminal: string, cwd: string): Promise<string> {
 cwd = normalizeCwd(cwd);
 const snapshot = await app(["ls"]);
 const existing = findPane(snapshot, terminal);
 if (existing) return existing;
 const workspaceName = path.basename(cwd);
 const localSpaces = (snapshot.spaces ?? []).filter((s: any) => s.machine == null);
 const matchesName = (space: any) => typeof space.name === "string" && space.name.toLowerCase() === workspaceName.toLowerCase();
 const matchesFolder = (space: any) => typeof space.folder === "string" && key(space.folder) === key(cwd);
 // A stale folder on a differently named space must not mix workspaces.
 let space = localSpaces.find((s: any) => matchesName(s) && matchesFolder(s))
  ?? localSpaces.find(matchesName)
  ?? localSpaces.find((s: any) => !s.name && matchesFolder(s));
 let bootstrapTab: string | undefined;
 if (!space) {
  // space.new requires an initial terminal. This short-lived placeholder is ours,
  // and its tab is closed only after the worker's own tab is confirmed.
  const created = await app(["do", "space.new", JSON.stringify({ name: workspaceName, folder: cwd, machine: "", argv: [process.execPath, "-e", "setInterval(()=>{},1000)"], focus: false })]);
  const refreshed = await app(["ls"]);
  space = (refreshed.spaces ?? []).find((s: any) => s.id === created.space || s.tabs?.some((t: any) => t.terminals?.some((r: any) => r.terminal === created.terminal)));
  if (!space) throw new Error(`Cannot locate the new Herdr space for ${cwd}; worker ${terminal} still runs.`);
  bootstrapTab = created.tab ?? space.tabs?.[0]?.id;
 }
 // Without herdr.tab, Herdr creates a fresh named tab in the chosen space.
 await hc(["label", terminal, `herdr.space=${space.id}`, "herdr.tab="]);
 for (let attempt = 0; attempt < 30; attempt++) {
  const shown = await app(["ls"]);
  const pane = findPane(shown, terminal);
  if (pane) {
   const worker = await hc(["get", "--json", terminal]);
   const tab = shown.spaces?.flatMap((s: any) => s.tabs ?? []).find((t: any) => t.terminals?.some((r: any) => r.terminal === terminal));
   if (tab?.id) await app(["do", "tab.rename", "--id", tab.id, "--name", worker.name ?? terminal]);
   if (bootstrapTab) await app(["do", "tab.close", "--id", bootstrapTab, "--confirmed", "true"]);
   return pane;
  }
  await new Promise(resolve => setTimeout(resolve, 100));
 }
 throw new Error(`Worker ${terminal} is running, but Herdr App did not confirm its pane. Retry presentation; do not launch a duplicate worker.`);
}
