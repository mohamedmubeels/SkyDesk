const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {execFileSync}=require('node:child_process')

const USER_FOLDERS=['desktop','documents','downloads','pictures']
const USER_FOLDER_SET=new Set(USER_FOLDERS)
const ANY_FILE_DEFAULT_FOLDERS=['home','desktop','documents','downloads','pictures','music','videos']
const SKIP_DIRS=new Set(['node_modules','.git','.venv','venv','__pycache__','$recycle.bin','system volume information'])
const SAFE_OPEN_EXTENSIONS=new Set([
 '.pdf','.txt','.md','.csv','.json','.xml','.log','.rtf',
 '.doc','.docx','.xls','.xlsx','.ppt','.pptx','.odt','.ods','.odp',
 '.png','.jpg','.jpeg','.webp','.gif','.bmp','.svg',
 '.mp3','.wav','.m4a','.mp4','.mov','.webm','.mkv',
 '.html','.htm'
])
const BLOCKED_EXTENSIONS=new Set([
 '.exe','.msi','.msix','.appx','.bat','.cmd','.ps1','.psm1','.psd1',
 '.vbs','.vbe','.js','.jse','.mjs','.cjs','.wsf','.wsh','.hta',
 '.scr','.reg','.com','.pif','.lnk','.dll','.sys','.jar'
])
const EXE_EXTENSIONS=new Set(['.exe','.com'])

function normalizeExtension(ext){
 if(typeof ext!=='string')return ''
 const clean=ext.trim().toLowerCase().replace(/^\*+/,'')
 if(!clean)return ''
 return clean.startsWith('.')?clean:`.${clean}`
}

function isWithinRoot(rootReal,candidateReal){
 const rootNorm=process.platform==='win32'?rootReal.toLowerCase():rootReal
 const candNorm=process.platform==='win32'?candidateReal.toLowerCase():candidateReal
 const sep=path.sep
 return candNorm.startsWith(rootNorm.endsWith(sep)?rootNorm:rootNorm+sep)
}

function getEnvInsensitive(env,key){
 if(!env||typeof env!=='object')return ''
 if(Object.prototype.hasOwnProperty.call(env,key)&&env[key])return String(env[key])
 const lower=key.toLowerCase()
 for(const k of Object.keys(env)){
  if(k.toLowerCase()===lower&&env[k])return String(env[k])
 }
 return ''
}

function expandUserPath(rawPath,{env=process.env,homedir=os.homedir()}={}){
 if(typeof rawPath!=='string')return ''
 let out=rawPath.trim()
 if(!out)return ''
 out=out.replace(/%([^%]+)%/g,(match,varName)=>{
  const val=getEnvInsensitive(env,varName)
  return val||match
 })
 if(out==='~')return homedir
 if(out.startsWith('~/')||out.startsWith('~\\')){
  out=path.join(homedir,out.slice(2))
 }
 return out
}

function resolveSafeUserFile(rootDir,relativePath){
 if(typeof rootDir!=='string'||!rootDir.trim())return {error:'Folder unavailable.'}
 if(typeof relativePath!=='string'||!relativePath.trim())return {error:'File path is required.'}
 if(relativePath.includes('\0'))return {error:'Invalid file path.'}
 if(path.isAbsolute(relativePath)||/^[a-zA-Z]:/.test(relativePath)||relativePath.startsWith('\\')||relativePath.startsWith('/')){
  return {error:'Use a relative path inside the allowed folder.'}
 }
 const segments=relativePath.split(/[\\/]+/)
 if(segments.some(seg=>seg==='..'))return {error:'Path traversal is not allowed.'}
 let rootReal,targetReal,stat
 try{
  rootReal=fs.realpathSync(rootDir)
  targetReal=fs.realpathSync(path.resolve(rootReal,relativePath))
  stat=fs.statSync(targetReal)
 }catch{
  return {error:'File not found in that folder.'}
 }
 if(!isWithinRoot(rootReal,targetReal))return {error:'File path escapes the allowed folder.'}
 if(!stat.isFile())return {error:'Target is not a regular file.'}
 const ext=path.extname(targetReal).toLowerCase()
 if(BLOCKED_EXTENSIONS.has(ext)||!SAFE_OPEN_EXTENSIONS.has(ext)){
  return {error:`Opening "${ext||'no extension'}" files automatically is blocked for safety. Allowed: documents, PDFs, images, media, and HTML.`}
 }
 return {path:targetReal,name:path.basename(targetReal),size:stat.size,ext}
}

