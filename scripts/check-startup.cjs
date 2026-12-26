const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {spawn}=require('node:child_process')

const root=path.resolve(__dirname,'..')
const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'skydesk-startup-'))
const electron=require('electron')

function collect(args,{marker,timeout=35000}={}){
 return new Promise(resolve=>{
  const log=path.join(scratch,marker?'app-chromium.log':'probe-chromium.log')
  const env={...process.env,ELECTRON_ENABLE_LOGGING:'1',ELECTRON_LOG_FILE:log}
  delete env.ELECTRON_RUN_AS_NODE
  if(marker)env.SKYDESK_STARTUP_STATUS_FILE=marker
  else delete env.SKYDESK_STARTUP_STATUS_FILE
  let output='',settled=false,timedOut=false
  const child=spawn(electron,args,{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']})
  function finish(code,error){
   if(settled)return
   settled=true;clearTimeout(timer);clearTimeout(hardTimer)
   let chromium='';try{chromium=fs.readFileSync(log,'utf8').slice(-4000)}catch{}
   resolve({code,error,output,chromium,timedOut})
  }
  const timer=setTimeout(()=>{timedOut=true;try{child.kill()}catch{}},timeout)
  const hardTimer=setTimeout(()=>finish(null,'process did not exit after deadline'),timeout+3000)
  const append=buf=>{output=(output+String(buf)).slice(-12000)}
  child.stdout.on('data',append);child.stderr.on('data',append)
  child.on('error',err=>finish(null,err.message))
  child.on('close',code=>finish(code))
 })
}
function status(file){try{return fs.readFileSync(file,'utf8').trim()}catch{return 'not reached'}}
function describe(result){return result.timedOut?'timed out':result.code===null?(result.error||'no exit code'):`exit ${result.code} (0x${(result.code>>>0).toString(16).padStart(8,'0')})`}
async function cleanupScratch(dir,timeoutMs=5000){
 const deadline=Date.now()+timeoutMs
 for(;;){
  try{
   await fs.promises.rm(dir,{recursive:true,force:true})
   if(!fs.existsSync(dir))return
  }catch(err){
   if(Date.now()>=deadline){
    console.error('Warning: failed to remove temporary directory:',dir,err.message)
    return
   }
  }
  if(Date.now()>=deadline)return
  await new Promise(resolve=>setTimeout(resolve,100))
 }
}
async function main(){
 const marker=path.join(scratch,'app-status.txt')
 const app=await collect([root,'--isolated-check'],{marker})
 console.log('SkyDesk startup:',describe(app),'| last milestone:',status(marker))
 if(app.output)console.log(app.output)
 if(app.code===0&&status(marker)==='passed'){
  await cleanupScratch(scratch)
  console.log('Hidden Electron check passed.')
  return
 }
 if(app.chromium)console.error(app.chromium)
 // Reproduce the runtime independently of SkyDesk and all its dependencies.
 const probe=path.join(scratch,'probe');fs.mkdirSync(probe)
 const probeMarker=path.join(probe,'status.txt')
 fs.writeFileSync(path.join(probe,'package.json'),JSON.stringify({main:'main.cjs'}))
 fs.writeFileSync(path.join(probe,'main.cjs'),`const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(probeMarker)},'entry reached');const {app}=require('electron');app.whenReady().then(()=>{fs.writeFileSync(${JSON.stringify(probeMarker)},'ready');app.exit(0)});`)
 const result=await collect([probe],{timeout:12000})
 console.log('Independent Electron probe:',describe(result),'| last milestone:',status(probeMarker))
 if(result.output)console.log(result.output)
 if(result.chromium)console.error(result.chromium)
 if(status(marker)==='not reached'&&status(probeMarker)==='not reached')console.error('BLOCKED: Electron failed before either JavaScript entry point. Run from an interactive Windows session; app-level startup fixes cannot be validated here.')
 else console.error('FAIL: inspect the reported SkyDesk startup milestone and logs.')
 console.error('Diagnostic directory:',scratch)
 process.exitCode=1
}
main().catch(err=>{console.error(err.message);process.exitCode=1})
