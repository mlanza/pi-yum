const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync,spawnSync}=require('node:child_process');
const fs=require('node:fs');

for (const command of ['', 'env', 'list', 'agent', 'session', 'interrupt', 'kill', 'rm', 'show', 'hide', 'launch', 'adopt']) {
 test(`Deno CLI ${command || 'root'} help exits cleanly`,()=>{
  const output=execFileSync('deno',['run','--no-config','--no-lock','--allow-read','--allow-env','--allow-run','subagent/subagent.ts',...(command?[command]:[]),'--agent','--help'],{encoding:'utf8',timeout:30000});
  const plain=output.replace(/\x1b\[[0-9;]*m/g,'');
  assert.match(plain,/Usage:/);
  assert.match(plain,/--agent/);
  if(command==='adopt') {
   assert.match(plain,/does\s+not launch, attach/);
   assert.match(plain,/--parent/);
   assert.match(plain,/--name/);
   assert.match(plain,/--label/);
  }
  assert.ok(plain.includes(`subagent${command?' '+command:''}`));
  if(command==='env') {
   assert.match(plain,/subagent env/);
   assert.match(plain,/Show the subagent environment knobs/);
  }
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
  if(command==='launch') {
   assert.match(plain,/--model/);
   assert.match(plain,/--thinking/);
   assert.match(plain,/--term/);
   assert.doesNotMatch(plain,/--max\b/);
   for (const flag of ['--dissolve','--background']) {
    const start=plain.search(new RegExp(`^\\s*${flag}\\b`,'m'));
    assert.ok(start>=0,`${flag} missing from launch help`);
    assert.match(plain.slice(start),/^[^\n]*\(Default: false\)|^[^\n]*\n[^\n]*\(Default: false\)/,`${flag} help must show (Default: false)`);
   }
   assert.match(plain,/--mode[^\n]*\(Default: "interactive"/);
   assert.match(plain,/--bootstrap/);
   assert.match(plain,/--tabname/);
   assert.doesNotMatch(plain,/--tid\b/);
   assert.doesNotMatch(plain,/--current-terminal-id\b/);
   assert.doesNotMatch(plain,/--parent[^\n]*\bor self\b/);
   assert.doesNotMatch(plain,/--dubbed\b/);
   assert.doesNotMatch(plain,/--keep\b/);
   assert.doesNotMatch(plain,/--init\b/);
   assert.doesNotMatch(plain,/--dissolve[^\n]*\(default false\)/,'--dissolve default must come from Cliffy, not prose');
  }
 });
}
for (const args of [
 ['sweep'], ['launch'], ['launch','--mode','interactive','--max','0'], ['launch','--mode','bogus','--prompt','test'], ['launch','--keep','--prompt','test'], ['launch','--dubbed','x','--prompt','test'], ['launch','--tid','x','--prompt','test'], ['launch','--init','echo hi','--prompt','test'], ['launch','--name','bad name'], ['launch','--thinking','bogus'], ['unknown'], ['list','--bogus'], ['list','--active-only'], ['list','--status','bogus'], ['list','extra'], ['kill'], ['rm'], ['interrupt'], ['show'], ['hide'], ['adopt'],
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
test('Cliffy accepts --submit false alone (interactive is the default)',()=>{
 const result=spawnSync('deno',['run','--no-config','--no-lock','--allow-read','--allow-env','subagent/subagent.ts','launch','--submit','false','--prompt','test'],{encoding:'utf8',timeout:30000});
 assert.equal(result.status,1);
 assert.match(result.stderr,/Requires (run|write) access/,'submit=false alone must pass validation and fail only at a permission boundary');
 assert.doesNotMatch(result.stderr,/submit=false requires/);
});
test('Cliffy rejects --submit false with --mode batch before any launch attempt',()=>{
 const result=spawnSync('deno',['run','--no-config','--no-lock','--allow-read','--allow-env','subagent/subagent.ts','launch','--submit','false','--mode','batch','--prompt','test'],{encoding:'utf8',timeout:30000});
 assert.ok([1,2].includes(result.status),`expected a CLI error exit code, received ${result.status}`);
 assert.match(result.stderr,/submit=false requires interactive mode/);
 assert.doesNotMatch(result.stderr,/Requires run access/,'mode validation must fail before invoking the core');
});
test('Cliffy rejects --parent self with guidance before any launch attempt',()=>{
 const result=spawnSync('deno',['run','--no-config','--no-lock','--allow-read','--allow-env','subagent/subagent.ts','launch','--parent','self','--prompt','test'],{encoding:'utf8',timeout:30000});
 assert.ok([1,2].includes(result.status),`expected a CLI error exit code, received ${result.status}`);
 assert.match(result.stderr,/parent 'self' is no longer supported; omit --parent for a peer or pass the caller's tid explicitly/);
 assert.doesNotMatch(result.stderr,/Requires (run|write) access/);
});
test('CLI env reports status, description, and default without values',()=>{
 const env={...process.env,SUBAGENT_INIT_SHELL:'zsh',SUBAGENT_PI_BINARY:'pi-bin'};
 const result=spawnSync('deno',['run','--no-config','--no-lock','--allow-read','--allow-env','subagent/subagent.ts','env','--json'],{encoding:'utf8',timeout:30000,env});
 assert.equal(result.status,0,result.stderr);
 const rows=JSON.parse(result.stdout);
 assert.equal(rows[0].name,'SUBAGENT_INIT_SHELL');
 assert.equal(rows[0].set,'yes');
 assert.match(rows[0].description,/Preferred shell/);
 assert.match(rows[0].defaultValue,/pwsh \| zsh \| bash \| sh/);
 assert.equal(rows[1].name,'SUBAGENT_PI_BINARY');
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
