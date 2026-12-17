import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeCwd } from "./paths.ts";
import { presentTerminal, requireHerdrWindow, withStationLock } from "./station.ts";
import { resolveCurrentTerminalAddress, resolveTerminalRecord, formatDisplayPath } from "./subagent-core.ts";
import { prependDubbed, withInit } from "./init.ts";
import { buildHarnessArgs, resolveHarness, type ThinkingLevel, validateShellOptions } from "./harness.ts";
import { waitForStartupAck } from "./startup-ack.ts";

export type LaunchOptions = {
 parent?: string; name?: string; cwd?: string; prompt?: string;
 submit?: boolean; keep?: boolean; background?: boolean; labels?: Record<string, string>;
 piBinary?: string; harness?: string; model?: string; thinking?: ThinkingLevel; terms?: string[]; args?: string[]; dissolve?: boolean; currentTerminalId?: string; init?: string[]; dubbed?: string[]; noProfile?: boolean;
};

async function hc(args: string[], cwd: string) {
 const binary = process.env.HERDR_HC_BINARY?.trim() || "hc";
 const output = await new Promise<string>((resolve, reject) => {
  const child = spawn(binary, args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => stdout += chunk);
  child.stderr.on("data", chunk => stderr += chunk);
  child.on("error", reject);
  child.on("close", code => code === 0 ? resolve(stdout) : reject(new Error(`${binary} ${args[0]} failed: ${stderr || stdout}`)));
 });
 const result = JSON.parse(output);
 if (result.error) throw new Error(typeof result.error === "string" ? result.error : JSON.stringify(result.error));
 return result;
}

async function waitForPiReady(address: string, cwd: string): Promise<void> {
 const started = Date.now();
 for (;;) {
  const record = await hc(["get", "--json", address], cwd);
  if (record.state === "finished") throw new Error(`Worker ${address} exited before Pi became ready.`);
  if (record.status?.app === "pi" && ["idle", "done"].includes(record.status.state)) return;
  if (Date.now() - started >= 30_000) throw new Error(`Worker ${address} did not become ready. Do not launch a duplicate.`);
  await new Promise(resolve => setTimeout(resolve, 100));
 }
}

