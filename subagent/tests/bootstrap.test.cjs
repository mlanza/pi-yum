const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const {spawnSync}=require('node:child_process');
const ts=require('../../node_modules/typescript');
const exportsObject={};
const code=ts.transpileModule(fs.readFileSync('subagent/init.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
const harnessExports={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('subagent/harness.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:harnessExports,process});
vm.runInNewContext(code,{exports:exportsObject,require:id=>id.endsWith('harness.ts')?harnessExports:require(id),process});
const {withInit,resolveInitShell,prependDubbed}=exportsObject;
const shell=resolveInitShell();
const isPwsh=shell==='pwsh';
const shellQuote=s=>"'"+s.replaceAll("'",isPwsh?"''":"'\\''")+"'";

test('tabname prepends one literal command without changing caller bootstrap',()=>{
 const init=['echo setup'];
 const names=['@Devon','Developer',"O'Brien",'$literal; "quoted"'];
 const result=prependDubbed(init,names);
 assert.equal(result[0],`dubbed ${names.map(shellQuote).join(' ')}`);
 assert.deepEqual(Array.from(result.slice(1)),init);
 assert.deepEqual(init,['echo setup']);
 assert.equal(prependDubbed(init,[]),init);
 assert.equal(prependDubbed(undefined,undefined),undefined);
 assert.throws(()=>prependDubbed(init,[' ']),/must not be blank/);
 assert.doesNotThrow(()=>harnessExports.validateShellOptions(true,result));
});

test('dissolve directly invokes Pi without setup',async()=>{
 const invocation={command:'custom-pi',args:['-p','task']};
 assert.equal(await withInit(invocation,[],os.tmpdir(),{dissolve:true}),invocation);
 await assert.rejects(withInit(invocation,[' '],os.tmpdir(),{dissolve:true}),/must not be blank/);
});
for(const keep of [false,true]) for(const dissolve of [false,true]) test(`argv boundaries survive shell/direct launch (keep=${keep}, dissolve=${dissolve})`,{timeout:15000},async()=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'subagent-argv-'));
 const resultFile=path.join(folder,'argv.json');
 const args=['--terms','["What","Not"]','with spaces',"single ' and double \" quotes",'', '$literal; not shell'];
 let child;
 try {
  const probe='require("node:fs").writeFileSync(process.argv[1],JSON.stringify(process.argv.slice(2)))';
  const invocation=await withInit({command:process.execPath,args:['-e',probe,'--',resultFile,...args]},[],folder,{noProfile:true,keep,dissolve});
  child=require('node:child_process').spawn(invocation.command,invocation.args);
  child.stdout.resume();child.stderr.resume();
  const done=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
  const deadline=Date.now()+10000;
  while(!fs.existsSync(resultFile)){assert.ok(Date.now()<deadline,'stub did not receive argv');await new Promise(r=>setTimeout(r,30));}
  assert.deepEqual(JSON.parse(fs.readFileSync(resultFile,'utf8')),args);
  if(keep&&!dissolve)child.stdin.end('exit 0\n');
  assert.equal(await done,0);
 }finally{if(child?.exitCode===null)child.kill();fs.rmSync(folder,{recursive:true,force:true});}
});

test('harness defaults, overrides, legacy environment, and blank validation',()=>{
 const prior=process.env.SUBAGENT_PI_BINARY;
 try {
  delete process.env.SUBAGENT_PI_BINARY;
  assert.equal(harnessExports.resolveHarness(),'pi');
  process.env.SUBAGENT_PI_BINARY='legacy-pi';
  assert.equal(harnessExports.resolveHarness(),'legacy-pi');
  assert.equal(harnessExports.resolveHarness(' custom-pi '),'custom-pi');
  assert.throws(()=>harnessExports.resolveHarness(' '),/nonblank/);
 } finally {if(prior===undefined)delete process.env.SUBAGENT_PI_BINARY;else process.env.SUBAGENT_PI_BINARY=prior;}
});

test('buildHarnessArgs synthesizes model, thinking, and terms before passthrough args',()=>{
 assert.deepEqual(Array.from(harnessExports.buildHarnessArgs({})),[]);
 assert.deepEqual(Array.from(harnessExports.buildHarnessArgs({terms:[]})),[]);
 assert.deepEqual(
  Array.from(harnessExports.buildHarnessArgs({
   model:' opencode-go/gemini-4-argon ',
   thinking:'high',
   terms:[' What ','Two words'],
   args:['--extra','value'],
  })),
  ['--model','opencode-go/gemini-4-argon','--thinking','high','--terms','["What","Two words"]','--extra','value'],
 );
 for(const level of ['off','minimal','low','medium','high','xhigh','max']){
  assert.deepEqual(Array.from(harnessExports.buildHarnessArgs({thinking:level})),['--thinking',level]);
 }
 assert.throws(()=>harnessExports.buildHarnessArgs({model:'   '}),/model must be a nonblank/);
 assert.throws(()=>harnessExports.buildHarnessArgs({thinking:'turbo'}),/thinking must be one of/);
 assert.throws(()=>harnessExports.buildHarnessArgs({terms:['What',' ']}),/terms must not contain blank/);
});

for(const dissolve of [false,true]) test(`init preserves order, environment, cwd, and literal Pi arguments (dissolve=${dissolve})`,async()=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'subagent-init-test-'));
 try {
  const target=path.join(folder,'child');fs.mkdirSync(target);
  const init=isPwsh?["$env:SUBAGENT_INIT_TEST = 'first'","$env:SUBAGENT_INIT_TEST += '-second'",`Set-Location ${shellQuote(target)}`]:["export SUBAGENT_INIT_TEST=first","export SUBAGENT_INIT_TEST=$SUBAGENT_INIT_TEST-second",`cd ${shellQuote(target)}`];
  const invocation=await withInit({command:process.execPath,args:['-e','console.log(JSON.stringify({value:process.env.SUBAGENT_INIT_TEST,cwd:process.cwd(),arg:process.argv[1]}))',"Joke? 'quoted' $literal"]},init,folder,{noProfile:true,dissolve,keep:dissolve});
  const result=spawnSync(invocation.command,invocation.args,{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const data=JSON.parse(result.stdout.trim());
  assert.equal(data.value,'first-second');assert.equal(fs.realpathSync(data.cwd),fs.realpathSync(target));assert.equal(data.arg,"Joke? 'quoted' $literal");
 }finally{fs.rmSync(folder,{recursive:true,force:true});}
});

