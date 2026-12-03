import { readFile, rename, rm, writeFile } from "node:fs/promises";

export type StartupAck = { mode: "stage" | "submit" } | { error: string };

export async function publishStartupAck(promptPath: string, ack: StartupAck): Promise<void> {
 const ready = `${promptPath}.ready`;
 const temporary = `${ready}.${process.pid}.tmp`;
 try {
  await writeFile(temporary, JSON.stringify(ack), { encoding: "utf8", mode: 0o600 });
  // Readers see no file or a complete JSON document, never a partial write.
  await rename(temporary, ready);
 } finally { await rm(temporary, { force: true }); }
}

export async function waitForStartupAck(address: string, promptPath: string, expectedMode: "stage" | "submit", options: { timeoutMs?: number; pollMs?: number } = {}): Promise<void> {
 const started = Date.now();
 let lastReadProblem = "not published";
 for (;;) {
  try {
   const ready = JSON.parse(await readFile(`${promptPath}.ready`, "utf8"));
   if (!ready || typeof ready !== "object") throw new Error(`Worker ${address}: invalid startup acknowledgment.`);
   if (typeof ready.error === "string") throw new Error(`Worker ${address}: ${ready.error}`);
   if (ready.mode !== expectedMode) throw new Error(`Worker ${address}: expected startup mode ${expectedMode}, received ${String(ready.mode)}.`);
   return;
  } catch (error) {
   // Also tolerate partial files from a worker still running the previous writer.
   if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
   lastReadProblem = error instanceof SyntaxError ? "incomplete JSON" : "not published";
  }
  if (Date.now() - started >= (options.timeoutMs ?? 30_000)) throw new Error(`Worker ${address} started, but did not acknowledge its ${expectedMode} prompt (${lastReadProblem}). Do not launch a duplicate.`);
  await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 100));
 }
}
