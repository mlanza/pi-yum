export type SubagentEnvRow = {
 name: string;
 set: "yes" | "x";
 description: string;
 defaultValue: string;
};

function hasValue(value: unknown): boolean {
 return typeof value === "string" && value.trim().length > 0;
}

function defaultInitShell(platform = process.platform): string {
 if (platform === "win32") return "pwsh";
 if (platform === "darwin") return "zsh";
 return "sh";
}

export function subagentEnvRows(env: NodeJS.ProcessEnv = process.env, platform = process.platform): SubagentEnvRow[] {
 return [
  { name: "SUBAGENT_INIT_SHELL", set: hasValue(env.SUBAGENT_INIT_SHELL) ? "yes" : "x", description: "Preferred shell for bootstrap and interactive-mode handoff on non-PowerShell systems.", defaultValue: `${defaultInitShell(platform)} (pwsh | zsh | bash | sh)` },
  { name: "SUBAGENT_PI_BINARY", set: hasValue(env.SUBAGENT_PI_BINARY) ? "yes" : "x", description: "Pi-compatible executable used by launch and interactive-mode startup.", defaultValue: "pi" },
  { name: "HERDR_HC_BINARY", set: hasValue(env.HERDR_HC_BINARY) ? "yes" : "x", description: "Herdr/HC control binary used for run, get, list, label, send, wait, rm, interrupt, and kill.", defaultValue: "hc" },
  { name: "HERDR_APP_BINARY", set: hasValue(env.HERDR_APP_BINARY) ? "yes" : "x", description: "Herdr App binary used for pane, space, and tab presentation.", defaultValue: "herdr-app" },
 ];
}

export function formatSubagentEnvRows(rows: SubagentEnvRow[]): string {
 return rows.map(row => `${row.set} ${row.name}  ${row.description}  default: ${row.defaultValue}`).join("\n");
}