for(const dissolve of [false,true]) test(`failed init prevents later commands and Pi (dissolve=${dissolve})`,async()=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'subagent-init-fail-'));
 try{
  const invocation=await withInit({command:process.execPath,args:['-e','console.log("PI_STARTED")']},[isPwsh?"throw 'setup failed'":"false",isPwsh?"Write-Output 'LATER_COMMAND'":"echo LATER_COMMAND"],folder,{noProfile:true,dissolve,keep:dissolve});
  const result=spawnSync(invocation.command,invocation.args,{encoding:'utf8'});
  assert.notEqual(result.status,0);assert.doesNotMatch(result.stdout,/PI_STARTED|LATER_COMMAND/);
 }finally{fs.rmSync(folder,{recursive:true,force:true});}
});

test('dissolve with bootstrap exits with Pi status even in interactive mode',async()=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'subagent-dissolve-'));
 try {
  const invocation=await withInit({command:process.execPath,args:['-e','process.exit(7)']},[isPwsh?"$env:SETUP_DONE='yes'":"export SETUP_DONE=yes"],folder,{noProfile:true,dissolve:true,keep:true});
  const result=spawnSync(invocation.command,invocation.args,{encoding:'utf8',timeout:10000});
  assert.equal(result.status,7,result.stderr);
  if(!isPwsh)assert.match(fs.readFileSync(invocation.args[0],'utf8'),/\nexec /);
 } finally {fs.rmSync(folder,{recursive:true,force:true});}
});

test('no init still launches Pi through the resolved shell',async()=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'subagent-shell-test-'));
 try {
  const invocation=await withInit({command:process.execPath,args:['-e','console.log("PI_STARTED")']},[],folder,{noProfile:true});
  assert.equal(invocation.command,resolveInitShell());
  const result=spawnSync(invocation.command,invocation.args,{encoding:'utf8',timeout:10000});
  assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/PI_STARTED/);
 } finally {fs.rmSync(folder,{recursive:true,force:true});}
});

