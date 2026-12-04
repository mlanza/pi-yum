import { writeFile } from "node:fs/promises";
import path from "node:path";
import { validateShellOptions } from "./harness.ts";

let cachedInitShell: "pwsh" | "bash" | "zsh" | "sh" | undefined;

function basenameShell(value?: string): string | undefined {
 const name = path.basename(value?.trim() || "").toLowerCase();
 return name || undefined;
}

export function resolveInitShell(): "pwsh" | "bash" | "zsh" | "sh" {
 const override = process.env.SUBAGENT_INIT_SHELL?.trim().toLowerCase();
 if (override === "pwsh" || override === "powershell") return "pwsh";
 if (override === "bash" || override === "zsh" || override === "sh") return override;
 if (cachedInitShell) return cachedInitShell;
 if (process.platform === "win32") return cachedInitShell = "pwsh";
 const shell = basenameShell(process.env.SHELL);
 if (shell === "bash" || shell === "zsh" || shell === "sh") return cachedInitShell = shell;
 return cachedInitShell = process.platform === "darwin" ? "zsh" : "sh";
}

// Quote names as literal shell arguments, never executable shell text.
export function prependDubbed(init?: string[], dubbed?: string[]): string[] | undefined {
 if (!dubbed?.length) return init;
 if (dubbed.some(name => !name.trim())) throw new Error("dubbed names must not be blank.");
 const pwsh = resolveInitShell() === "pwsh";
 const quote = (text: string) => `'${text.replaceAll("'", pwsh ? "''" : "'\\''")}'`;
 return [`dubbed ${dubbed.map(quote).join(" ")}`, ...(init ?? [])];
}

// Init and Pi share a shell, preserving environment and working-directory changes.
export async function withInit(
 invocation: { command: string; args: string[] },
 init: string[] | undefined,
 folder: string,
 options: { noProfile?: boolean; gateFile?: string; keep?: boolean; dissolve?: boolean } = {},
): Promise<{ command: string; args: string[] }> {
 validateShellOptions(options.dissolve, init);
 if (options.dissolve && !init?.length) return invocation;
 const keepShell = Boolean(options.keep && !options.dissolve);
 if (init?.some(command => !command.trim())) throw new Error("init commands must not be blank.");
 const shell = resolveInitShell();
 if (shell === "pwsh") {
  const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;
  const file = path.join(folder, "init.ps1");
  const script = [
   "$ErrorActionPreference = 'Stop'",
   ...(options.gateFile ? [
    "$gateTimer = [Diagnostics.Stopwatch]::StartNew()",
    `while (-not (Test-Path -LiteralPath ${quote(options.gateFile)})) { if ($gateTimer.Elapsed.TotalSeconds -gt 60) { throw 'Timed out waiting for terminal presentation.' }; Start-Sleep -Milliseconds 50 }`,
   ] : []),
   ...(init ?? []).flatMap((command, index) => [
    "$global:LASTEXITCODE = 0",
    command,
    `if (-not $? -or $LASTEXITCODE -ne 0) { throw 'Init command ${index + 1} failed.' }`,
   ]),
   `& ${[invocation.command, ...invocation.args].map(quote).join(" ")}`,
   ...(keepShell ? [] : ["if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }", "if (-not $?) { exit 1 }", "exit 0"]),
  ].join("\n");
  await writeFile(file, script, { encoding: "utf8", mode: 0o600 });
  return { command: "pwsh", args: ["-NoLogo", ...(options.noProfile ? ["-NoProfile"] : []), ...(keepShell ? ["-NoExit", "-Command", `try { . ${quote(file)} } catch { Write-Error $_; exit 1 }`] : ["-File", file])] };
 }
 const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
 const file = path.join(folder, "init.sh");
 const gate = options.gateFile ? [
  "gate_attempt=0",
  `while [ ! -f ${quote(options.gateFile)} ]; do gate_attempt=$((gate_attempt + 1)); if [ "$gate_attempt" -ge 600 ]; then echo 'Timed out waiting for terminal presentation.' >&2; exit 1; fi; sleep 0.1; done`,
 ] : [];
 const pi = [invocation.command, ...invocation.args].map(quote).join(" ");
 const restartShell = quote(shell);
 // POSIX-style shells do not have a direct equivalent to PowerShell's -NoExit.
 // Run the startup file directly, then hand the terminal back to an
 // interactive shell after Pi exits so the pane stays alive.
 await writeFile(file, [
  "unset ENV",
  "set -e",
  ...gate,
  ...(init ?? []),
  ...(keepShell ? ["set +e", pi, `exec ${restartShell} -i`] : [options.dissolve ? `exec ${pi}` : pi]),
  "",
 ].join("\n"), { encoding: "utf8", mode: 0o600 });
 return { command: shell, args: [file] };
}
