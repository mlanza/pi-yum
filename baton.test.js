import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
// Pi supplies typebox at runtime. Stub only schema constructors for these
// lifecycle tests so they also run outside the harness without host packages.
const source = (await readFile(new URL('./baton.js', import.meta.url), 'utf8'))
  .replace('"./baton-idle.js"', JSON.stringify(new URL('./baton-idle.js', import.meta.url).href))
  .replace('import { Type } from "typebox";',
    'const Type = { Object: x => x, Optional: x => x, Boolean: x => x, String: x => x };');
const { default: extension } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

function harness(flags = {}) {
  const commands = new Map(), events = new Map(), tools = new Map(), sent = [];
  let tool, editor, kickoff, parent;
  extension({
    registerFlag() {},
    appendEntry() {},
    registerShortcut() {},
    getFlag: name => flags[name],
    registerCommand: (name, command) => commands.set(name, command),
    registerTool: value => { tools.set(value.name, value); if (value.name === 'baton') tool = value; },
    on: (name, handler) => events.set(name, handler),
    sendUserMessage: (...args) => sent.push(args),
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
        sendUserMessage: async text => { kickoff = text; },
        ui: { setEditorText: text => { editor = text; }, notify() {} },
      });
      return { cancelled: false };
    },
  };
  return { commands, events, tools, sent, ctx, get tool() { return tool; },
    get editor() { return editor; }, get kickoff() { return kickoff; }, get parent() { return parent; } };
}

for (const [params, submit] of [
  [{}, false], [{ addendum: 'Continue' }, true],
  [{ addendum: 'Continue', submit: false }, false], [{ submit: true }, true],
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

for (const args of ['', '--submit']) test(`baton-file prepends contents (${args || 'editable'})`, async () => {
  const file = fileURLToPath(new URL('./baton-idle.md', import.meta.url));
  const contents = await readFile(file, 'utf8');
  const h = harness({ 'baton-file': file });
  await h.commands.get('baton').handler(args, h.ctx);
  assert.equal(h.editor ?? h.kickoff,
    contents.trimEnd() + '\n\n[Carrying forward from previous session]\n\nHandoff summary');
});

test('unreadable baton-file prevents session replacement', async () => {
  const h = harness({ 'baton-file': './missing-baton-file.md' });
  await h.commands.get('baton').handler('--submit', h.ctx);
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

for (const [args, submit] of [['', false], ['Continue', true], ['--no-submit Continue', false], ['--submit', true]]) {
  test(`slash command ${args}`, async () => {
    const h = harness();
    await h.commands.get('baton').handler(args, h.ctx);
    assert.match(submit ? h.kickoff : h.editor, /Handoff summary/);
    assert.equal(submit ? h.editor : h.kickoff, undefined);
  });
}
