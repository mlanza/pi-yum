import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const fixtureDir = mkdtempSync(join(tmpdir(), 'baton-test-'));
process.on('exit', () => rmSync(fixtureDir, { recursive: true, force: true }));
let fixtureId = 0;
// Pi supplies typebox at runtime. Stub only schema constructors for these
// lifecycle tests so they also run outside the harness without host packages.
const source = (await readFile(new URL('./baton.js', import.meta.url), 'utf8'))
  .replace('"./baton-idle.js"', JSON.stringify(new URL('./baton-idle.js', import.meta.url).href))
  .replace('"./baton-config.js"', JSON.stringify(new URL('./baton-config.js', import.meta.url).href))
  .replace('import { Type } from "typebox";',
    'const Type = { Object: x => x, Optional: x => x, Boolean: x => x, String: x => x };');
const { default: extension } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

function harness(flags = {}) {
  if (flags['baton-file'] || flags['baton-pass-file']) {
    const path = join(fixtureDir, `${++fixtureId}.toml`);
    writeFileSync(path, Object.entries(flags).map(([key, value]) => `${key === 'baton-file' ? 'preamble-file' : 'pass-file'} = ${JSON.stringify(valueURL(value))}`).join('\n'));
    flags = { 'baton-config': path };
  }
  const commands = new Map(), events = new Map(), tools = new Map(), sent = [];
  let tool, editor, kickoff, parent, staged, stageOptions;
  const banners = [];
  extension({
    registerFlag() {},
    appendEntry() {},
    registerShortcut() {},
    getFlag: name => flags[name],
    registerCommand: (name, command) => commands.set(name, command),
    registerTool: value => { tools.set(value.name, value); if (value.name === 'baton') tool = value; },
    on: (name, handler) => events.set(name, handler),
    sendUserMessage: (...args) => sent.push(args),
    sendMessage: (...args) => banners.push(args),
  });
  const ctx = {
    cwd: process.cwd(),
    sessionManager: {
      getBranch: () => [
        { type: 'message', message: { role: 'assistant', content: 'Handoff summary' } },
        { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall' }] } },
      ],
      getSessionFile: () => 'old-session.jsonl',
      getSessionId: () => 'test-session',
    },
    ui: { notify() {} },
    waitForIdle: async () => {},
    newSession: async options => {
      parent = options.parentSession;
      await options.withSession({
        sendMessage: async (message, options) => { staged = message.content; stageOptions = options; assert.equal(message.display, true); },
        sendUserMessage: async text => { kickoff = text; },
        ui: { setEditorText: text => { editor = text; }, notify() {} },
      });
      return { cancelled: false };
    },
  };
  return { commands, events, tools, sent, banners, ctx, get tool() { return tool; },
    get staged() { return staged; }, get stageOptions() { return stageOptions; }, get editor() { return editor; }, get kickoff() { return kickoff; }, get parent() { return parent; } };
}

function valueURL(value) { return resolve(process.cwd(), value); }

for (const [params, submit] of [
  [{}, true], [{ addendum: 'Continue' }, true],
  [{ addendum: 'Continue', mode: 'edit' }, false], [{ mode: 'submit' }, true],
]) {
  test(`tool handoff ${JSON.stringify(params)}`, async () => {
    const h = harness();
    const result = await h.tool.execute('id', params, undefined, undefined, h.ctx);
    assert.equal(result.terminate, true);
    assert.equal(h.sent.length, 0);
    h.events.get('agent_settled')({ aborted: false });
    assert.equal(h.sent.length, 1);
    const [command, options] = h.sent[0];
    assert.deepEqual(options, { expandPromptTemplates: true });
    await h.commands.get('baton').handler(command.slice('/baton '.length), h.ctx);
    assert.equal(h.parent, 'old-session.jsonl');
    const text = submit ? h.kickoff : h.editor;
    assert.match(text, /Handoff summary/);
    if (params.addendum) assert.match(text, /Continue/);
    assert.equal(submit ? h.editor : h.kickoff, undefined);
    h.events.get('agent_settled')({ aborted: false });
    assert.equal(h.sent.length, 1);
  });
}

for (const args of ['-m edit', '-m submit']) test(`baton-file prepends contents (${args || 'editable'})`, async () => {
  const file = fileURLToPath(new URL('./baton-idle.md', import.meta.url));
  const contents = await readFile(file, 'utf8');
  const h = harness({ 'baton-file': file });
  await h.commands.get('baton').handler(args, h.ctx);
  assert.equal(h.editor ?? h.kickoff,
    contents.trimEnd() + '\n\n[Carrying forward from previous session]\n\nHandoff summary');
});

test('unreadable baton-file prevents session replacement', async () => {
  const h = harness({ 'baton-file': './missing-baton-file.md' });
  await h.commands.get('baton').handler('-m submit', h.ctx);
  assert.equal(h.parent, undefined);
});

test('/baton:disable does not replace session and clears pending handoff', async () => {
  const h = harness();
  await h.tool.execute('id', {}, undefined, undefined, h.ctx);
  await h.commands.get('baton:disable').handler('', h.ctx);
  h.events.get('agent_settled')({ aborted: false });
  assert.equal(h.sent.length, 0);
  assert.equal(h.parent, undefined);
  assert.equal(h.editor, undefined);
  assert.equal(h.kickoff, undefined);
});

test('/baton:enable is registered', async () => {
  const h = harness();
  assert.ok(h.commands.has('baton:enable'));
  await h.commands.get('baton:enable').handler('', h.ctx);
});

test('aborted run cancels pending handoff', async () => {
  const h = harness();
  await h.tool.execute('id', {}, undefined, undefined, h.ctx);
  h.events.get('agent_settled')({ aborted: true });
  h.events.get('agent_settled')({ aborted: false });
  assert.equal(h.sent.length, 0);
});

for (const [args, mode] of [['', 'stage'], ['Continue', 'stage'], ['--mode stage Continue', 'stage'], ['-m stage Continue', 'stage']]) {
  test(`quiet stage: ${args}`, async () => {
    const h = harness();
    await h.commands.get('baton').handler(args, h.ctx);
    assert.match(h.staged, /Handoff summary/);
    assert.deepEqual(h.stageOptions, { triggerTurn: false });
    assert.equal(h.editor, undefined);
    assert.equal(h.kickoff, undefined);
  });
}

for (const args of ['--mode invalid', '-m invalid', '--mode', '-m', '--submit', '--no-submit', '--mode=stage']) {
  test(`reject invalid arguments: ${args}`, async () => {
    const h = harness();
    let notified = false;
    h.ctx.ui.notify = message => { notified = true; assert.match(message, /Usage:/); };
    h.ctx.waitForIdle = () => assert.fail('Validate before waiting or replacing');
    await h.commands.get('baton').handler(args, h.ctx);
    assert.equal(notified, true);
    assert.equal(h.parent, undefined);
  });
}

test('invalid tool mode does not schedule handoff', async () => {
  const h = harness();
  const result = await h.tool.execute('id', { mode: 'invalid' }, undefined, undefined, h.ctx);
  assert.equal(result.isError, true);
  h.events.get('agent_settled')({ aborted: false });
  assert.equal(h.sent.length, 0);
});

for (const mode of ['stage', 'edit', 'submit']) {
  test(`long multiline addendum preserved: ${mode}`, async () => {
    const h = harness();
    const addendum = 'A'.repeat(2000) + '\nSecond line.';
    await h.tool.execute('id', { mode, addendum }, undefined, undefined, h.ctx);
    h.events.get('agent_settled')({ aborted: false });
    await h.commands.get('baton').handler(h.sent[0][0].slice('/baton '.length), h.ctx);
    assert.ok((h.staged ?? h.editor ?? h.kickoff).endsWith(addendum));
    if (mode === 'stage') assert.deepEqual(h.stageOptions, { triggerTurn: false });
  });
}

for (const mode of ['stage', 'edit', 'submit']) test(`pass prepares then delivers ${mode}`, async () => {
  const h = harness();
  await h.commands.get('baton').handler(`pass -m ${mode} Next direction`, h.ctx);
  assert.equal(h.parent, undefined);
  assert.equal(h.sent.length, 0);
  assert.deepEqual(h.banners[0], [{ customType: 'baton', content: "Please summarize what's happened, what's been learned, and what still remains so that a fresh agent has enough of the important context to continue the work.", display: true }, { triggerTurn: true }]);
  const message = { role: 'assistant', content: 'Prepared status and direction', stopReason: 'stop' };
  h.ctx.sessionManager.getBranch = () => [{ type: 'message', message }];
  h.events.get('message_end')({ message });
  h.events.get('agent_settled')({ aborted: false }, h.ctx);
  assert.equal(h.sent.length, 1);
  await h.commands.get('baton').handler(h.sent[0][0].slice('/baton '.length), h.ctx);
  assert.match(h.staged ?? h.editor ?? h.kickoff, /Prepared status and direction/);
  assert.match(h.staged ?? h.editor ?? h.kickoff, /Next direction/);
  assert.equal(mode === 'stage', h.staged !== undefined);
  assert.equal(mode === 'edit', h.editor !== undefined);
  assert.equal(mode === 'submit', h.kickoff !== undefined);
  h.events.get('agent_settled')({ aborted: false }, h.ctx);
  assert.equal(h.sent.length, 1);
});

test('pass defaults to stage and rereads its relative request file', async () => {
  const h = harness({ 'baton-pass-file': 'baton.md' });
  await h.commands.get('baton').handler('pass', h.ctx);
  assert.equal(h.banners[0][0].content, (await readFile('baton.md', 'utf8')).trim());
  h.events.get('message_end')({ message: { role: 'assistant', content: 'Summary', stopReason: 'stop' } });
  h.events.get('agent_settled')({ aborted: false }, h.ctx);
  assert.equal(h.sent[0][0], '/baton -m stage');
});

for (const failure of ['aborted', 'error', 'length', 'empty', 'missing', 'tool', 'input', 'shutdown', 'tree', 'pending']) test(`pass cancels on ${failure}`, async () => {
  const h = harness();
  await h.commands.get('baton').handler('pass', h.ctx);
  if (failure !== 'missing') h.events.get('message_end')({ message: { role: 'assistant', content: failure === 'empty' ? '' : 'Summary', stopReason: ['error', 'length'].includes(failure) ? failure : 'stop' } });
  if (failure === 'tool') assert.equal(h.events.get('tool_call')({}).block, true);
  if (failure === 'input') h.events.get('input')({ source: 'interactive' });
  if (failure === 'shutdown') h.events.get('session_shutdown')({});
  if (failure === 'tree') h.events.get('session_tree')({});
  if (failure === 'pending') h.ctx.hasPendingMessages = () => true;
  h.events.get('agent_settled')({ aborted: failure === 'aborted' }, h.ctx);
  assert.equal(h.sent.length, 0);
  assert.equal(h.parent, undefined);
});

test('invalid pass mode and unreadable override never trigger preparation', async () => {
  for (const [flags, args] of [[{}, 'pass -m invalid'], [{ 'baton-pass-file': 'missing-pass-file' }, 'pass']]) {
    const h = harness(flags);
    await h.commands.get('baton').handler(args, h.ctx);
    assert.equal(h.banners.length, 0);
    assert.equal(h.parent, undefined);
  }
});

test('duplicate pass does not wait or start another preparation', async () => {
  const h = harness();
  await h.commands.get('baton').handler('pass', h.ctx);
  h.ctx.waitForIdle = () => { throw new Error('must not wait'); };
  await h.commands.get('baton').handler('pass', h.ctx);
  assert.equal(h.banners.length, 1);
});

for (const [args, submit] of [['-m edit', false], ['-m submit Continue', true], ['--mode edit Continue', false], ['--mode submit', true]]) {
  test(`slash command ${args}`, async () => {
    const h = harness();
    await h.commands.get('baton').handler(args, h.ctx);
    assert.match(submit ? h.kickoff : h.editor, /Handoff summary/);
    assert.equal(submit ? h.editor : h.kickoff, undefined);
  });
}
