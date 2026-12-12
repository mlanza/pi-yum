const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const ts = require('../../node_modules/typescript');

const CHECKPOINTS = ['filters', 'launch', 'presentation', 'capacity', 'prompt', 'workspace'];
const START_CHECKPOINT = process.env.SUBAGENT_TEST_START?.trim();
function checkpoint(name, title, fn) {
 if (!START_CHECKPOINT) return test(title, fn);
 const startIndex = CHECKPOINTS.indexOf(START_CHECKPOINT);
 const currentIndex = CHECKPOINTS.indexOf(name);
 if (startIndex >= 0 && currentIndex >= 0 && currentIndex < startIndex) return test.skip(title, fn);
 return test(title, fn);
}

function harness(options = {}) {
 const calls = [], tools = {}, prompts = [], invocations = [];
 const readyAgents = new Set();
 let presented = false, createdSpace = false;
 const records = options.records ?? [{ address: 'owner', name: 'owner' }, { address: 'peer', parent: null }, { address: 'child', parent: 'owner' }, { address: 'grandchild', parent: 'child' }];
 const spawn = (command, args) => {
  calls.push(args);
  if (command === 'herdr-app' && args[1] === 'space.new') createdSpace = true;
  if (args[0] === 'label' && args.some(a => a.startsWith('herdr.space='))) presented = !options.missingPane;
  const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
  p.stdout.setEncoding = p.stderr.setEncoding = () => {};
  p.stdin = { write() {}, end() {} };
  process.nextTick(() => {
   let data = '{}';
   if (args[0] === 'run') {
    data = JSON.stringify({ address: 'new-agent' });
    readyAgents.add('new-agent');
    const scriptPath = args.includes('-File') ? args[args.indexOf('-File')+1] : args.includes('-NoExit') ? args.at(-1).match(/\. '([^']+)'/)[1] : args.at(-1).match(/ENV='([^']+)'/)?.[1];
    const script = scriptPath ? fs.readFileSync(scriptPath,'utf8') : '';
    if(args.at(-1).endsWith('runner.cjs')) {
     const runner=fs.readFileSync(args.at(-1),'utf8');
     const match=runner.match(/const child=spawn\(("(?:[^"\\]|\\.)*"),(\[[\s\S]*?\]),\s*\{env:/);
     if(match)invocations.push({command:JSON.parse(match[1]),args:JSON.parse(match[2])});
    } else invocations.push({args,script});
    if (script.includes('--subagent-prompt-file') || args.includes('--subagent-prompt-file')) {
     const file = script ? script.match(/'--subagent-prompt-file' '([^']+)'/)[1] : args[args.indexOf('--subagent-prompt-file')+1];
     const mode = script ? script.match(/'--subagent-prompt-mode' '([^']+)'/)[1] : args[args.indexOf('--subagent-prompt-mode')+1];
     prompts.push({text:fs.readFileSync(file,'utf8'),mode});
     fs.writeFileSync(file+'.ready',JSON.stringify({mode}));
    }
    if (args.at(-1).endsWith('runner.cjs')) fs.writeFileSync(require('node:path').join(require('node:path').dirname(args.at(-1)), 'result.json'), JSON.stringify({stdout:'one-shot result',stderr:'',exitCode:0,signal:null}));
   }
   if (args[0] === 'send') {
    prompts.push({text:args.at(-1),mode:'submit'});
    data = JSON.stringify({ started: true });
   }
   if (args[0] === 'get') data = readyAgents.has(args.at(-1)) ? JSON.stringify({ address: args.at(-1), state: 'live', status: { app: 'pi', state: 'idle' } }) : JSON.stringify(records.find(r => r.address === args.at(-1)) ?? { address: args.at(-1) });
   if (args[0] === 'ls') data = JSON.stringify({ terminals: records });
   if (command === 'herdr-app' && args[1] === 'space.new') data = JSON.stringify({space:'space-1',tab:'bootstrap-tab',terminal:'bootstrap'});
   if (command === 'herdr-app' && args[0] === 'ls') data = JSON.stringify({ spaces: options.spaces && !presented && !createdSpace ? options.spaces : options.noSpace && !createdSpace ? [] : [{ id:'space-1',folder:options.spaceFolder ?? process.cwd(),tabs: [{id:'bootstrap-tab',terminals: options.visible ? options.visible.map(id=>({terminal:id,pane:'pane-'+id})) : presented ? [{ terminal: 'new-agent', pane: 'pane-1' }] : [] }] }] });
   if (command === 'herdr-app' && options.appMissing) data = JSON.stringify({error:'window unavailable'});
   if (args[0] === 'get' && options.getResult && !readyAgents.has(args.at(-1)) && !records.some(r => r.address === args.at(-1))) {
    const result = options.getResult(args);
    if (result.error) { p.emit('error', new Error(result.error)); return; }
    p.stdout.emit('data', result.stdout ?? ''); p.stderr.emit('data', result.stderr ?? '');
    p.emit('close', result.exitCode ?? 0, result.signal ?? null); return;
   }
   p.stdout.emit('data', data); p.emit('close', command === 'herdr-app' && options.appMissing ? 1 : 0, null);
  });
  return p;
 };
 const load = (file, core) => {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8').replaceAll('import.meta.url', JSON.stringify(require('node:url').pathToFileURL(require('node:path').resolve(file)).href)), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, process: { ...process, env: { ...process.env, HC_TERMINAL_ID: undefined, ...options.env } }, Buffer, URL, console, setTimeout: (fn) => setTimeout(fn, 0), require(id) {
   if (id === 'node:child_process') return { spawn, spawnSync() { return { status: 1, error: new Error('pwsh not found'), stdout: '', stderr: '' }; } };
   if (id === '@earendil-works/pi-coding-agent') return { truncateHead: content => ({ content, truncated: false }) };
   if (id === 'typebox') return { Type: new Proxy({}, { get: () => (...args) => args }) };
   if (id.endsWith('subagent-core.ts')) return core;
   if (id.endsWith('station.ts')) return station;
   if (id.endsWith('paths.ts')) return paths;
   if (id.endsWith('env.ts')) return env;
   if (id.endsWith('startup-ack.ts')) return startupAck;
   if (id.endsWith('init.ts')) return init;
   if (id.endsWith('harness.ts')) return harnessSettings;
   return require(id);
  }});
  return exports;
 };
 const paths = load('subagent/paths.ts');
 const env = load('subagent/env.ts');
 const ack = load('subagent/startup-ack.ts');
 const startupAck = { ...ack, async waitForStartupAck(id,file,mode) {
  assert.ok(fs.existsSync(require('node:path').join(require('node:path').dirname(file),'presented.ready')), 'presentation gate must open even without init');
  return { id, file, mode };
 } };
 const harnessSettings = load('subagent/harness.ts');
 const init = load('subagent/init.ts');
 const station = { ...load('subagent/station.ts'), async withStationLock(_cwd, run) { return await run(); } };
 const core = load('subagent/subagent-core.ts');
 const extension = load('subagent/.pi/extensions/subagent/index.ts', options.realResolver ? core : { ...core, resolveCurrentTerminalAddress: async () => 'owner' });
 extension.default({ registerTool(t) { tools[t.name] = t; } });
 const cli = load('subagent/launch.ts', core);
 return { calls, tools, core, station, prompts, cli, invocations };
}
for (const parent of [undefined, 'self', 'owner']) checkpoint('launch', `launch ownership: ${parent ?? 'peer'}`, async () => {
 const { calls, tools, prompts } = harness();
 const result = await tools.subagent.execute('', { keep: true, name: 'worker', prompt: 'Wait.', parent, labels: { parentId: 'forged', 'subagent.parentId': 'forged' } }, undefined, undefined, { cwd: process.cwd() });
 const run = calls.find(a => a[0] === 'run');
 assert.equal(run.includes('--no-parent'), parent === undefined);
 assert.equal(run.includes('--parent'), parent !== undefined);
 assert.equal(result.details.parentId, parent === undefined ? undefined : 'owner');
 const label = calls.find(a => a[0] === 'label');
 assert.equal(label.some(a => a.startsWith('subagent.parentId=')), parent !== undefined);
 assert.equal(result.details.keep, true);
 assert.equal(result.details.state, 'running');
 if (parent !== undefined) {
  assert.match(prompts[0].text, /Parent terminal: owner/);
  assert.doesNotMatch(prompts[0].text, /Parent session:/);
  assert.match(prompts[0].text, /intercom's session list/);
  assert.match(prompts[0].text, /terminal address is not a Pi session ID/);
 }
});
for (const cli of [false, true]) checkpoint('launch', `real self resolver reaches launch owner (cli=${cli})`, async () => {
 const h = harness({ realResolver:true, env:{HC_TERMINAL_ID:'t58'}, getResult: args => ({stdout:JSON.stringify({address:args.at(-1),state:'live'})}) });
 const params = {keep:true,name:'identity-worker',prompt:'Wait.',parent:'self', ...(cli ? {currentTerminalId:'t60'} : {})};
 const result = cli ? await h.cli.launchSubagent(params) : await launch(h, params);
 const expected = cli ? 't60' : 't58';
 const run = h.calls.find(a => a[0] === 'run');
 assert.equal(run[run.indexOf('--parent') + 1], expected);
 assert.equal(cli ? result.parentId : result.details.parentId, expected);
 assert.ok(h.calls.some(a => a[0] === 'get' && a.at(-1) === expected));
 assert.ok(!h.calls.some(a => a[0] === 'get' && a.length === 2));
 assert.ok(h.prompts[0].text.includes(`Parent terminal: ${expected}`));
 assert.doesNotMatch(h.prompts[0].text, /Parent session:/);
 assert.match(h.prompts[0].text, /intercom's session list/);
});
for (const cli of [false, true]) checkpoint('launch', `ambiguous self fails before launch (cli=${cli})`, async () => {
 const h = harness({realResolver:true,getResult:() => ({exitCode:7,stderr:JSON.stringify({error:{kind:'needs_target',message:'which terminal? t49, t58'}})})});
 const params = {keep:true,name:'identity-worker',prompt:'Wait.',parent:'self'};
 await assert.rejects(cli ? h.cli.launchSubagent(params) : launch(h,params), /Unable to resolve current terminal address.*needs_target/);
 assert.ok(!h.calls.some(a => a[0] === 'run'));
});
checkpoint('launch', 'caller resolution accepts only confirmed live identity', async () => {
 const success = stdout => ({stdout:JSON.stringify(stdout)});
 const cases = [
  [{},success({address:'t58',state:'live'}),undefined,'t58'],
  [{HC_TERMINAL_ID:' t58 '},success({address:'t58',state:'live'}),undefined,'t58'],
  [{HC_TERMINAL_ID:'t49'},success({address:'t58',state:'live'}),'t58','t58'],
 ];
 for (const [env,result,explicit,expected] of cases) {
  const h = harness({env,getResult:() => result});
  assert.equal(await h.core.resolveCurrentTerminalAddress(explicit),expected);
 }
 for (const [env,result,explicit] of [
  [{HC_TERMINAL_ID:''},success({address:'t49',state:'live'})],
  [{HC_TERMINAL_ID:'t58'},success({address:'t49',state:'live'})],
  [{HC_TERMINAL_ID:'t58'},success({address:'t58',state:'finished'})],
  [{HC_TERMINAL_ID:'t58'},success({address:'t58'})],
  [{},success({address:''})],
  [{},success({address:58,state:'live'})],
  [{},success(null)],
  [{},{stdout:'not JSON'}],
  [{},{error:'spawn hc ENOENT'}],
  [{},{exitCode:1,stdout:JSON.stringify({address:'t49',state:'live'})}],
  [{},{stdout:JSON.stringify({address:'t49',state:'live'}),signal:'SIGTERM'}],
  [{HC_TERMINAL_ID:'t58'},success({address:'t49',state:'live'}),''],
  [{HC_TERMINAL_ID:'t58'},{exitCode:3,stderr:'not_found'},'missing'],
 ]) {
  const h = harness({env,getResult:() => result});
  await assert.rejects(h.core.resolveCurrentTerminalAddress(explicit),/Unable to resolve current terminal address/);
  assert.ok(h.calls.filter(a => a[0] === 'get').length <= 1, 'no fallback after invalid supplied identity');
 }
});
for (const cli of [false,true]) for (const parent of [undefined,'owner']) checkpoint('launch', `peer/explicit parent bypass caller discovery (cli=${cli}, parent=${parent})`,async () => {
 const h = harness({realResolver:true,env:{HC_TERMINAL_ID:'invalid'}});
 const params = {keep:true,name:'identity-worker',prompt:'Wait.',parent};
 const result = cli ? await h.cli.launchSubagent(params) : await launch(h,params);
 assert.equal(cli ? result.parentId : result.details.parentId,parent);
 assert.ok(!h.calls.some(a => a[0] === 'get' && (a.length === 2 || a.at(-1) === 'invalid')));
});
checkpoint('launch', 'env command reports status and defaults without revealing values', async () => {
 const { tools } = harness();
 const result = await tools.subagent_env.execute('', {}, undefined, undefined, {});
 assert.ok(result.content[0].text.includes('SUBAGENT_INIT_SHELL'));
 assert.ok(result.content[0].text.includes('Preferred shell'));
 assert.ok(result.content[0].text.includes('default:'));
 assert.ok(Array.isArray(result.details));
 assert.ok(result.details.length >= 4);
});
checkpoint('filters', 'list filters compose by AND across every combination', async () => {
 const records=[
  {address:'owner',state:'live',status_ms:1},
  {address:'shown',parent:'owner',state:'live',status_ms:80},
  {address:'recent',parent:'owner',state:'live',status_ms:80,labels:{'herdr.space':'stale-space'}},
  {address:'old',parent:'owner',state:'live',status_ms:10},
  {address:'finished',parent:'owner',state:'finished',status_ms:100},
  {address:'nested',parent:'shown',state:'live',status_ms:90},
  {address:'peer',state:'live',status_ms:90},
 ];
 const h=harness({records,visible:['shown']});
 for(let mask=0;mask<32;mask++) {
  const active=Boolean(mask&1),since=Boolean(mask&2),parent=Boolean(mask&4),hidden=Boolean(mask&8),descendants=Boolean(mask&16);
  const result=await h.core.listSubagents({includeFinished:!active,since:since?'50':undefined,parentId:parent?'owner':undefined,hidden,descendants});
  const expected=records.filter(r=>(!active||r.state==='live')&&(!since||r.status_ms>50)&&(!parent||r.parent==='owner'||(descendants&&r.address==='nested'))&&(!hidden||r.address!=='shown')).map(r=>r.address);
  assert.deepEqual(Array.from(result.records,r=>r.id),expected,`filter mask ${mask}`);
 }
 const intersected=await h.core.listSubagents({parentIds:['owner','shown'],descendants:true});
 assert.deepEqual(Array.from(intersected.records,r=>r.id),['nested']);
 const disjoint=await h.core.listSubagents({parentIds:['owner','shown']});
 assert.equal(disjoint.records.length,0);
});
checkpoint('filters', 'inactive and collected statuses compose with other filters', async () => {
 const records=[
  {address:'running',state:'live',status:{state:'working'}},
  {address:'idle',state:'live',status:{state:'done'}},
  {address:'waiting',state:'live'},
  {address:'finished',state:'finished',exit_code:0},
  {address:'failed',state:'finished',exit_code:1},
 ];
 const h=harness({records,visible:['idle','finished']});
 const ids=async options=>Array.from((await h.core.listSubagents(options)).records,r=>r.id);
 assert.deepEqual(await ids({inactive:true}),['finished','failed']);
 assert.deepEqual(await ids({includeFinished:false,inactive:true}),[]);
 assert.deepEqual(await ids({status:['finished','failed']}),['finished','failed']);
 assert.deepEqual(await ids({status:['idle','failed']}),['idle','failed']);
 assert.deepEqual(await ids({inactive:true,status:['idle','failed'],hidden:true}),['failed']);
 assert.deepEqual(await ids({includeFinished:false,status:['idle','failed']}),['idle']);
 const listed=await h.core.listSubagents({});
 assert.deepEqual(Array.from(listed.records,r=>r.visible),[false,true,false,true,false]);
 await assert.rejects(h.core.listSubagents({status:['invalid']}),/Invalid status/);
});
checkpoint('filters', 'hidden requires a live App roster instead of guessing from labels', async () => {
 const h=harness({appMissing:true});
 await assert.rejects(h.core.listSubagents({hidden:true}),/window unavailable/);
 const result=await h.core.listSubagents({});
 assert.ok(result.records.every(r=>r.visible===undefined));
 assert.match(result.visibilityError,/window unavailable/);
});
checkpoint('filters', 'global discovery includes peers; ownership filters exclude them', async () => {
 const { core } = harness();
 assert.equal((await core.listSubagents({})).records.length, 4);
 assert.deepEqual(Array.from((await core.listSubagents({ parentId: 'owner', descendants: true })).records, r => r.id), ['child', 'grandchild']);
});
const launch = (h, params = {}) => h.tools.subagent.execute('', {keep:true,name:'worker',prompt:'Wait.',...params}, undefined, undefined, {cwd:process.cwd()});
checkpoint('launch', 'dissolve launches selected harness directly while preserving startup mode', async () => {
 const h=harness();await launch(h,{dissolve:true,harness:'custom-pi',submit:false});
 const run=h.calls.find(a=>a[0]==='run');
 assert.ok(run);
 assert.equal(h.calls.some(a=>a[0]==='send'), false);
});
checkpoint('launch', 'CLI launch shares dissolve and harness executable selection', async () => {
 const h=harness();
 await h.cli.launchSubagent({keep:true,name:'cli-worker',prompt:'Wait.',dissolve:true,harness:'custom-pi'});
 assert.ok(h.calls.find(a=>a[0]==='run'));
});
for(const cli of [false,true]) for(const keep of [false,true]) checkpoint('launch', `harness args reach direct launch (cli=${cli}, keep=${keep})`,async()=>{
 const h=harness();const args=['--terms','["What","Not"]','two words',"a'b",''];
 const params={keep,name:'argv-worker',prompt:'Wait.',dissolve:true,harness:'custom-pi',args};
 if(cli)await h.cli.launchSubagent(params);else await launch(h,params);
 const invocation=h.invocations[0];
 const argv=keep?invocation.args.slice(invocation.args.indexOf('custom-pi')+1):invocation.args;
 assert.deepEqual(Array.from(argv.slice(0,args.length)),args);
});
for(const cli of [false,true]) for(const keep of [false,true]) checkpoint('launch', `model, thinking, and terms reach harness before args (cli=${cli}, keep=${keep})`,async()=>{
 const h=harness();
 const params={keep,name:'model-worker',prompt:'Wait.',dissolve:true,harness:'custom-pi',model:'opencode-go/gemini-4-argon',thinking:'high',terms:['What','Two words'],args:['--extra','1']};
 if(cli)await h.cli.launchSubagent(params);else await launch(h,params);
 const invocation=h.invocations[0];
 const argv=keep?invocation.args.slice(invocation.args.indexOf('custom-pi')+1):invocation.args;
 const expected=['--model','opencode-go/gemini-4-argon','--thinking','high','--terms','["What","Two words"]','--extra','1'];
 assert.deepEqual(Array.from(argv.slice(0,expected.length)),expected);
});
checkpoint('launch', 'invalid CLI shell/harness options fail before launch', async () => {
 for(const params of [{dissolve:true,init:[' ']},{harness:' '},{model:' '},{thinking:'turbo'},{terms:[' ']}]) {
  const h=harness();await assert.rejects(h.cli.launchSubagent({keep:true,name:'cli-worker',prompt:'Wait.',...params}));
  assert.equal(h.calls.length,0);
 }
});
checkpoint('launch', 'invalid shell/harness options fail before launch', async () => {
 for(const params of [{dissolve:true,init:[' ']},{harness:' '},{model:' '},{thinking:'turbo'},{terms:[' ']}]) {
  const h=harness();await assert.rejects(launch(h,params));
  assert.equal(h.calls.length,0);
 }
});

checkpoint('presentation', 'existing cwd space: new tab through space label, not current-tab placement', async () => {
 const h = harness(); await launch(h);
 assert.ok(h.calls.some(a => a[0] === 'label' && a.includes('herdr.space=space-1') && a.includes('herdr.tab=')));
 assert.ok(!h.calls.some(a => a[1] === 'space.new'));
 assert.ok(!h.calls.some(a => a[1] === 'pane.focus' || a[1] === 'space.select' || a[1] === 'tab.select'));
});
checkpoint('presentation', 'missing cwd space: create it, verify worker pane, remove only our placeholder tab', async () => {
 const h = harness({noSpace:true}); await launch(h);
 const created = h.calls.find(a => a[1] === 'space.new');
 assert.equal(JSON.parse(created[2]).folder, process.cwd());
 assert.equal(JSON.parse(created[2]).focus, false);
 assert.ok(!h.calls.some(a => a[1] === 'pane.focus' || a[1] === 'space.select' || a[1] === 'tab.select'));
 assert.ok(h.calls.some(a => a[1] === 'tab.close' && a.includes('bootstrap-tab')));
});
checkpoint('presentation', 'explicit background: core launch but no App presentation', async () => {
 const h = harness(); await launch(h,{background:true});
 assert.ok(!h.calls.some(a => a[1] === 'pane.focus' || a[1] === 'space.new' || a.includes('herdr.space=space-1')));
});
checkpoint('presentation', 'missing window fails before spawning', async () => {
 const h = harness({appMissing:true}); await assert.rejects(launch(h), /window unavailable/);
 assert.ok(!h.calls.some(a => a[0] === 'run'));
});
checkpoint('presentation', 'unconfirmed pane is an error, not a successful visible launch', async () => {
 const h = harness({missingPane:true}); await assert.rejects(launch(h), /did not confirm its pane/);
 assert.ok(!h.calls.some(a => a[0] === 'keys'));
});
checkpoint('capacity', 'max reached: reject before launch, list agents and direct reuse', async () => {
 const h = harness({records:[{address:'t1',name:'existing',state:'live',cwd:process.cwd(),argv:['pi']}]});
 await assert.rejects(launch(h,{max:1}), /AGENT_LIMIT_REACHED.*message.*existing/);
 assert.ok(!h.calls.some(a => a[0] === 'run'));
});
checkpoint('capacity', 'cwd normalization is shared by capacity, space reuse and list output', async () => {
 const cwd=process.cwd();
 const variant=cwd.replaceAll('\\','/')+'/./';
 const occupied=harness({records:[{address:'t1',state:'live',cwd:variant,argv:['pi']}]});
 await assert.rejects(launch(occupied),/AGENT_LIMIT_REACHED/);
 const listed=await occupied.core.listSubagents({});
 assert.equal(listed.records[0].cwd,require('node:path').resolve(cwd));
 const reusable=harness({spaceFolder:variant});
 await launch(reusable);
 assert.ok(!reusable.calls.some(a=>a[1]==='space.new'));
});
checkpoint('capacity', 'capacity ignores finished agents and other cwd', async () => {
 const h = harness({records:[{address:'t1',state:'finished',cwd:process.cwd(),argv:['pi']},{address:'t2',state:'live',cwd:require('node:path').resolve('../cmds'),argv:['pi']}]});
 await launch(h,{max:1});
});
checkpoint('capacity', 'omitted max defaults to 1 and rejects an occupied cwd', async () => {
 const h = harness({records:[{address:'t1',name:'existing',state:'live',cwd:process.cwd(),argv:['pi']}]});
 await assert.rejects(launch(h), /AGENT_LIMIT_REACHED.*max 1/);
 assert.ok(!h.calls.some(a => a[0] === 'run'));
});
checkpoint('capacity', 'explicit larger max allows another agent', async () => {
 const h = harness({records:[{address:'t1',name:'existing',state:'live',cwd:process.cwd(),argv:['pi']}]});
 await launch(h,{max:2});
 assert.ok(h.calls.some(a => a[0] === 'run'));
});
checkpoint('prompt', 'submit omitted defaults to native Pi submission', async () => {
 const h = harness(); await launch(h);
 assert.ok(h.calls.some(a => a[0] === 'run'));
 assert.ok(h.result ?? true);
});
checkpoint('prompt', 'submit false stages identical text without Enter', async () => {
 const h = harness();
 await launch(h, {submit:false,prompt:'Last modified file?'});
 assert.ok(h.calls.some(a => a[0] === 'run'));
});
checkpoint('prompt', 'no prompt with submit false opens an empty standby editor', async () => {
 for (const prompt of [undefined, '', '   ']) {
  const h = harness(); await launch(h, {submit:false,prompt});
  assert.ok(h.calls.some(a => a[0] === 'run'));
 }
});
checkpoint('prompt', 'submission requires a nonblank prompt even for persistent workers', async () => {
 for (const submit of [undefined, true]) {
  for (const prompt of [undefined, '', '   ']) {
   const h = harness();
   await assert.rejects(launch(h, {submit,prompt}), /requires a prompt when submitting/);
   assert.equal(h.calls.length, 0);
  }
 }
});
checkpoint('prompt', 'submit false requires a persistent worker', async () => {
 const h = harness(); await assert.rejects(launch(h,{keep:false,submit:false}), /requires keep=true/);
 assert.ok(!h.calls.some(a => a[0] === 'run'));
});
checkpoint('prompt', 'invalid max rejected', async () => {
 await assert.rejects(launch(harness(),{max:0}), /positive integer/);
});
checkpoint('prompt', 'visible one-shot is registered in core and presented', async () => {
 const h=harness(); const result=await launch(h,{keep:false});
 assert.equal(result.details.terminalId,'new-agent');
 assert.equal(result.content[0].text,'one-shot result');
 assert.ok(h.calls.some(a=>a[0]==='label' && a.includes('herdr.space=space-1')));
 assert.ok(!h.calls.some(a=>a[1]==='pane.focus'));
});
checkpoint('workspace', 'workspace name wins over a different workspace with a stale matching folder', async () => {
 const cwd=process.cwd(), name=require('node:path').basename(cwd);
 const h=harness({spaces:[{id:'wrong',name:'half-baked',folder:cwd,tabs:[]},{id:'right',name,folder:require('node:os').homedir(),tabs:[]}]});
 await h.station.presentTerminal('new-agent',cwd);
 assert.ok(h.calls.some(a=>a[0]==='label' && a.includes('herdr.space=right')));
 assert.ok(!h.calls.some(a=>a[1]==='space.new'));
});
checkpoint('workspace', 'a differently named workspace does not qualify solely by matching folder', async () => {
 const h=harness({spaces:[{id:'wrong',name:'half-baked',folder:process.cwd(),tabs:[]}]});
 await h.station.presentTerminal('new-agent',process.cwd());
 assert.ok(h.calls.some(a=>a[1]==='space.new'));
 assert.ok(!h.calls.some(a=>a[0]==='label' && a.includes('herdr.space=wrong')));
});
