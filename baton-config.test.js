import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadBatonConfig } from './baton-config.js';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'baton-config-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'project'), home = join(root, 'home');
  mkdirSync(cwd); mkdirSync(home);
  return { cwd, home, put: (dir, text, name = 'baton.toml') => { const path = join(dir, name); writeFileSync(path, text); return path; } };
}

test('discovery uses cwd, then home, then defaults; explicit path overrides both', t => {
  const f = fixture(t);
  assert.deepEqual(loadBatonConfig(undefined, f.cwd, f.home), { idle: 30, warn: { enabled: true }, interrupt: { enabled: true } });
  f.put(f.home, 'idle = 10');
  assert.equal(loadBatonConfig(undefined, f.cwd, f.home).idle, 10);
  f.put(f.cwd, 'idle = 20');
  assert.equal(loadBatonConfig(undefined, f.cwd, f.home).idle, 20);
  f.put(f.cwd, 'idle = 40', 'other.toml');
  assert.equal(loadBatonConfig('other.toml', f.cwd, f.home).idle, 40);
  assert.throws(() => loadBatonConfig('missing.toml', f.cwd, f.home));
});

test('paths are relative to config, thresholds are direct, and sections are independent', t => {
  const f = fixture(t);
  f.put(f.home, 'preamble-file = "context.md"\npass-file = "request.md"\n[warn]\npercent = 72\ntokens = 90000\n[interrupt]\npercent = 76\ntokens = 95000');
  const config = loadBatonConfig(undefined, f.cwd, f.home);
  assert.equal(config['preamble-file'], join(f.home, 'context.md'));
  assert.equal(config['pass-file'], join(f.home, 'request.md'));
  assert.deepEqual(config.warn, { enabled: true, percent: 72, tokens: 90000 });
  assert.deepEqual(config.interrupt, { enabled: true, percent: 76, tokens: 95000 });
  f.put(f.cwd, '[interrupt]\npercent = 90');
  assert.deepEqual(loadBatonConfig(undefined, f.cwd, f.home).warn, { enabled: true, percent: 72, tokens: 90000 });
});

test('content paths accept absolute, relative, and tilde forms', t => {
  const f = fixture(t);
  const absolute = join(f.cwd, 'absolute.md');
  f.put(f.home, `preamble-file = "~/context.md"\npass-file = ${JSON.stringify(absolute)}`);
  const config = loadBatonConfig(undefined, f.cwd, f.home);
  assert.equal(config['preamble-file'], join(f.home, 'context.md'));
  assert.equal(config['pass-file'], absolute);
  f.put(f.cwd, 'pass-file = "request.md"');
  assert.equal(loadBatonConfig(undefined, f.cwd, f.home)['pass-file'], join(f.cwd, 'request.md'));
  f.put(f.cwd, 'pass-file = "~"');
  assert.equal(loadBatonConfig(undefined, f.cwd, f.home)['pass-file'], f.home);
});

test('layers merge section keys, preserve path provenance, and permit disabling inherited limits', t => {
  const f = fixture(t);
  f.put(f.home, 'pass-file = "request.md"\n[warn]\npercent = 70\ntokens = 90000\n[interrupt]\npercent = 80');
  f.put(f.cwd, '[warn]\npercent = 75\n[interrupt]\nenabled = false');
  f.put(f.cwd, 'idle = 5\n[warn]\npercent = 85', 'override.toml');
  const config = loadBatonConfig('override.toml', f.cwd, f.home);
  assert.equal(config.idle, 5);
  assert.equal(config['pass-file'], join(f.home, 'request.md'));
  assert.deepEqual(config.warn, { enabled: true, percent: 85, tokens: 90000 });
  assert.deepEqual(config.interrupt, { enabled: false, percent: 80 });
  f.put(f.cwd, '[interrupt]\nenabled = true', 'override.toml');
  assert.equal(loadBatonConfig('override.toml', f.cwd, f.home).interrupt.enabled, true);
});

for (const text of ['[warn]\nenabled = "false"', 'idle = 0', 'idle = "30"', 'file = "x"', 'pass-file = ""', 'warn = 4', '[warn]\npercent = 101', '[warn]\ntokens = 2.5', '[warn]\nmargin-percent = 10', '[warn]\npercent = 80\n[interrupt]\npercent = 80', '[warn]\ntokens = 100\n[interrupt]\ntokens = 90', 'invalid = [']) {
  test(`invalid config fails closed: ${text}`, t => {
    const f = fixture(t);
    f.put(f.home, 'idle = 10');
    f.put(f.cwd, text);
    assert.throws(() => loadBatonConfig(undefined, f.cwd, f.home));
  });
}
