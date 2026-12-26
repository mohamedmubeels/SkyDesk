const fs=require('node:fs')
const path=require('node:path')
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads')
const {USER_FOLDERS,resolveAnyFile,resolveApplication,searchUserFiles}=require('./files.cjs')

function listFolder(folder,roots){
 const name=String(folder||'').trim().toLowerCase()
 if(!USER_FOLDERS.includes(name))return {error:'Allowed folders: '+USER_FOLDERS.join(', ')+'.'}
 const dir=roots?.[name]
 if(!dir)return {error:'Folder unavailable.'}
 try{
  const items=fs.readdirSync(dir,{withFileTypes:true}).slice(0,40).map(ent=>{
   let size
   if(ent.isFile())try{size=fs.statSync(path.join(dir,ent.name)).size}catch{}
   return {name:ent.name,type:ent.isDirectory()?'folder':'file',...(size!==undefined?{size}:{})}
  })
  return {folder:name,items,note:'Read-only listing of up to 40 entries; file contents are never read or deleted.'}
 }catch{return {error:'Could not list that folder.'}}
}
const operations={resolveApplication,resolveAnyFile,searchUserFiles,listFolder}
if(!isMainThread){
 try{
  if(!Object.hasOwn(operations,workerData.operation))throw Error('Unknown file operation')
  parentPort.postMessage({ok:true,value:operations[workerData.operation](...workerData.args)})
 }catch(err){parentPort.postMessage({ok:false,error:err?.message||'File operation failed'})}
}

let activeWorkers=0
function runFileOperation(operation,args=[],signal,timeoutMs=10000){
 if(!Object.hasOwn(operations,operation))return Promise.reject(Error('Unknown file operation'))
 if(signal?.aborted)return Promise.reject(signal.reason)
 if(activeWorkers>=2)return Promise.reject(Error('File service is busy; wait before trying again.'))
 return new Promise((resolve,reject)=>{
  let worker
  try{
   // Electron-builder unpacks this module and its dependency for Node worker loading.
   const entry=__filename.replace(/app\.asar([\\/])/i,'app.asar.unpacked$1')
   worker=new Worker(entry,{workerData:{operation,args}})
  }catch(err){reject(err);return}
  activeWorkers++
  let settled=false,released=false
  const releaseSlot=()=>{if(released)return;released=true;activeWorkers=Math.max(0,activeWorkers-1)}
  const finish=(err,value)=>{
   if(settled)return
   settled=true;releaseSlot();clearTimeout(timer);signal?.removeEventListener('abort',abort)
   if(err){worker.terminate().catch(()=>{});reject(err)}else resolve(value)
  }
  const abort=()=>finish(signal.reason)
  const timer=setTimeout(()=>finish(Object.assign(Error('File operation timed out. No launch was requested.'),{name:'TimeoutError'})),timeoutMs)
  worker.once('message',msg=>msg?.ok?finish(null,msg.value):finish(Error(msg?.error||'File operation failed')))
  worker.once('error',err=>finish(err))
  worker.once('exit',()=>{releaseSlot();if(!settled)finish(Error('File worker exited without a result'))})
  signal?.addEventListener('abort',abort,{once:true})
  if(signal?.aborted)abort()
 })
}
module.exports={runFileOperation}
