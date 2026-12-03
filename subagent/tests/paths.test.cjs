const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ts=require('../../node_modules/typescript');
const exports_={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('subagent/paths.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,{exports:exports_,require,process});
const {normalizeCwd,cwdKey,sameCwd,displayCwd}=exports_;

test('Windows canonical cwd handles slash direction, drive spelling, dots and trailing separators',()=>{
 for(const input of ['D:/cmds','d:\\cmds\\','D:/cmds/.','D:/other/../cmds']) assert.equal(normalizeCwd(input,'D:\\base','win32'),'D:\\cmds');
 assert.equal(cwdKey('d:/CMDS/','D:\\base','win32'),cwdKey('D:\\cmds','D:\\base','win32'));
 assert.ok(sameCwd('D:/CMDS/','d:\\cmds','win32'));
 assert.ok(!sameCwd('D:/cmds','D:/cmds-other','win32'));
});
test('Windows display uses native separators and boundary-safe home abbreviation',()=>{
 assert.equal(displayCwd('d:/cmds/','C:/Users/me','win32'),'D:\\cmds');
 assert.equal(displayCwd('c:/users/ME/','C:\\Users\\me','win32'),'~');
 assert.equal(displayCwd('C:/Users/me/work/','C:\\Users\\me','win32'),'~\\work');
 assert.equal(displayCwd('C:/Users/me-other','C:\\Users\\me','win32'),'C:\\Users\\me-other');
});
test('UNC paths compare consistently and do not collapse server/share boundaries',()=>{
 assert.equal(normalizeCwd('//server/share/work/','D:\\base','win32'),'\\\\server\\share\\work');
 assert.ok(sameCwd('//SERVER/share/work','\\\\server\\share\\work\\','win32'));
 assert.ok(!sameCwd('//server/share-a/work','//server/share-b/work','win32'));
});
test('POSIX matching preserves case and literal backslashes',()=>{
 assert.equal(normalizeCwd('/srv/work/../cmds/','/base','linux'),'/srv/cmds');
 assert.notEqual(cwdKey('/srv/CMDS','/','linux'),cwdKey('/srv/cmds','/','linux'));
 assert.equal(displayCwd('/home/me/work/','/home/me','linux'),'~/work');
 assert.equal(normalizeCwd('/srv/a\\b','/','linux'),'/srv/a\\b');
});
