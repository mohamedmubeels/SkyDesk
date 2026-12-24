const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {resolveSafeUserFile,searchUserFiles,validateHttpsUrl}=require('./files.cjs')

test('searchUserFiles finds PDFs recursively, filters by query/extension, sorts newest first, skips hidden/node_modules',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'skydesk-files-'))
 try{
  const dl=path.join(tmp,'downloads')
  const sub=path.join(dl,'work')
  const nm=path.join(dl,'node_modules')
  fs.mkdirSync(sub,{recursive:true})
  fs.mkdirSync(nm,{recursive:true})
  const oldPdf=path.join(dl,'invoice-old.pdf')
  const newPdf=path.join(sub,'invoice-latest.pdf')
  const note=path.join(dl,'notes.txt')
  const hidden=path.join(dl,'.secret.pdf')
  const pkgPdf=path.join(nm,'ignored.pdf')
  fs.writeFileSync(oldPdf,'old')
  fs.writeFileSync(newPdf,'new-pdf-data')
  fs.writeFileSync(note,'hello')
  fs.writeFileSync(hidden,'skip')
  fs.writeFileSync(pkgPdf,'skip')
  const tOld=new Date('2025-01-01T00:00:00Z')
  const tNew=new Date('2026-12-01T00:00:00Z')
  fs.utimesSync(oldPdf,tOld,tOld)
  fs.utimesSync(newPdf,tNew,tNew)

  const res=searchUserFiles({roots:{downloads:dl},query:'invoice',extension:'pdf'})
  assert.equal(res.error,undefined)
  assert.equal(res.count,2)
  assert.equal(res.files[0].name,'invoice-latest.pdf')
  assert.equal(res.files[0].folder,'downloads')
  assert.equal(res.files[0].relativePath,'work/invoice-latest.pdf')
  assert.equal(res.files[0].safeToOpen,true)
  assert.equal(res.files[1].name,'invoice-old.pdf')

  const badFolder=searchUserFiles({roots:{downloads:dl},folder:'windows'})
  assert.match(badFolder.error,/Allowed folders/i)
 }finally{
  fs.rmSync(tmp,{recursive:true,force:true})
 }
})

test('resolveSafeUserFile allows PDFs, blocks traversal, absolute paths, and scripts/executables',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'skydesk-safe-'))
 try{
  const dl=path.join(tmp,'downloads')
  const outside=path.join(tmp,'secret.pdf')
  fs.mkdirSync(dl,{recursive:true})
  fs.writeFileSync(path.join(dl,'report.pdf'),'pdf')
  fs.writeFileSync(path.join(dl,'malware.exe'),'mz')
  fs.writeFileSync(path.join(dl,'script.ps1'),'echo hi')
  fs.writeFileSync(outside,'outside')

  const ok=resolveSafeUserFile(dl,'report.pdf')
  assert.equal(ok.error,undefined)
  assert.equal(ok.name,'report.pdf')

  assert.match(resolveSafeUserFile(dl,'../secret.pdf').error,/traversal/i)
  assert.match(resolveSafeUserFile(dl,outside).error,/relative path/i)
  assert.match(resolveSafeUserFile(dl,'malware.exe').error,/blocked for safety/i)
  assert.match(resolveSafeUserFile(dl,'script.ps1').error,/blocked for safety/i)
  assert.match(resolveSafeUserFile(dl,'missing.pdf').error,/not found/i)
  assert.match(resolveSafeUserFile(dl,'a\0b.pdf').error,/Invalid/i)
 }finally{
  fs.rmSync(tmp,{recursive:true,force:true})
 }
})

test('validateHttpsUrl allows only https URLs with hostnames',()=>{
 assert.equal(validateHttpsUrl('https://sheets.google.com/'),'https://sheets.google.com/')
 assert.equal(validateHttpsUrl('http://example.com'),null)
 assert.equal(validateHttpsUrl('file:///C:/Windows/System32/cmd.exe'),null)
 assert.equal(validateHttpsUrl('javascript:alert(1)'),null)
 assert.equal(validateHttpsUrl('ms-settings:display'),null)
})