for(const useInit of [false,true]) test(`shell waits for presentation gate (init=${useInit})`,async()=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'subagent-init-gate-'));
 try {
  const gateFile=path.join(folder,'presented.ready');
  const invocation=await withInit({command:process.execPath,args:['-e','console.log("PI_STARTED")']},useInit?[isPwsh?"Write-Output 'INIT_STARTED'":"echo INIT_STARTED"]:[],folder,{noProfile:true,gateFile});
  const {spawn}=require('node:child_process');
  const child=spawn(invocation.command,invocation.args);
  let stdout='',stderr='';
  child.stdout.on('data',data=>stdout+=data);child.stderr.on('data',data=>stderr+=data);
  const done=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
  await new Promise(resolve=>setTimeout(resolve,700));
  assert.equal(stdout,'','nothing executes before presentation');
  fs.writeFileSync(gateFile,'ready');
  assert.equal(await done,0,stderr);
  assert.match(stdout,useInit?/INIT_STARTED[\s\S]*PI_STARTED/:/PI_STARTED/);
 } finally {fs.rmSync(folder,{recursive:true,force:true});}
});

for(const useInit of [false,true]) test(`interactive shell survives Pi exit and keeps its scope (init=${useInit})`,{timeout:15000},async()=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'subagent-shell-live-'));
 const target=path.join(folder,'child');fs.mkdirSync(target);
 let child;
 try {
  const init=useInit?(isPwsh?["$env:SUBAGENT_INIT_TEST='retained'","$shellLocal='same-scope'",`Set-Location ${shellQuote(target)}`]:["export SUBAGENT_INIT_TEST=retained","shellLocal=same-scope",`cd ${shellQuote(target)}`]):[];
  const invocation=await withInit({command:process.execPath,args:['-e','console.log("PI_EXITED");process.exit(7)']},init,folder,{noProfile:true,keep:true});
  child=require('node:child_process').spawn(invocation.command,invocation.args,{cwd:folder,env:{...process.env,SUBAGENT_INIT_TEST:''}});
  let stdout='',stderr='';child.stdout.on('data',data=>stdout+=data);child.stderr.on('data',data=>stderr+=data);
  const done=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
  const wait=async predicate=>{const deadline=Date.now()+10000;while(!predicate()){assert.ok(Date.now()<deadline,stdout+'\n'+stderr);await new Promise(r=>setTimeout(r,30));}};
  await wait(()=>stdout.includes('PI_EXITED'));
  await new Promise(r=>setTimeout(r,200));
  assert.equal(child.exitCode,null,'Pi exit must not close the shell');
  const resultFile=path.join(folder,'scope.json');
  const probe='require("node:fs").writeFileSync(process.argv[1],JSON.stringify({value:process.env.SUBAGENT_INIT_TEST,cwd:process.cwd(),local:process.argv[2]}))';
  const command = isPwsh
   ? `& ${shellQuote(process.execPath)} ${shellQuote('-e')} ${shellQuote(probe)} ${shellQuote(resultFile)} "$shellLocal"`
   : `${shellQuote(process.execPath)} ${shellQuote('-e')} ${shellQuote(probe)} ${shellQuote(resultFile)} "$shellLocal"`;
  child.stdin.write(`${command}\n`);
  await wait(()=>fs.existsSync(resultFile));
  const data=JSON.parse(fs.readFileSync(resultFile,'utf8'));
  assert.equal(fs.realpathSync(data.cwd),fs.realpathSync(useInit?target:folder));
  assert.equal(data.value,useInit?'retained':'');
  if (isPwsh) assert.equal(data.local,useInit?'same-scope':'');
  child.stdin.end('exit 0\n');assert.equal(await done,0,stderr);
 } finally {
  if(child?.exitCode===null)child.kill();
  fs.rmSync(folder,{recursive:true,force:true});
 }
});

test('PowerShell profiles load by default and can be disabled',async()=>{
 if(resolveInitShell()!=='pwsh')return;
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'subagent-init-profile-'));
 try {
  const invocation={command:'pi',args:[]};
  assert.ok(!(await withInit(invocation,['$env:ROLE="test"'],folder)).args.includes('-NoProfile'));
  assert.ok((await withInit(invocation,['$env:ROLE="test"'],folder,{noProfile:true})).args.includes('-NoProfile'));
 } finally {fs.rmSync(folder,{recursive:true,force:true});}
});
