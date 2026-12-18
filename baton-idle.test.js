import test from 'node:test';
import assert from 'node:assert/strict';
import { installIdleBaton } from './baton-idle.js';
import { loadBatonConfig } from './baton-config.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const fixtureDir = mkdtempSync(join(tmpdir(), 'baton-idle-test-'));
process.on('exit', () => rmSync(fixtureDir, { recursive: true, force: true }));
let fixtureId = 0;

function harness(flags = { 'baton-tokens': '60000' }, initialUsage = { tokens: 40000, percent: 4.4 }) {
  const config = join(fixtureDir, `${++fixtureId}.toml`);
  const percent = Number(flags['baton-percent']), tokens = Number(flags['baton-tokens']);
  writeFileSync(config, flags.toml ?? `idle = ${Number(flags['baton-idle'] ?? 30)}\n[warn]\n` +
    (percent ? `percent = ${percent * .9}\n` : '') + (tokens ? `tokens = ${tokens * .9}\n` : '') +
    '[interrupt]\n' + (percent ? `percent = ${percent * .95}\n` : '') + (tokens ? `tokens = ${tokens * .95}\n` : ''));
  const events = new Map(), timers = new Map(), sent = [], notices = [], messages = [], shortcuts = new Map(), entries = [];
  let id = 0, raw, busy = false, editor = '', usage = initialUsage;
  const ctx = {
    isIdle: () => !busy, hasPendingMessages: () => false,
    getContextUsage: () => usage,
    sessionManager: { getSessionId: () => 'test-session', getEntries: () => entries },
    abort() { busy = false; },
    ui: { notify: text => notices.push(text), getEditorText: () => editor,
      onTerminalInput: handler => { raw = handler; return () => { raw = undefined; }; } },
  };
  const idleBaton = installIdleBaton({
    registerFlag() {}, getFlag: name => name === 'baton-config' ? config : undefined,
    registerShortcut: (key, options) => shortcuts.set(key, options.handler),
    appendEntry: (customType, data) => entries.push({ type: 'custom', customType, data }),
    on: (name, handler) => events.set(name, handler),
    sendUserMessage: (...args) => sent.push(args),
    sendMessage: (...args) => messages.push(args),
  }, { config: loadBatonConfig(config, process.cwd(), fixtureDir), setTimer: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearTimer: id => timers.delete(id) });
  const emit = (name, event = {}) => events.get(name)?.(event, ctx);
  const tick = () => { const [key, timer] = timers.entries().next().value; timers.delete(key); timer.fn(); return timer.ms; };
  emit('session_start');
  return { emit, tick, timers, sent, notices, messages, ctx, disable: () => idleBaton.disable(ctx), enable: () => idleBaton.enable(ctx), raw: data => raw(data),
    shortcut: key => shortcuts.get(key)(ctx),
    set busy(value) { busy = value; }, set editor(value) { editor = value; }, set usage(value) { usage = value; } };
}

test('direct warn and interrupt thresholds have no implicit margin', () => {
  const h = harness({ toml: '[warn]\npercent = 72\n[interrupt]\npercent = 76' }, { percent: 72, tokens: 0 });
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  assert.equal(h.tick(), 30000);
  h.usage = { percent: 73, tokens: 0 };
  h.emit('agent_settled');
  assert.equal(h.tick(), 10000);
  assert.equal(h.sent.length, 1);
  h.usage = { percent: 77, tokens: 0 };
  h.emit('agent_settled');
  assert.equal(h.sent.length, 1);
});

test('interrupt-only config watches and stops without warning or passing', () => {
  const h = harness({ toml: '[interrupt]\ntokens = 1000' }, { tokens: 1001, percent: null });
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  assert.equal(h.timers.size, 0);
  assert.equal(h.sent.length, 0);
  assert.match(h.notices.at(-1), /hard stop reached/);
});

