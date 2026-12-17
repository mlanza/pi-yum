const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {pathToFileURL}=require('node:url');

test('CLI collects statuses and displays current visibility including unknown',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'subagent-cli-list-'));
 try {
  const mock=path.join(dir,'core.ts');
  fs.writeFileSync(mock,`export const SUBAGENT_STATES=['running','idle','waiting','finished','failed'];
export const listSubagents=async options=>({options,records:[
 {id:'a',name:'shown',state:'idle',keep:true,visible:true,displayCwd:'cwd'},
 {id:'b',name:'hidden',state:'finished',keep:false,visible:false,displayCwd:'cwd'},
 {id:'c',name:'unchecked',state:'failed',keep:false,displayCwd:'cwd'}]});
export const ownershipLabels=parent=>({subagent:'true','subagent.relationship':parent?'child':'peer'});
export const formatDisplayPath=x=>x;
export const resolveTerminalRecord=async id=>({address:id,state:'live'});
export const resolveCurrentTerminalAddress=async()=> 'self';
export const resolveCurrentSessionFile=async()=>undefined;
export const adoptSubagent=async (id,options)=>({id,options,adopted:true,labels:{subagent:'true'}});
export const agentSubagent=async()=>({});
export const showSubagent=async id=>({id,visible:true});
export const hideSubagent=async id=>({id,visible:false});
export const interruptSubagent=async()=>({});
export const killSubagent=async()=>({});
export const rmSubagent=async()=>({});
export const sessionSubagent=async()=>({});`);
  const map=path.join(dir,'imports.json');
  fs.writeFileSync(map,JSON.stringify({imports:{[pathToFileURL(path.resolve('subagent/subagent-core.ts')).href]:pathToFileURL(mock).href}}));
  const run=args=>execFileSync('deno',['run','--no-config','--no-lock','--import-map',map,'--allow-read','--allow-env','subagent/subagent.ts','list',...args],{encoding:'utf8',timeout:30000});
  assert.equal(JSON.parse(execFileSync('deno',['run','--no-config','--no-lock','--import-map',map,'--allow-read','--allow-env','subagent/subagent.ts','adopt','t91','--agent','--json'],{encoding:'utf8',timeout:30000})).adopted,true);
  const adopted=JSON.parse(execFileSync('deno',['run','--no-config','--no-lock','--import-map',map,'--allow-read','--allow-env','subagent/subagent.ts','adopt','t91','--parent','owner','--name','worker','--label','custom=value','--agent','--json'],{encoding:'utf8',timeout:30000}));
  assert.deepEqual(adopted.options,{parent:'owner',name:'worker',labels:{custom:'value'}});
  const result=JSON.parse(run(['--inactive','--hidden','--status','finished','--status','failed','--json']));
  assert.deepEqual(result.options.status,['finished','failed']);
  assert.deepEqual(JSON.parse(run(['--format','json'])).options.status,[]);
  assert.match(run(['--format','table']),/VISIBLE/);
  assert.equal(result.options.inactive,undefined);
  assert.equal(result.options.includeFinished,undefined);
  assert.deepEqual(JSON.parse(run(['--active','--json'])).options.status,['running','idle','waiting']);
  assert.deepEqual(JSON.parse(run(['--inactive','--json'])).options.status,['finished','failed']);
  assert.deepEqual(JSON.parse(run(['--active','--status','failed','--status','running','--json'])).options.status,['failed','running','idle','waiting']);
  assert.deepEqual(JSON.parse(run(['--active','--inactive','--json'])).options.status,['running','idle','waiting','finished','failed']);
  assert.match(run(['--help']),/Shortcut for --status finished --status failed/);
  assert.equal(result.options.hidden,undefined);
  assert.deepEqual(result.options.visible,[false]);
  assert.deepEqual(JSON.parse(run(['--json'])).options.visible,[]);
  assert.deepEqual(JSON.parse(run(['--visible','--json'])).options.visible,[true]);
  assert.deepEqual(JSON.parse(run(['--visible','true','--json'])).options.visible,[true]);
  assert.deepEqual(JSON.parse(run(['--visible','false','--json'])).options.visible,[false]);
  assert.deepEqual(JSON.parse(run(['--visible','true','--visible','false','--json'])).options.visible,[true,false]);
  assert.deepEqual(JSON.parse(run(['--visible','--hidden','--json'])).options.visible,[true,false]);
  const table=run([]).replace(/\x1b\[[0-9;]*m/g,'');
  assert.match(table,/VISIBLE/);
  assert.match(table,/shown.*yes/);
  assert.match(table,/hidden.*no/);
  assert.match(table,/unchecked.*unknown/);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
