// Executable selection only: the program must support Pi's CLI/startup protocol.
export function resolveHarness(harness?: string, legacyBinary?: string): string {
 if (harness !== undefined && !harness.trim()) throw new Error("harness must be a nonblank executable name or path.");
 return harness?.trim() || legacyBinary?.trim() || process.env.SUBAGENT_PI_BINARY?.trim() || "pi";
}

export function validateShellOptions(dissolve?: boolean, init?: string[]): void {
 if (dissolve && init?.length) throw new Error("dissolve=true cannot be combined with init commands; init requires a shell.");
}