export async function launchSubagent(input: LaunchOptions) {
 input = { ...input, init: prependDubbed(input.init, input.dubbed), args: buildHarnessArgs(input) };
 const readySend = Boolean(input.keep && input.submit !== false);
 validateShellOptions(input.dissolve, input.init);
 const pi = resolveHarness(input.harness, input.piBinary);
 if (input.submit === false && !input.keep) throw new Error("submit=false requires interactive mode.");
 if (input.submit !== false && !input.prompt?.trim()) throw new Error("launch requires a prompt when submitting.");
 if (input.parent !== undefined && !input.parent.trim()) throw new Error("parent must be a terminal reference; omit it for a peer.");
 if (input.parent?.trim() === "self") throw new Error("parent 'self' is no longer supported; omit --parent for a peer or pass the caller's tid explicitly, e.g. --parent t13x.");
 if (input.init?.some(command => !command.trim())) throw new Error("init commands must not be blank.");
 const cwd = normalizeCwd(input.cwd ?? process.cwd());
 const name = input.name?.trim() || `subagent-${Math.random().toString(36).slice(2, 10)}`;
 if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name)) throw new Error("Agent name must match ^[a-z][a-z0-9_-]{0,31}$.");
 const parentId = input.parent === undefined ? undefined
  : (await resolveTerminalRecord(input.parent.trim())).address;
 // Best-effort caller identity for reporting: never block a launch on it.
 let callerTid: string | undefined;
 try { callerTid = await resolveCurrentTerminalAddress(input.currentTerminalId); } catch { callerTid = undefined; }
 const labels: Record<string, string> = { ...input.labels, subagent: "true", "subagent.relationship": parentId ? "child" : "peer" };
 for (const key of ["parentId", "subagent.parentId", "herdr.space", "herdr.tab"]) delete labels[key];
 return await withStationLock(cwd, async () => {
  if (!input.background) await requireHerdrWindow();
  const folder = await mkdtemp(path.join(os.tmpdir(), "subagent-launch-"));
  const promptFile = path.join(folder, "prompt.md");
  const gateFile = path.join(folder, "presented.ready");
  const initOptions = { noProfile: input.noProfile, gateFile, keep: Boolean(input.keep), dissolve: input.dissolve };
  const prompt = !input.prompt?.trim() ? "" : [
   `Name: ${name}`, `Working directory: ${cwd}`,
   parentId ? `Parent terminal: ${parentId}` : "Relationship: independent peer (no owner)",
   ...(callerTid ? [`Caller terminal: ${callerTid}`] : []),
   ...(parentId ? [
    "You are a subagent: an owned child.",
    `Report results to your parent at Herdr terminal ${parentId}; ask your parent when a decision or clarification is needed.`,
    "To contact your parent, use intercom's session list to find the Pi session in your parent Herdr terminal, then send to that Pi session. The parent terminal address is not a Pi session ID.",
   ] : ["You are an agent: an independent peer with no owner. Follow the task's coordination instructions."]),
   ...Object.entries(labels).map(([key, value]) => `${key}: ${value}`),
   "", "Task:", input.prompt ?? "Remain available for follow-up.", "",
  ].join("\n");
  await writeFile(promptFile, prompt, { encoding: "utf8", mode: 0o600 });
  const base = ["run", "--json", "--bg", "--keep", "--outlive-parent", ...(parentId ? ["--parent", parentId] : ["--no-parent"]), ...(input.background ? ["--no-notify"] : []), "--name", name, "--cwd", cwd];
  let terminalId: string | undefined;
  try {
   let argv: string[];
   const resultFile = path.join(folder, "result.json");
   if (input.keep) {
    const invocation = await withInit({ command: pi, args: [...(input.args ?? []), ...(readySend ? [] : ["--extension", fileURLToPath(new URL("./startup-prompt.ts", import.meta.url)), "--subagent-prompt-file", promptFile, "--subagent-prompt-mode", input.submit === false ? "stage" : "submit"])] }, input.init, folder, initOptions);
    argv = [invocation.command, ...invocation.args];
   } else {
    const runner = path.join(folder, "runner.cjs");
    // Node runs the wrapper even when this launcher is hosted by Deno.
    const invocation = await withInit({ command: pi, args: [...(input.args ?? []), "-p", "--name", name, `@${promptFile}`] }, input.init, folder, initOptions);
    await writeFile(runner, `const {spawn}=require('node:child_process');const fs=require('node:fs');
const child=spawn(${JSON.stringify(invocation.command)},${JSON.stringify(invocation.args)},{env:{...process.env,SUBAGENT_CHILD:'1'},stdio:['ignore','pipe','pipe']});
let stdout='',stderr='';child.stdout.on('data',c=>{stdout+=c;process.stdout.write(c)});child.stderr.on('data',c=>{stderr+=c;process.stderr.write(c)});
child.on('error',e=>{fs.writeFileSync(${JSON.stringify(resultFile)},JSON.stringify({stdout,stderr:String(e),exitCode:1,signal:null}));process.exitCode=1});
child.on('close',(exitCode,signal)=>{fs.writeFileSync(${JSON.stringify(resultFile)},JSON.stringify({stdout,stderr,exitCode,signal}));process.exitCode=exitCode||0});`);
    argv = ["node", runner];
   }
   const args = [...base, ...argv];
   const launched = await hc(args, cwd);
   if (!launched.address) throw new Error("hc did not return a terminal address.");
   terminalId = launched.address;
   await hc(["label", terminalId!, ...Object.entries({ ...labels, "subagent.name": name, "subagent.mode": input.keep ? "keep" : "print", ...(parentId ? { "subagent.parentId": parentId } : {}) }).map(([key, value]) => `${key}=${value}`)], cwd);
   if (!input.background) await presentTerminal(terminalId!, cwd);
   // Presentation (including the initial tab name) is complete before init runs.
   await writeFile(gateFile, "ready", { mode: 0o600 });
   let output: { stdout?: string; stderr?: string; exitCode?: number | null; signal?: string | null } = {};
   if (input.keep) {
    if (readySend) {
     await waitForPiReady(terminalId!, cwd);
     const sent = await hc(["send", terminalId!, prompt], cwd);
     if (sent.started !== true) throw new Error(`Worker ${terminalId}: task delivery was not confirmed (${JSON.stringify(sent)}). Do not resend automatically.`);
    } else await waitForStartupAck(terminalId!, promptFile, "stage");
   } else for (;;) {
    try { output = JSON.parse(await readFile(resultFile, "utf8")); break; }
    catch (error) {
     if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
     if ((await resolveTerminalRecord(terminalId!)).state === "finished") throw new Error(`Worker ${terminalId} exited without a result.`);
     await new Promise(resolve => setTimeout(resolve, 100));
    }
   }
   await rm(folder, { recursive: true, force: true });
   return { id: terminalId!, name, state: input.keep ? "running" : output.exitCode === 0 && !output.signal ? "finished" : "failed", mode: input.keep ? "keep" : "print", keep: Boolean(input.keep), background: Boolean(input.background), visible: !input.background, parentId, callerTid, cwd, displayCwd: formatDisplayPath(cwd), labels, launch: { command: process.env.HERDR_HC_BINARY || "hc", args }, ...output };
  } catch (error) {
   // A launched worker may still need its files; do not remove them or launch a duplicate.
   if (!terminalId) await rm(folder, { recursive: true, force: true });
   throw new Error(`${error instanceof Error ? error.message : String(error)}${terminalId ? ` Terminal: ${terminalId}; startup files: ${folder}. Do not launch a duplicate.` : ""}`);
  }
 });
}
