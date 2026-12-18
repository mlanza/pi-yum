import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { parse } from 'smol-toml';

// One parseable source of defaults. Optional paths/limits have no default value.
export const DEFAULT_BATON_TOML = `idle = 30

[warn]
enabled = true

[interrupt]
enabled = true
`;

// A leading ~ or ~/ (or ~\ on Windows) means the user's home directory.
// Only the bare form is expanded; ~user is left alone.
function expandHome(value, home) {
  if (value === '~') return home;
  if (/^~[\\/]/.test(value)) return resolve(home, value.slice(2));
  return value;
}

function validate(config, final = false) {
  const allowed = ['preamble-file', 'pass-file', 'idle', 'warn', 'interrupt'];
  for (const key of Object.keys(config)) if (!allowed.includes(key)) throw new Error(`Unknown baton setting: ${key}`);
  if (config.idle !== undefined && (typeof config.idle !== 'number' || !Number.isFinite(config.idle) || config.idle <= 0)) throw new Error('idle must be a positive number');
  for (const key of ['preamble-file', 'pass-file']) {
    if (config[key] !== undefined && (typeof config[key] !== 'string' || !config[key].trim())) throw new Error(`${key} must be a nonempty path`);
  }
  for (const section of ['warn', 'interrupt']) {
    const values = config[section] ?? {};
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error(`${section} must be a table`);
    for (const [key, value] of Object.entries(values)) {
      if (key === 'enabled') {
        if (typeof value !== 'boolean') throw new Error(`${section}.enabled must be a boolean`);
        continue;
      }
      if (!['percent', 'tokens'].includes(key)) throw new Error(`Unknown baton setting: ${section}.${key}`);
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 ||
          (key === 'percent' ? value > 100 : !Number.isSafeInteger(value))) {
        throw new Error(`${section}.${key} must be ${key === 'percent' ? 'greater than zero and at most 100' : 'a positive integer'}`);
      }
    }
  }
  if (final && config.warn.enabled && config.interrupt.enabled) {
    for (const metric of ['percent', 'tokens']) {
      if (config.warn[metric] !== undefined && config.interrupt[metric] !== undefined && config.interrupt[metric] <= config.warn[metric]) {
        throw new Error(`interrupt.${metric} must be higher than warn.${metric}`);
      }
    }
  }
}

export function loadBatonConfig(path, cwd, home = homedir()) {
  cwd ??= process.cwd();
  const defaults = parse(DEFAULT_BATON_TOML);
  const result = { ...defaults, warn: { ...defaults.warn }, interrupt: { ...defaults.interrupt } };
  const explicit = path ? resolve(cwd, path) : undefined;
  const candidates = [...new Set([resolve(home, 'baton.toml'), resolve(cwd, 'baton.toml'), explicit].filter(Boolean))];
  // If an explicit file is also a discovered file, apply it last, only once.
  if (explicit) { candidates.splice(candidates.indexOf(explicit), 1); candidates.push(explicit); }
  for (const absolute of candidates) {
    let text;
    try { text = readFileSync(absolute, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT' && absolute !== explicit) continue;
      throw new Error(`Cannot read baton config ${absolute}: ${error.message}`);
    }
    try {
      const layer = parse(text);
      validate(layer);
      for (const key of ['preamble-file', 'pass-file']) {
        if (layer[key] !== undefined) layer[key] = resolve(dirname(absolute), expandHome(layer[key], home));
      }
      for (const [key, value] of Object.entries(layer)) {
        if (key === 'warn' || key === 'interrupt') Object.assign(result[key], value);
        else result[key] = value;
      }
    } catch (error) { throw new Error(`Invalid baton config ${absolute}: ${error.message}`); }
  }
  validate(result, true);
  return result;
}
