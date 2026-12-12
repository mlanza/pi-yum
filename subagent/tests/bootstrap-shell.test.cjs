const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../../node_modules/typescript');

function loadInitModule({ platform = process.platform, env = {} } = {}) {
 const source = fs.readFileSync('subagent/init.ts', 'utf8');
 const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
 }).outputText;
 const exportsObject = {};
 const processShim = { ...process, platform, env: { ...process.env, ...env } };
 vm.runInNewContext(code, {
  exports: exportsObject,
  process: processShim,
  require(id) {
   if (id === './harness.ts') return { validateShellOptions() {} };
   return require(id);
  },
 });
 return exportsObject;
}

function readScript(file) {
 return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

test('mac prefers zsh and interactive mode hands back to zsh interactively', async () => {
 const { resolveInitShell, withInit } = loadInitModule({ platform: 'darwin', env: { SHELL: '/bin/zsh' } });
 assert.equal(resolveInitShell(), 'zsh');
 const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-init-shell-'));
 try {
  const invocation = await withInit({ command: 'pi', args: ['-p'] }, [], folder, { keep: true });
  assert.equal(invocation.command, 'zsh');
  const script = readScript(invocation.args[0]);
  assert.match(script, /exec 'zsh' -i|exec zsh -i/);
  assert.match(script, /unset ENV/);
 } finally {
  fs.rmSync(folder, { recursive: true, force: true });
 }
});

test('shell override can force sh on mac', async () => {
 const { resolveInitShell, withInit } = loadInitModule({ platform: 'darwin', env: { SHELL: '/bin/zsh', SUBAGENT_INIT_SHELL: 'sh' } });
 assert.equal(resolveInitShell(), 'sh');
 const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-init-shell-'));
 try {
  const invocation = await withInit({ command: 'pi', args: ['-p'] }, [], folder, { keep: true });
  assert.equal(invocation.command, 'sh');
  const script = readScript(invocation.args[0]);
  assert.match(script, /exec 'sh' -i|exec sh -i/);
 } finally {
  fs.rmSync(folder, { recursive: true, force: true });
 }
});

test('presentation gate still blocks startup before Pi', async () => {
 const { withInit } = loadInitModule({ platform: 'darwin', env: { SHELL: '/bin/zsh' } });
 const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-init-shell-'));
 try {
  const gateFile = path.join(folder, 'presented.ready');
  const invocation = await withInit({ command: 'pi', args: ['-p'] }, [], folder, { keep: true, gateFile });
  const script = readScript(invocation.args[0]);
  assert.match(script, /while \[ ! -f/);
  assert.match(script, /gate_attempt=0/);
  assert.match(script, /Timed out waiting for terminal presentation/);
 } finally {
  fs.rmSync(folder, { recursive: true, force: true });
 }
});
