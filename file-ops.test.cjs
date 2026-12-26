const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {runFileOperation}=require('./file-ops.cjs')

test('off-thread file lookup and listing preserve results and reject unsupported operations',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'skydesk-file-worker-'))
 try{
  fs.writeFileSync(path.join(root,'example.txt'),'example')
  const result=await runFileOperation('listFolder',['documents',{documents:root}])
  assert.deepEqual(result.items,[{name:'example.txt',type:'file',size:7}])
  const search=await runFileOperation('searchUserFiles',[{roots:{documents:root},query:'example',folder:'documents'}])
  assert.equal(search.count,1)
  await assert.rejects(runFileOperation('unknown',[]),/Unknown file operation/)
 }finally{try{fs.unlinkSync(path.join(root,'example.txt'))}catch{};fs.rmdirSync(root)}
})
test('cancellation prevents a file operation from starting',async()=>{
 const ctrl=new AbortController();ctrl.abort()
 await assert.rejects(runFileOperation('resolveApplication',['notepad'],ctrl.signal),{name:'AbortError'})
})
test('aborts and timeouts release worker slots immediately without double-decrementing on delayed exit',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'skydesk-file-slots-'))
 try{
  const c1=new AbortController(),c2=new AbortController()
  const p1=runFileOperation('listFolder',['documents',{documents:root}],c1.signal)
  const p2=runFileOperation('listFolder',['documents',{documents:root}],c2.signal)
  c1.abort();c2.abort()
  await assert.rejects(p1,{name:'AbortError'})
  await assert.rejects(p2,{name:'AbortError'})

  const r1=runFileOperation('listFolder',['documents',{documents:root}])
  const r2=runFileOperation('listFolder',['documents',{documents:root}])
  await assert.rejects(runFileOperation('listFolder',['documents',{documents:root}]),/File service is busy/)
  assert.deepEqual(await Promise.all([r1,r2]).then(rs=>rs.map(r=>r.items)),[[],[]])

  const t1=runFileOperation('listFolder',['documents',{documents:root}],undefined,1)
  const t2=runFileOperation('listFolder',['documents',{documents:root}],undefined,1)
  await assert.rejects(t1,{name:'TimeoutError'})
  await assert.rejects(t2,{name:'TimeoutError'})

  const r3=runFileOperation('listFolder',['documents',{documents:root}])
  const r4=runFileOperation('listFolder',['documents',{documents:root}])
  await assert.rejects(runFileOperation('listFolder',['documents',{documents:root}]),/File service is busy/)
  assert.deepEqual(await Promise.all([r3,r4]).then(rs=>rs.map(r=>r.items)),[[],[]])

  // Allow any terminated worker exit events to settle, then confirm the 2-slot cap remains intact.
  await new Promise(r=>setTimeout(r,150))
  const r5=runFileOperation('listFolder',['documents',{documents:root}])
  const r6=runFileOperation('listFolder',['documents',{documents:root}])
  await assert.rejects(runFileOperation('listFolder',['documents',{documents:root}]),/File service is busy/)
  assert.deepEqual(await Promise.all([r5,r6]).then(rs=>rs.map(r=>r.items)),[[],[]])
 }finally{fs.rmdirSync(root)}
})
