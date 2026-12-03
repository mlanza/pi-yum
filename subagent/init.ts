import { writeFile } from "node:fs/promises";
import path from "node:path";

// Init and Pi share a shell, preserving environment and working-directory changes.
export async function withInit(
 invocation: { command: string; args: string[] },
 init: string[] | undefined,
 folder: string,
 options: { noProfile?: boolean; gateFile?: string } = {},
): Promise<{ command: string; args: string[] }> {
 if (!init?.length) return invocation;
 if (init.some(command => !command.trim())) throw new Error("init commands must not be blank.");
 if (process.platform === "win32") {
  const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;
  const file = path.join(folder, "init.ps1");
  const script = [
   "$ErrorActionPreference = 'Stop'",
   ...(options.gateFile ? [
    "$gateTimer = [Diagnostics.Stopwatch]::StartNew()",
    `while (-not (Test-Path -LiteralPath ${quote(options.gateFile)})) { if ($gateTimer.Elapsed.TotalSeconds -gt 60) { throw 'Timed out waiting for terminal presentation.' }; Start-Sleep -Milliseconds 50 }`,
   ] : []),
   ...init.flatMap((command, index) => [
    "$global:LASTEXITCODE = 0",
    command,
    `if (-not $? -or $LASTEXITCODE -ne 0) { throw 'Init command ${index + 1} failed.' }`,
   ]),
   `& ${[invocation.command, ...invocation.args].map(quote).join(" ")}`,
   "if (-not $?) { exit 1 }",
   "exit $LASTEXITCODE",
  ].join("\n");
  await writeFile(file, script, { encoding: "utf8", mode: 0o600 });
  return { command: "pwsh", args: ["-NoLogo", ...(options.noProfile ? ["-NoProfile"] : []), "-File", file] };
 }
 const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
 const file = path.join(folder, "init.sh");
 const gate = options.gateFile ? [
  "gate_attempt=0",
  `while [ ! -f ${quote(options.gateFile)} ]; do gate_attempt=$((gate_attempt + 1)); if [ "$gate_attempt" -ge 600 ]; then echo 'Timed out waiting for terminal presentation.' >&2; exit 1; fi; sleep 0.1; done`,
 ] : [];
 await writeFile(file, ["set -e", ...gate, ...init, `exec ${[invocation.command, ...invocation.args].map(quote).join(" ")}`, ""].join("\n"), { encoding: "utf8", mode: 0o600 });
 return { command: "sh", args: [file] };
}
