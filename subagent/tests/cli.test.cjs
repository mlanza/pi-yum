const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync,spawnSync}=require('node:child_process');
const fs=require('node:fs');

for (const command of ['', 'list', 'agent', 'session', 'interrupt', 'kill', 'rm', 'show', 'hide', 'sweep', 'launch']) {
 test(`Deno CLI ${command || 'root'} help exits cleanly`,()=>{
  const output=execFileSync('deno',['run','--no-config','--no-lock','--allow-read','--allow-env','--allow-run','subagent/subagent.ts',...(command?[command]:[]),'--help'],{encoding:'utf8',timeout:30000});
  const plain=output.replace(/\x1b\[[0-9;]*m/g,'');
  assert.match(plain,/Usage:/);
  assert.ok(plain.includes(`subagent${command?' '+command:''}`));
  if(command==='list') {
   assert.match(plain,/--parent/);
   assert.match(plain,/--active\b/);
   assert.match(plain,/--hidden/);
   assert.match(plain,/--inactive/);
   assert.match(plain,/--status/);
   assert.doesNotMatch(plain,/--active-only/);
   assert.doesNotMatch(plain,/--reason/);
  }
  if(command==='session') {
   assert.match(plain,/--format/);
   assert.match(plain,/messages/);
   assert.doesNotMatch(plain,/--parent/);
  }
 });
}
for (const args of [
 ['launch'], ['launch','--keep','--max','0'], ['launch','--submit','false','--prompt','test'], ['launch','--keep','--name','bad name'], ['unknown'], ['list','--bogus'], ['list','--active-only'], ['list','--status','bogus'], ['list','extra'], ['kill'], ['rm'], ['interrupt'], ['show'], ['hide'],
 ['session','t1'], ['session','t1','--head','nope'], ['session','t1','--head','1.5'],
 ['session','t1','--head','-1'], ['session','t1','--tail','-1'],
 ['session','t1','--tail','1','--format','bogus'],
]) test(`Cliffy rejects invalid CLI input: ${args.join(' ')}`,()=>{
 const result=spawnSync('deno',['run','--no-config','--no-lock','--allow-read','--allow-env','subagent/subagent.ts',...args],{encoding:'utf8',timeout:30000});
 assert.ok([1,2].includes(result.status),`expected a CLI error exit code, received ${result.status}`);
 assert.ok(result.stderr.trim());
 assert.doesNotMatch(result.stderr,/Requires run access/,'invalid input must fail before invoking the core');
});
test('Cliffy accepts all list flags together',()=>{
 const result=spawnSync('deno',['run','--no-config','--no-lock','--allow-read','--allow-env','subagent/subagent.ts','list','--parent=self','--self','--active','--hidden','--descendants','--since','50'],{encoding:'utf8',timeout:30000});
 // No run permission: reaching this error proves parsing accepted the combination,
 // while ensuring this parser test cannot start any external terminal command.
 assert.equal(result.status,1);
 assert.match(result.stderr,/Requires run access/);
});
test('CLI collects repeatable argv including flag-like values and empty strings',()=>{
 const result=spawnSync('deno',['run','--no-config','--no-lock','--allow-read','--allow-env','--allow-write','subagent/subagent.ts','launch','--keep','--prompt','Wait.','--arg=--terms','--arg=["What","Not"]','--arg=two words','--arg=','--dissolve','--harness','custom-pi'],{encoding:'utf8',timeout:30000});
 assert.equal(result.status,1);
 assert.match(result.stderr,/Requires run access/,'parsed argv must reach launch rather than fail option parsing');
});
test('shared launcher permits native home lookup for presentation and display paths',()=>{
 const source=fs.readFileSync('subagent/bin/subagent','utf8');
 const flags=source.match(/exec deno run (.*?) "\$script_dir\/subagent\.ts"/)[1].split(/\s+/);
 assert.ok(flags.includes('--allow-sys=homedir'));
 const pathsUrl=require('node:url').pathToFileURL(require('node:path').resolve('subagent/paths.ts')).href;
 const env={...process.env};delete env.HOME;
 const result=spawnSync('deno',['run',...flags,'-'],{encoding:'utf8',timeout:30000,env,input:`import os from 'node:os';import {displayCwd} from ${JSON.stringify(pathsUrl)}; console.log(displayCwd(os.homedir()));`});
 assert.equal(result.status,0,result.stderr);
 assert.equal(result.stdout.trim(),'~');
});
test('convenience commands use the shared Deno launcher',()=>{
 assert.match(fs.readFileSync('subagent/bin/subagent','utf8'),/exec deno run/);
 for(const command of ['list','agent','session','interrupt','kill','rm']) {
  const source=fs.readFileSync(`subagent/bin/subagent-${command}`,'utf8');
  assert.ok(source.includes(`exec "$script_dir/bin/subagent" ${command} "$@"`));
  assert.doesNotMatch(source,/\bbun\b/);
 }
});
