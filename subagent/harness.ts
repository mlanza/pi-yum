export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = typeof THINKING_LEVELS[number];

// Executable selection only: the program must support Pi's CLI/startup protocol.
export function resolveHarness(harness?: string, legacyBinary?: string): string {
 if (harness !== undefined && !harness.trim()) throw new Error("harness must be a nonblank executable name or path.");
 return harness?.trim() || legacyBinary?.trim() || process.env.SUBAGENT_PI_BINARY?.trim() || "pi";
}

export function validateShellOptions(dissolve?: boolean, init?: string[]): void {
 if (init?.some(command => !command.trim())) throw new Error("init commands must not be blank.");
}

export function buildHarnessArgs(input: { model?: string; thinking?: string; terms?: string[]; args?: string[] }): string[] {
 const out: string[] = [];
 if (input.model !== undefined) {
  const model = input.model.trim();
  if (!model) throw new Error("model must be a nonblank pattern or ID.");
  out.push("--model", model);
 }
 if (input.thinking !== undefined) {
  const thinking = input.thinking.trim() as ThinkingLevel;
  if (!THINKING_LEVELS.includes(thinking)) {
   throw new Error(`thinking must be one of: ${THINKING_LEVELS.join(", ")}.`);
  }
  out.push("--thinking", thinking);
 }
 if (input.terms !== undefined) {
  if (input.terms.some(term => !term.trim())) throw new Error("terms must not contain blank entries.");
  const terms = input.terms.map(term => term.trim());
  if (terms.length > 0) out.push("--terms", JSON.stringify(terms));
 }
 if (input.args?.length) out.push(...input.args);
 return out;
}