test('idle warning, visible completed summary, then command dispatch', () => {
  const h = harness();
  assert.equal(h.timers.size, 0);
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  h.usage = { tokens: 55000, percent: 55 };
  assert.equal(h.tick(), 30000);
  assert.equal(h.notices.length, 3);
  assert.equal(h.notices.at(-1), 'Passing baton in 10 seconds.  Press Esc to cancel, /baton:disable to disable.');
  assert.equal(h.tick(), 10000);
  assert.match(h.sent[0][0], /exactly one/);
  h.emit('message_end', { message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Summary' }] } });
  assert.equal(h.sent.length, 1);
  h.emit('agent_settled');
  assert.match(h.sent[1][0], /^\/baton -m submit Continue from this handoff\./);
  assert.deepEqual(h.sent[1][1], { expandPromptTemplates: true });
  assert.equal(h.timers.size, 0);
});

test('startup warning describes idle time and only configured triggers', () => {
  assert.equal(harness({}).notices.length, 0);
  const tokens = harness().notices[0];
  assert.equal(tokens, '⚠️ The baton will automatically pass context at > 54000 tokens after about 30 seconds of idleness.');
  const percent = harness({ 'baton-percent': '60', 'baton-idle': '5' }).notices[0];
  assert.equal(percent, '⚠️ The baton will automatically pass context at > 54% after about 5 seconds of idleness.');
  const both = harness({ 'baton-percent': '60', 'baton-tokens': '60000' }).notices[0];
  assert.equal(both, '⚠️ The baton will automatically pass context at > 54% or > 54000 tokens after about 30 seconds of idleness.');
});

test('warning posts one visible message naming the exceeded threshold', () => {
  const h = harness();
  const warnTokens = Number('60000') * .9; // harness writes warn tokens as 90% of the flag value
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  h.usage = { tokens: 57000, percent: 57 };
  assert.equal(h.tick(), 30000);
  assert.equal(h.messages.length, 1);
  assert.deepEqual(h.messages[0][0], {
    customType: 'baton-warning',
    display: true,
    content: `⚠️ Context warning: exceeded the ${warnTokens.toLocaleString('en-US')} tokens warn threshold.`,
  });
  assert.deepEqual(h.messages[0][1], { triggerTurn: false });
  // The same crossing does not announce twice.
  h.editor = 'typing';
  h.tick();
  h.editor = '';
  h.tick();
  assert.equal(h.messages.length, 1);
});

test('warning message names a percent threshold', () => {
  const h = harness({ 'baton-percent': '60' }, { percent: 40, tokens: 1000 });
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  h.usage = { percent: 55, tokens: 1000 };
  h.tick();
  assert.equal(h.messages[0][0].content, '⚠️ Context warning: exceeded the 54% warn threshold.');
});

test('warning message names both exceeded thresholds', () => {
  const h = harness({ 'baton-percent': '60', 'baton-tokens': '60000' }, { percent: 40, tokens: 40000 });
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  h.usage = { percent: 55, tokens: 55000 };
  h.tick();
  assert.equal(h.messages[0][0].content, '⚠️ Context warning: exceeded the 54% and 54,000 tokens warn threshold.');
});

test('interrupt margin skips the idle wait and starts the warning immediately', () => {
  const h = harness({ 'baton-percent': '60', 'baton-idle': '5' }, { percent: 55, tokens: 1000 });
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  assert.equal(h.timers.size, 1);
  assert.equal(h.tick(), 10000);
  assert.equal(h.notices.at(-1), 'Passing baton in 10 seconds.  Press Esc to cancel, /baton:disable to disable.');
});

test('hard stop disables automatic baton without persisting to a new session', () => {
  const h = harness({ 'baton-percent': '60', 'baton-idle': '5' }, { percent: 58, tokens: 1000 });
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  assert.equal(h.timers.size, 0);
  assert.equal(h.notices.at(-1), 'Automatic baton hard stop reached; automatic baton disabled for this session.');
  h.usage = { percent: 20, tokens: 1000 };
  h.emit('session_shutdown'); h.emit('session_start', { reason: 'reload' });
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  assert.equal(h.timers.size, 1);
});

test('Esc cancels countdown until human input, not extension input', () => {
  const h = harness();
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled'); h.tick();
  assert.equal(h.raw('\x1b'), undefined); assert.equal(h.timers.size, 0);
  assert.equal(h.notices.at(-1), 'Automatic baton cancelled.');
  const noticeCount = h.notices.length;
  h.emit('agent_settled', { aborted: true });
  assert.equal(h.notices.length, noticeCount);
  h.emit('input', { source: 'extension' }); h.emit('agent_settled');
  assert.equal(h.timers.size, 0);
  h.emit('input', { source: 'rpc' }); h.emit('agent_settled');
  assert.equal(h.timers.size, 1);
});

for (const stage of ['idle', 'warning', 'summary']) test(`disable command disables automatic baton during ${stage}`, () => {
  const h = harness();
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  if (stage !== 'idle') {
    h.usage = { tokens: 55000, percent: 55 };
    h.tick();
  }
  if (stage === 'summary') { h.tick(); h.busy = true; }
  h.disable();
  assert.equal(h.timers.size, 0);
  assert.equal(h.ctx.isIdle(), true);
  assert.match(h.notices.at(-1), /disabled for the remainder/);
  h.emit('message_end', { message: { role: 'assistant', stopReason: 'stop', content: 'Summary' } });
  const sentCount = h.sent.length;
  h.emit('agent_settled');
  assert.equal(h.sent.length, sentCount);
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  assert.equal(h.timers.size, 0);
  h.emit('session_shutdown'); h.emit('session_start', { reason: 'reload' });
  h.emit('input', { source: 'rpc' }); h.emit('agent_settled');
  assert.equal(h.timers.size, 0);
});

for (const stopReason of ['aborted', 'error', 'length']) test(`no replacement after ${stopReason} summary`, () => {
  const h = harness();
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  h.usage = { tokens: 55000, percent: 55 };
  h.tick(); h.tick();
  h.emit('message_end', { message: { role: 'assistant', stopReason, content: 'partial' } });
  h.emit('agent_settled', { aborted: stopReason === 'aborted' });
  assert.equal(h.sent.length, 1); assert.equal(h.timers.size, 0);
});

test('no thresholds means no watching; percent works independently', () => {
  const disabled = harness({});
  disabled.emit('input', { source: 'interactive' }); disabled.emit('agent_settled');
  assert.equal(disabled.timers.size, 0);
  const enabled = harness({ 'baton-percent': '6', 'baton-idle': '2' }, { percent: 5.0, tokens: 50000 });
  enabled.emit('input', { source: 'interactive' }); enabled.emit('agent_settled');
  enabled.usage = { percent: 5.6, tokens: 50000 };
  assert.equal(enabled.tick(), 2000); assert.equal(enabled.notices.length, 3);
});

test('Space outside countdown passes through and does not disable watching', () => {
  const h = harness();
  assert.equal(h.raw(' '), undefined);
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  assert.equal(h.raw(' '), undefined);
  assert.equal(h.timers.size, 1);
});

test('disable during ordinary work does not abort it', () => {
  const h = harness();
  h.busy = true;
  h.disable();
  assert.equal(h.ctx.isIdle(), false); // The extension leaves ordinary abort to Pi.
  assert.match(h.notices.at(-1), /disabled for the remainder/);
  h.busy = false;
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  assert.equal(h.timers.size, 0);
});

test('/baton:enable re-enables automatic baton for the current session', () => {
  const h = harness({ 'baton-percent': '60', 'baton-idle': '5' });
  h.disable();
  assert.match(h.notices.at(-1), /disabled for the remainder/);
  h.enable();
  assert.match(h.notices.at(-1), /enabled for the remainder/);
  h.emit('session_shutdown'); h.emit('session_start', { reason: 'reload' });
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  assert.equal(h.timers.size, 1);
});

test('/baton:enable does nothing when no triggers exist', () => {
  const h = harness({});
  h.enable();
  assert.equal(h.notices.length, 0);
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  assert.equal(h.timers.size, 0);
});

test('shutdown clears timer and typing cancels warning', () => {
  const h = harness();
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  h.usage = { tokens: 55000, percent: 55 };
  h.tick();
  h.raw('x'); assert.equal(h.timers.size, 0);
  h.emit('input', { source: 'interactive' }); h.emit('agent_settled');
  h.emit('session_shutdown'); assert.equal(h.timers.size, 0);
});