function resolveAnyFile(input,opts={}){
 const options=opts&&typeof opts==='object'?opts:{}
 const roots=options.roots||(input&&typeof input==='object'&&input.roots)||{}
 const env=options.env||process.env
 const homedir=options.homedir||os.homedir()

 let rawPath=''
 let folder=''
 let relativePath=''
 if(typeof input==='string'){
  rawPath=input
 }else if(input&&typeof input==='object'){
  rawPath=typeof input.path==='string'?input.path:''
  folder=typeof input.folder==='string'?input.folder:''
  relativePath=typeof input.relativePath==='string'?input.relativePath:''
 }
 if(!rawPath.trim()&&!relativePath.trim()){
  return {error:'File path is required.'}
 }
 if(rawPath.includes('\0')||relativePath.includes('\0')||folder.includes('\0')){
  return {error:'Invalid file path.'}
 }

 const candidates=[]
 if(rawPath.trim()){
  const expanded=expandUserPath(rawPath,{env,homedir})
  if(!expanded)return {error:'File path is required.'}
  if(path.isAbsolute(expanded)||/^[a-zA-Z]:/.test(expanded)||expanded.startsWith('\\')){
   candidates.push(path.resolve(expanded))
  }else{
   const baseDirs=[
    roots.home||homedir,
    roots.desktop,
    roots.documents,
    roots.downloads,
    roots.pictures
   ].filter(d=>typeof d==='string'&&d.trim())
   for(const base of baseDirs){
    candidates.push(path.resolve(base,expanded))
   }
   if(!candidates.length)candidates.push(path.resolve(expanded))
  }
 }else{
  const folderKey=folder.trim().toLowerCase()
  const rootDir=roots[folderKey]||(folderKey==='home'?homedir:'')
  if(typeof rootDir!=='string'||!rootDir.trim()){
   return {error:`Folder unavailable. Known folders: ${ANY_FILE_DEFAULT_FOLDERS.join(', ')}.`}
  }
  const expandedRel=expandUserPath(relativePath,{env,homedir})
  candidates.push(path.resolve(rootDir,expandedRel))
 }

 for(const cand of candidates){
  let stat
  try{
   stat=fs.statSync(cand)
  }catch{
   continue
  }
  let resolved=cand
  try{
   resolved=fs.realpathSync(cand)
  }catch{}
  const ext=path.extname(resolved).toLowerCase()
  return {
   path:resolved,
   name:path.basename(resolved),
   size:stat.size,
   ext,
   isDirectory:stat.isDirectory()
  }
 }

 return {error:'File or folder not found.'}
}

