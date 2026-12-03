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
vm.runInNewContext(code,{exports:exportsObject,require,process});
const {withInit}=exportsObject;

test('init commands preserve order, environment, cwd, and literal Pi arguments',async()=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'subagent-init-test-'));
 try {
  const target=path.join(folder,'child');fs.mkdirSync(target);
  const win=process.platform==='win32';
  const quote=s=>"'"+s.replaceAll("'",win?"''":"'\\''")+"'";
  const init=win?["$env:SUBAGENT_INIT_TEST = 'first'","$env:SUBAGENT_INIT_TEST += '-second'",`Set-Location ${quote(target)}`]:["export SUBAGENT_INIT_TEST=first","export SUBAGENT_INIT_TEST=$SUBAGENT_INIT_TEST-second",`cd ${quote(target)}`];
  const invocation=await withInit({command:process.execPath,args:['-e','console.log(JSON.stringify({value:process.env.SUBAGENT_INIT_TEST,cwd:process.cwd(),arg:process.argv[1]}))',"Joke? 'quoted' $literal"]},init,folder,{noProfile:true});
  const result=spawnSync(invocation.command,invocation.args,{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const data=JSON.parse(result.stdout.trim());
  assert.equal(data.value,'first-second');assert.equal(data.cwd,target);assert.equal(data.arg,"Joke? 'quoted' $literal");
 }finally{fs.rmSync(folder,{recursive:true,force:true});}
});

test('failed init prevents later commands and Pi from starting',async()=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'subagent-init-fail-'));
 try{
  const invocation=await withInit({command:process.execPath,args:['-e','console.log("PI_STARTED")']},[process.platform==='win32'?"throw 'setup failed'":"false",process.platform==='win32'?"Write-Output 'LATER_COMMAND'":"echo LATER_COMMAND"],folder,{noProfile:true});
  const result=spawnSync(invocation.command,invocation.args,{encoding:'utf8'});
  assert.notEqual(result.status,0);assert.doesNotMatch(result.stdout,/PI_STARTED|LATER_COMMAND/);
 }finally{fs.rmSync(folder,{recursive:true,force:true});}
});

test('no init preserves direct invocation',async()=>{
 const invocation={command:'pi',args:['-p','Joke?']};
 assert.equal(await withInit(invocation,[],os.tmpdir()),invocation);
});

test('init waits for presentation gate before executing',async()=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'subagent-init-gate-'));
 try {
  const gateFile=path.join(folder,'presented.ready');
  const invocation=await withInit({command:process.execPath,args:['-e','console.log("PI_STARTED")']},[process.platform==='win32'?"Write-Output 'INIT_STARTED'":"echo INIT_STARTED"],folder,{noProfile:true,gateFile});
  const {spawn}=require('node:child_process');
  const child=spawn(invocation.command,invocation.args);
  let stdout='',stderr='';
  child.stdout.on('data',data=>stdout+=data);child.stderr.on('data',data=>stderr+=data);
  const done=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
  await new Promise(resolve=>setTimeout(resolve,700));
  assert.equal(stdout,'','nothing executes before presentation');
  fs.writeFileSync(gateFile,'ready');
  assert.equal(await done,0,stderr);
  assert.match(stdout,/INIT_STARTED[\s\S]*PI_STARTED/);
 } finally {fs.rmSync(folder,{recursive:true,force:true});}
});

test('PowerShell profiles load by default and can be disabled',async()=>{
 if(process.platform!=='win32')return;
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'subagent-init-profile-'));
 try {
  const invocation={command:'pi',args:[]};
  assert.ok(!(await withInit(invocation,['$env:ROLE="test"'],folder)).args.includes('-NoProfile'));
  assert.ok((await withInit(invocation,['$env:ROLE="test"'],folder,{noProfile:true})).args.includes('-NoProfile'));
 } finally {fs.rmSync(folder,{recursive:true,force:true});}
});
