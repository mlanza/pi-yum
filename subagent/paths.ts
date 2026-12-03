import path from "node:path";
import os from "node:os";

export function normalizeCwd(value: string, base = process.cwd(), platform = process.platform): string {
 const implementation = platform === "win32" ? path.win32 : path.posix;
 const normalized = implementation.resolve(base, value);
 // Consistent Windows separators and drive-letter spelling; preserve folder case.
 return platform === "win32" ? normalized.replace(/^[a-z]:/, drive => drive.toUpperCase()) : normalized;
}

export function cwdKey(value: string, base = process.cwd(), platform = process.platform): string {
 const normalized = normalizeCwd(value, base, platform);
 return platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function sameCwd(left: string, right: string, platform = process.platform): boolean {
 return cwdKey(left, process.cwd(), platform) === cwdKey(right, process.cwd(), platform);
}

export function displayCwd(value?: string, home = process.env.HOME ?? os.homedir(), platform = process.platform): string | undefined {
 if (!value) return value;
 if (value === "~") return "~";
 const normalized = normalizeCwd(value, process.cwd(), platform);
 if (!home) return normalized;
 const normalizedHome = normalizeCwd(home, process.cwd(), platform);
 const key = cwdKey(normalized, process.cwd(), platform);
 const homeKey = cwdKey(normalizedHome, process.cwd(), platform);
 if (key === homeKey) return "~";
 const separator = platform === "win32" ? "\\" : "/";
 const prefix = homeKey.endsWith(separator) ? homeKey : `${homeKey}${separator}`;
 return key.startsWith(prefix) ? `~${separator}${normalized.slice(prefix.length)}` : normalized;
}