function searchUserFiles({roots={},query='',folder='',extension='',maxResults=25,maxDepth=3,maxScanned=1200}={}){
 const q=typeof query==='string'?query.trim().toLowerCase():''
 const extFilter=normalizeExtension(extension)
 const requested=typeof folder==='string'?folder.trim().toLowerCase():''
 if(requested&&!USER_FOLDER_SET.has(requested)){
  return {error:`Allowed folders: ${USER_FOLDERS.join(', ')}.`}
 }
 const targetFolders=requested?[requested]:USER_FOLDERS.filter(f=>typeof roots[f]==='string'&&roots[f])
 const matches=[]
 let scanned=0
 let truncated=false

 function walk(folderName,rootReal,dir,depth){
  if(scanned>=maxScanned){truncated=true;return}
  let entries
  try{
   entries=fs.readdirSync(dir,{withFileTypes:true})
  }catch{return}
  for(const ent of entries){
   if(scanned>=maxScanned){truncated=true;return}
   scanned++
   const name=ent.name
   if(!name||name.startsWith('.'))continue
   const full=path.join(dir,name)
   if(ent.isDirectory()){
    if(depth<maxDepth&&!SKIP_DIRS.has(name.toLowerCase())){
     walk(folderName,rootReal,full,depth+1)
    }
    continue
   }
   if(!ent.isFile())continue
   const lower=name.toLowerCase()
   const ext=path.extname(lower)
   if(extFilter&&ext!==extFilter)continue
   const rel=path.relative(rootReal,full).replace(/\\/g,'/')
   if(q&&!lower.includes(q)&&!rel.toLowerCase().includes(q))continue
   let size=null,mtimeMs=0,modified=null
   try{
    const st=fs.statSync(full)
    size=st.size
    mtimeMs=st.mtimeMs
    modified=st.mtime.toISOString().slice(0,10)
   }catch{}
   matches.push({name,folder:folderName,relativePath:rel,size,modified,safeToOpen:true,_mtimeMs:mtimeMs})
  }
 }

 for(const f of targetFolders){
  const raw=roots[f]
  if(!raw)continue
  try{
   const rootReal=fs.realpathSync(raw)
   walk(f,rootReal,rootReal,0)
  }catch{}
 }

 matches.sort((a,b)=>b._mtimeMs-a._mtimeMs)
 const results=matches.slice(0,maxResults).map(({_mtimeMs,...rest})=>rest)
 return {
  query:q||null,
  extension:extFilter||null,
  count:results.length,
  totalMatched:matches.length,
  truncated,
  files:results,
  note:'Read-only search in desktop, documents, downloads, and pictures (no file contents read or deleted).'
 }
}

function validateHttpsUrl(raw){
 if(typeof raw!=='string'||!raw.trim()||raw.length>2000)return null
 let parsed
 try{parsed=new URL(raw.trim())}catch{return null}
 if(parsed.protocol!=='https:'||!parsed.hostname)return null
 return parsed.href
}

