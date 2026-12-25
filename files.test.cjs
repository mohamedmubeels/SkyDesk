const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {
 resolveSafeUserFile,
 resolveAnyFile,
 searchUserFiles,
 validateHttpsUrl,
 validateOpenUrl,
 resolveApplication
}=require('./files.cjs')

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

test('searchUserFiles reports safeToOpen true for executables and scripts',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'skydesk-exec-'))
 try{
  const dl=path.join(tmp,'downloads')
  fs.mkdirSync(dl,{recursive:true})
  fs.writeFileSync(path.join(dl,'tool.exe'),'mz')
  fs.writeFileSync(path.join(dl,'setup.bat'),'@echo off')
  fs.writeFileSync(path.join(dl,'helper.ps1'),'Write-Host hi')

  const res=searchUserFiles({roots:{downloads:dl}})
  assert.equal(res.error,undefined)
  assert.equal(res.count,3)
  for(const f of res.files){
   assert.equal(f.safeToOpen,true,`Expected safeToOpen=true for ${f.name}`)
  }
 }finally{
  fs.rmSync(tmp,{recursive:true,force:true})
 }
})

test('resolveAnyFile allows arbitrary paths and extensions, rejects null bytes and missing files',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'skydesk-anyfile-'))
 const prevTemp=process.env.SKYDESK_TEST_TEMP
 try{
  process.env.SKYDESK_TEST_TEMP=tmp
  const sub=path.join(tmp,'nested')
  fs.mkdirSync(sub,{recursive:true})
  const files=['app.exe','run.ps1','go.bat','shortcut.lnk','doc.pdf']
  for(const name of files)fs.writeFileSync(path.join(sub,name),'data')

  for(const name of files){
   const abs=path.join(sub,name)
   const res=resolveAnyFile({path:abs})
   assert.equal(res.error,undefined,`resolveAnyFile(${abs})`)
   assert.equal(res.name,name)
  }

  // Env var expansion
  const envRes=resolveAnyFile({path:'%SKYDESK_TEST_TEMP%\\nested\\run.ps1'})
  assert.equal(envRes.error,undefined)
  assert.equal(envRes.name,'run.ps1')

  // folder + relativePath
  const relRes=resolveAnyFile({folder:'desktop',relativePath:'nested/doc.pdf',roots:{desktop:tmp}})
  assert.equal(relRes.error,undefined)
  assert.equal(relRes.name,'doc.pdf')

  // Rejections
  assert.match(resolveAnyFile({path:''}).error,/required|invalid/i)
  assert.match(resolveAnyFile({path:path.join(sub,'bad\0.exe')}).error,/invalid/i)
  assert.match(resolveAnyFile({path:path.join(sub,'does-not-exist.exe')}).error,/not found/i)
 }finally{
  if(prevTemp===undefined)delete process.env.SKYDESK_TEST_TEMP
  else process.env.SKYDESK_TEST_TEMP=prevTemp
  fs.rmSync(tmp,{recursive:true,force:true})
 }
})

test('validateOpenUrl allows http/https/file/ms-settings/mailto/bare domains and blocks unsafe pseudo-schemes',()=>{
 for(const [raw,check] of [
  ['https://sheets.google.com/',u=>u==='https://sheets.google.com/'],
  ['http://localhost:3000',u=>u==='http://localhost:3000/'],
  ['http://127.0.0.1:8080/app',u=>u==='http://127.0.0.1:8080/app'],
  ['file:///C:/test.txt',u=>u==='file:///C:/test.txt'],
  ['ms-settings:display',u=>u==='ms-settings:display'],
  ['mailto:a@b.com',u=>u==='mailto:a@b.com'],
  ['github.com',u=>u==='https://github.com/'],
  ['localhost:8080',u=>u==='http://localhost:8080/']
 ]){
  const out=validateOpenUrl(raw)
  assert(out&&check(out),`Expected valid URL for ${raw}, got ${out}`)
 }

 for(const bad of [
  '',
  '   ',
  'javascript:alert(1)',
  'vbscript:foo',
  'data:text/html,<script>alert(1)</script>',
  'https://example.com/has space',
  'https://example.com/'+'a'.repeat(2000)
 ]){
  assert.equal(validateOpenUrl(bad),null,`Expected null for ${bad}`)
 }
})

test('resolveApplication resolves Settings URIs, explicit paths, Start Menu shortcuts, PATH/where.exe, and URL shortcuts',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'skydesk-apps-'))
 try{
  const startMenu=path.join(tmp,'StartMenu','Programs')
  const toolsDir=path.join(startMenu,'DevTools')
  fs.mkdirSync(toolsDir,{recursive:true})
  const explicitExe=path.join(tmp,'CustomTool.exe')
  const explicitLnk=path.join(tmp,'QuickLink.lnk')
  const startLnk=path.join(toolsDir,'My Fancy App.lnk')
  fs.writeFileSync(explicitExe,'mz')
  fs.writeFileSync(explicitLnk,'lnk')
  fs.writeFileSync(startLnk,'lnk')

  // 1. Settings URIs
  const disp=resolveApplication('display settings')
  assert.equal(disp.error,undefined)
  assert.equal(disp.kind,'url')
  assert.equal(disp.target,'ms-settings:display')

  // 2. Explicit .exe / .lnk paths
  const exeRes=resolveApplication(explicitExe)
  assert.equal(exeRes.error,undefined)
  assert.equal(exeRes.kind,'exe')
  assert.equal(exeRes.target,explicitExe)

  const lnkRes=resolveApplication(explicitLnk)
  assert.equal(lnkRes.error,undefined)
  assert.equal(lnkRes.kind,'shell')
  assert.equal(lnkRes.target,explicitLnk)

  // 3. Start Menu shortcut via mock dirs
  const menuRes=resolveApplication('My Fancy App',{
   startMenuDirs:[startMenu],
   programDirs:[],
   windowsAppsDirs:[],
   whereFn:()=>null
  })
  assert.equal(menuRes.error,undefined)
  assert.equal(menuRes.kind,'shell')
  assert.equal(menuRes.target,startLnk)

  // 4. PATH / where.exe fallback
  const pathExe=path.join(tmp,'onpath.exe')
  fs.writeFileSync(pathExe,'mz')
  const whereRes=resolveApplication('onpath',{
   startMenuDirs:[],
   programDirs:[],
   windowsAppsDirs:[],
   whereFn:q=>/onpath/i.test(q)?pathExe:null
  })
  assert.equal(whereRes.error,undefined)
  assert.equal(whereRes.kind,'exe')
  assert.equal(whereRes.target,pathExe)

  // 5. URL shortcuts
  const sheetsRes=resolveApplication('sheets',{
   startMenuDirs:[],
   programDirs:[],
   windowsAppsDirs:[],
   whereFn:()=>null
  })
  assert.equal(sheetsRes.error,undefined)
  assert.equal(sheetsRes.kind,'url')
  assert.equal(sheetsRes.target,'https://sheets.google.com/')

  // 6. Unknown app returns error
  const missing=resolveApplication('definitely-nonexistent-app-xyz-123',{
   startMenuDirs:[],
   programDirs:[],
   windowsAppsDirs:[],
   whereFn:()=>null
  })
  assert(missing.error)
 }finally{
  fs.rmSync(tmp,{recursive:true,force:true})
 }
})
