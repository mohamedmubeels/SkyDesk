const fs=require('node:fs')
const path=require('node:path')

const USER_FOLDERS=['desktop','documents','downloads','pictures']
const USER_FOLDER_SET=new Set(USER_FOLDERS)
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
   matches.push({name,folder:folderName,relativePath:rel,size,modified,safeToOpen:SAFE_OPEN_EXTENSIONS.has(ext)&&!BLOCKED_EXTENSIONS.has(ext),_mtimeMs:mtimeMs})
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

module.exports={
 USER_FOLDERS,
 SAFE_OPEN_EXTENSIONS,
 BLOCKED_EXTENSIONS,
 resolveSafeUserFile,
 searchUserFiles,
 validateHttpsUrl
}