function validateOpenUrl(raw){
 if(typeof raw!=='string')return null
 const trimmed=raw.trim()
 if(!trimmed||trimmed.length>2000)return null
 if(/[\s\u0000-\u001F\u007F]/.test(trimmed))return null
 if(/^(?:javascript|vbscript|data):/i.test(trimmed))return null

 let candidate=trimmed
 if(/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:[/?#].*)?$/i.test(trimmed)){
  candidate='http://'+trimmed
 }else if(!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)){
  if(!/^[a-z0-9.-]+\.[a-z]{2,}(?::\d{1,5})?(?:[/?#].*)?$/i.test(trimmed))return null
  candidate='https://'+trimmed
 }

 let parsed
 try{
  parsed=new URL(candidate)
 }catch{
  return null
 }

 const proto=parsed.protocol.toLowerCase()
 if(proto==='https:'||proto==='http:'){
  if(!parsed.hostname)return null
  return parsed.href
 }
 if(proto==='file:'){
  if(!parsed.pathname||parsed.pathname==='/')return null
  return parsed.href
 }
 if(proto==='ms-settings:'){
  if(trimmed.includes('//'))return null
  return trimmed
 }
 if(proto==='mailto:'){
  if(!parsed.pathname||!parsed.pathname.includes('@')||parsed.pathname.length<3)return null
  return parsed.href
 }
 return null
}

const SETTINGS_URI_MAP=new Map([
 ['settings',{target:'ms-settings:',name:'Windows Settings'}],
 ['windows settings',{target:'ms-settings:',name:'Windows Settings'}],
 ['system settings',{target:'ms-settings:',name:'Windows Settings'}],
 ['computer settings',{target:'ms-settings:',name:'Windows Settings'}],
 ['display settings',{target:'ms-settings:display',name:'Display Settings'}],
 ['sound settings',{target:'ms-settings:sound',name:'Sound Settings'}],
 ['audio settings',{target:'ms-settings:sound',name:'Sound Settings'}],
 ['wifi settings',{target:'ms-settings:network-wifi',name:'Wi-Fi Settings'}],
 ['wi-fi settings',{target:'ms-settings:network-wifi',name:'Wi-Fi Settings'}],
 ['network settings',{target:'ms-settings:network-wifi',name:'Wi-Fi Settings'}],
 ['bluetooth settings',{target:'ms-settings:bluetooth',name:'Bluetooth Settings'}],
 ['theme settings',{target:'ms-settings:personalization',name:'Personalization Settings'}],
 ['dark mode settings',{target:'ms-settings:personalization',name:'Personalization Settings'}],
 ['personalization settings',{target:'ms-settings:personalization',name:'Personalization Settings'}]
])

const APP_ALIAS_EXES=new Map([
 ['notepad',['notepad.exe']],
 ['calc',['calc.exe']],
 ['calculator',['calc.exe']],
 ['windows calculator',['calc.exe']],
 ['explorer',['explorer.exe']],
 ['file explorer',['explorer.exe']],
 ['windows explorer',['explorer.exe']],
 ['taskmgr',['taskmgr.exe']],
 ['task manager',['taskmgr.exe']],
 ['task-manager',['taskmgr.exe']],
 ['windows task manager',['taskmgr.exe']],
 ['cmd',['cmd.exe']],
 ['command prompt',['cmd.exe']],
 ['powershell',['powershell.exe']],
 ['windows powershell',['powershell.exe']],
 ['wt',['wt.exe']],
 ['windows terminal',['wt.exe']],
 ['terminal',['wt.exe']],
 ['mspaint',['mspaint.exe']],
 ['paint',['mspaint.exe']],
 ['microsoft paint',['mspaint.exe']],
 ['chrome',['chrome.exe']],
 ['google chrome',['chrome.exe']],
 ['msedge',['msedge.exe']],
 ['edge',['msedge.exe']],
 ['microsoft edge',['msedge.exe']],
 ['code',['Code.exe','code.exe']],
 ['vscode',['Code.exe','code.exe']],
 ['vs code',['Code.exe','code.exe']],
 ['visual studio code',['Code.exe','code.exe']],
 ['spotify',['Spotify.exe','spotify.exe']],
 ['discord',['Discord.exe','discord.exe']],
 ['slack',['slack.exe']],
 ['word',['WINWORD.EXE']],
 ['microsoft word',['WINWORD.EXE']],
 ['excel',['EXCEL.EXE']],
 ['microsoft excel',['EXCEL.EXE']],
 ['powerpoint',['POWERPNT.EXE']],
 ['microsoft powerpoint',['POWERPNT.EXE']],
 ['outlook',['OUTLOOK.EXE']]
])

function buildKnownAppPaths(env,exeNames){
 const pf=getEnvInsensitive(env,'ProgramFiles')
 const pf86=getEnvInsensitive(env,'ProgramFiles(x86)')
 const local=getEnvInsensitive(env,'LOCALAPPDATA')
 const sysRoot=getEnvInsensitive(env,'SystemRoot')||getEnvInsensitive(env,'WINDIR')||'C:\\Windows'
 const sys32=path.join(sysRoot,'System32')
 const candidates=[]

 for(const exe of exeNames){
  const lower=exe.toLowerCase()
  if(lower==='chrome.exe'){
   for(const base of [pf,pf86,local].filter(Boolean)){
    candidates.push(path.join(base,'Google','Chrome','Application','chrome.exe'))
   }
  }else if(lower==='msedge.exe'){
   for(const base of [pf,pf86,local].filter(Boolean)){
    candidates.push(path.join(base,'Microsoft','Edge','Application','msedge.exe'))
   }
  }else if(lower==='code.exe'){
   for(const base of [local?path.join(local,'Programs'):'',pf,pf86].filter(Boolean)){
    candidates.push(path.join(base,'Microsoft VS Code','Code.exe'))
   }
  }else if(lower==='spotify.exe'){
   if(local)candidates.push(path.join(local,'Spotify','Spotify.exe'))
   for(const base of [pf,pf86].filter(Boolean)){
    candidates.push(path.join(base,'Spotify','Spotify.exe'))
   }
  }else if(lower==='slack.exe'){
   if(local)candidates.push(path.join(local,'slack','slack.exe'))
   for(const base of [pf,pf86].filter(Boolean)){
    candidates.push(path.join(base,'Slack','slack.exe'))
   }
  }else if(lower==='powershell.exe'){
   candidates.push(path.join(sys32,'WindowsPowerShell','v1.0','powershell.exe'))
  }else if(lower==='explorer.exe'){
   candidates.push(path.join(sysRoot,'explorer.exe'))
  }else{
   candidates.push(path.join(sys32,exe))
  }
 }
 return candidates
}

function makeResolvedTarget(filePath,args=[]){
 const ext=path.extname(filePath).toLowerCase()
 const name=path.basename(filePath)
 if(EXE_EXTENSIONS.has(ext)){
  return {kind:'exe',path:filePath,target:filePath,name,method:'execFile',args}
 }
 return {kind:'shell',path:filePath,target:filePath,name,method:'openPath'}
}

function findStartMenuShortcut(dirs,queryLower,readdirSync){
 const exactMatches=[]
 const partialMatches=[]
 function walk(dir,depth){
  if(depth>4)return
  let entries
  try{entries=readdirSync(dir,{withFileTypes:true})}catch{return}
  for(const ent of entries){
   const name=typeof ent==='string'?ent:ent?.name
   if(!name)continue
   const full=path.join(dir,name)
   const isDir=typeof ent==='object'&&typeof ent.isDirectory==='function'?ent.isDirectory():false
   const isFile=typeof ent==='object'&&typeof ent.isFile==='function'?ent.isFile():!isDir
   if(isDir){
    walk(full,depth+1)
    continue
   }
   if(!isFile)continue
   const ext=path.extname(name).toLowerCase()
   if(ext!=='.lnk'&&ext!=='.url')continue
   const base=path.basename(name,ext).toLowerCase()
   const isUninstall=/\buninstall\b/i.test(base)
   if(base===queryLower){
    exactMatches.push({path:full,isUninstall})
   }else if(base.includes(queryLower)||queryLower.includes(base)){
    partialMatches.push({path:full,isUninstall})
   }
  }
 }
 for(const dir of dirs.filter(Boolean)){
  walk(dir,0)
 }
 exactMatches.sort((a,b)=>Number(a.isUninstall)-Number(b.isUninstall))
 if(exactMatches.length)return exactMatches[0].path
 partialMatches.sort((a,b)=>Number(a.isUninstall)-Number(b.isUninstall))
 if(partialMatches.length)return partialMatches[0].path
 return ''
}

function resolveApplication(appQuery,envDeps={}){
 if(typeof appQuery!=='string'||!appQuery.trim()||appQuery.includes('\0')){
  return {error:'Application name or path is required.'}
 }
 const env=envDeps.env||process.env
 const existsSync=envDeps.existsSync||fs.existsSync
 const statSync=envDeps.statSync||fs.statSync
 const readdirSync=envDeps.readdirSync||fs.readdirSync
 const execFileSyncFn=envDeps.execFileSync||execFileSync
 const homedir=envDeps.homedir||os.homedir()
 const platform=envDeps.platform||process.platform

 const raw=appQuery.trim()
 const lower=raw.toLowerCase().replace(/\s+/g,' ')

 // 1. Windows Settings URIs & URL shortcuts
 if(SETTINGS_URI_MAP.has(lower)){
  const entry=SETTINGS_URI_MAP.get(lower)
  return {kind:'url',target:entry.target,name:entry.name,method:'openExternal'}
 }
 if(/^ms-settings:/i.test(raw)){
  const validated=validateOpenUrl(raw)
  if(validated)return {kind:'url',target:validated,name:validated,method:'openExternal'}
 }
 if(lower==='sheets'||lower==='google sheets'){
  return {kind:'url',target:'https://sheets.google.com/',name:'Google Sheets',method:'openExternal'}
 }

 function pathExists(p){
  try{if(existsSync(p))return true}catch{}
  try{statSync(p);return true}catch{}
  return false
 }

 // 2. Explicit file path (.exe/.lnk/.bat/.cmd/.ps1/.com/.url or path separator)
 const expanded=expandUserPath(raw,{env,homedir})
 if(/[\\/]/.test(expanded)||/^[a-zA-Z]:/.test(expanded)||/\.(?:exe|lnk|bat|cmd|ps1|com|url)$/i.test(expanded)){
  if(path.isAbsolute(expanded)||/^[a-zA-Z]:/.test(expanded)){
   if(pathExists(expanded))return makeResolvedTarget(path.resolve(expanded))
  }else if(pathExists(path.resolve(expanded))){
   return makeResolvedTarget(path.resolve(expanded))
  }
 }

 // 3. Known standard installation folders
 const aliasExes=APP_ALIAS_EXES.get(lower)||[]
 const cleanToken=lower.replace(/\.exe$/i,'')
 const candidateExes=aliasExes.length
  ?aliasExes
  :[cleanToken.includes(' ')?`${cleanToken.replace(/\s+/g,'')}.exe`:`${cleanToken}.exe`]
 if(!candidateExes.some(e=>e.toLowerCase()===`${cleanToken}.exe`)){
  candidateExes.push(`${cleanToken}.exe`)
 }

 const knownPaths=Array.isArray(envDeps.programDirs)
  ?envDeps.programDirs.flatMap(d=>candidateExes.map(exe=>path.join(d,exe)))
  :buildKnownAppPaths(env,candidateExes)
 for(const p of knownPaths){
  if(pathExists(p))return makeResolvedTarget(p)
 }

 // 4. %LOCALAPPDATA%\Microsoft\WindowsApps (readdirSync catches AppExecutionAliases where existsSync returns false)
 const localAppData=getEnvInsensitive(env,'LOCALAPPDATA')
 const winAppsDirs=Array.isArray(envDeps.windowsAppsDirs)
  ?envDeps.windowsAppsDirs
  :(localAppData?[path.join(localAppData,'Microsoft','WindowsApps')]:[])
 const wanted=new Set(candidateExes.map(e=>e.toLowerCase()))
 for(const winAppsDir of winAppsDirs.filter(Boolean)){
  try{
   const entries=readdirSync(winAppsDir)
   for(const ent of entries){
    const name=typeof ent==='string'?ent:ent?.name
    if(name&&wanted.has(name.toLowerCase())){
     return makeResolvedTarget(path.join(winAppsDir,name))
    }
   }
  }catch{}
 }

 // 5. Start Menu recursive .lnk / .url search
 const appData=getEnvInsensitive(env,'APPDATA')
 const programData=getEnvInsensitive(env,'PROGRAMDATA')
 const startMenuDirs=Array.isArray(envDeps.startMenuDirs)
  ?envDeps.startMenuDirs
  :[
   appData?path.join(appData,'Microsoft','Windows','Start Menu','Programs'):'',
   programData?path.join(programData,'Microsoft','Windows','Start Menu','Programs'):''
  ]
 const shortcutHit=findStartMenuShortcut(startMenuDirs,lower,readdirSync)
 if(shortcutHit){
  return makeResolvedTarget(shortcutHit)
 }

 // 6. where.exe on PATH (no shell interpolation)
 if(typeof envDeps.whereFn==='function'){
  const whereCandidates=[...new Set([...candidateExes,raw])]
  for(const cand of whereCandidates){
   try{
    const hit=envDeps.whereFn(cand)
    if(typeof hit==='string'&&hit.trim())return makeResolvedTarget(hit.trim())
   }catch{}
  }
 }else if(platform==='win32'||envDeps.execFileSync){
  const whereCandidates=[...new Set([...candidateExes,raw])]
  for(const cand of whereCandidates){
   if(!cand||/[\\/\0\r\n]/.test(cand))continue
   try{
    const out=execFileSyncFn('where.exe',[cand],{encoding:'utf8',windowsHide:true,timeout:3000})
    const lines=String(out||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
    if(lines.length){
     return makeResolvedTarget(lines[0])
    }
   }catch{}
  }
 }

 return {error:`Application "${raw}" was not found.`}
}

module.exports={
 USER_FOLDERS,
 SAFE_OPEN_EXTENSIONS,
 BLOCKED_EXTENSIONS,
 resolveSafeUserFile,
 resolveAnyFile,
 searchUserFiles,
 validateHttpsUrl,
 validateOpenUrl,
 resolveApplication
}
