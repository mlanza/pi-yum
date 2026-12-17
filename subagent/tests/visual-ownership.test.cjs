const {test}=require('node:test');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
const load=()=>import(pathToFileURL(path.resolve('subagent/visual-ownership.js')).href);

test('visual ownership matches adopt accounting, not stale native parent',async()=>{
 const {visualOwnership}=await load();
 const records=[
  {address:'owner',parent:null},
  {address:'child',parent:null,labels:{subagent:'true','subagent.relationship':'child','subagent.parentId':'owner'}},
  {address:'peer',parent:'owner',labels:{subagent:'true','subagent.relationship':'peer'}},
  {address:'manual',parent:'owner',labels:{'subagent.relationship':'peer'}},
  {address:'legacy',parent:'owner',labels:{subagent:'true'}},
 ];
 const result=visualOwnership(records);
 assert.deepEqual(result.map(r=>r.parent),[null,'owner',null,'owner','owner']);
 assert.equal(records[1].parent,null);
 assert.equal(records[2].parent,'owner');
 const reassigned=visualOwnership([{address:'child',labels:{subagent:'true','subagent.relationship':'child','subagent.parentId':'new-owner'}}]);
 assert.equal(reassigned[0].parent,'new-owner');
});
test('visual ownership supports remote owners and safely cuts cycles',async()=>{
 const {visualOwnership}=await load();
 const records=[{address:'remote/owner'}, {address:'remote/child',labels:{subagent:'true','subagent.relationship':'child','subagent.parentId':'owner'}}];
 assert.equal(visualOwnership(records)[1].parent,'remote/owner');
 const cyclic=visualOwnership([{address:'a',parent:'b'},{address:'b',parent:'a'}]);
 assert.ok(cyclic.some(r=>r.parent===null));
 const self=visualOwnership([{address:'a',labels:{subagent:'true','subagent.relationship':'child','subagent.parentId':'a'}}]);
 assert.equal(self[0].parent,null);
});
