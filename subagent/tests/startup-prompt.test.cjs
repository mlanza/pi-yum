const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../../node_modules/typescript');
async function loadAck() {
 const exports={};
 const source=await fs.readFile('subagent/startup-ack.ts','utf8');
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require,process,setTimeout});
 return exports;
}

for (const mode of ['stage','submit']) test(`native startup ${mode} preserves arbitrary text`, async () => {
 const dir = await fs.mkdtemp(path.join(os.tmpdir(),'subagent-prompt-test-'));
 try {
  const file=path.join(dir,'prompt.md');
  const text='Name: Worker\nD:/cmds\nLast modified file?\nSymbols: + : @ $ & — café 日本語\n\tKeep whitespace.\n';
  await fs.writeFile(file,text);
  const exports={};
  const source=await fs.readFile('subagent/startup-prompt.ts','utf8');
  const ack=await loadAck();
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require:id=>id==='./startup-ack.ts'?ack:require(id)});
  let start; const staged=[],submitted=[];
  exports.default({registerFlag(){},getFlag:k=>k==='subagent-prompt-file'?file:mode,on:(event,fn)=>{start=fn},sendUserMessage:t=>submitted.push(t)});
  await start({reason:'startup'},{hasUI:true,ui:{setEditorText:t=>staged.push(t)}});
  assert.deepEqual(staged,mode==='stage'?[text]:[]);
  assert.deepEqual(submitted,mode==='submit'?[text]:[]);
  assert.equal(JSON.parse(await fs.readFile(file+'.ready','utf8')).mode,mode);
  await start({reason:'reload'},{hasUI:true,ui:{setEditorText:t=>staged.push(t)}});
  assert.equal(staged.length+submitted.length,1,'reload must not redeliver');
  assert.deepEqual((await fs.readdir(dir)).sort(),['prompt.md','prompt.md.ready'],'temporary ack files must be removed');
 } finally {await fs.rm(dir,{recursive:true,force:true});}
});

for (const partial of ['', '{"mode":']) test(`ack reader retries partial JSON ${JSON.stringify(partial)}`, async () => {
 const ack=await loadAck(), dir=await fs.mkdtemp(path.join(os.tmpdir(),'subagent-ack-test-'));
 const file=path.join(dir,'prompt.md');
 try {
  await fs.writeFile(file+'.ready',partial);
  const waiting=ack.waitForStartupAck('test-worker',file,'submit',{timeoutMs:1000,pollMs:2});
  await new Promise(resolve=>setTimeout(resolve,20));
  await ack.publishStartupAck(file,{mode:'submit'});
  await waiting;
 } finally {await fs.rm(dir,{recursive:true,force:true});}
});
test('ack error and wrong mode fail clearly; missing ack times out', async () => {
 const ack=await loadAck(),dir=await fs.mkdtemp(path.join(os.tmpdir(),'subagent-ack-test-'));
 const file=path.join(dir,'prompt.md');
 try {
  await ack.publishStartupAck(file,{error:'submission rejected'});
  await assert.rejects(ack.waitForStartupAck('test-worker',file,'submit'),/test-worker: submission rejected/);
  await ack.publishStartupAck(file,{mode:'stage'});
  await assert.rejects(ack.waitForStartupAck('test-worker',file,'submit'),/expected startup mode submit, received stage/);
  await fs.rm(file+'.ready');
  await assert.rejects(ack.waitForStartupAck('test-worker',file,'submit',{timeoutMs:10,pollMs:2}),/did not acknowledge.*not published/);
 } finally {await fs.rm(dir,{recursive:true,force:true});}
});
