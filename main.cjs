const electron=require('electron')
const {app,BrowserWindow,globalShortcut,screen,ipcMain,shell,session}=electron
const checking=process.argv.includes('--isolated-check')&&!app.isPackaged
const {execFile}=require('node:child_process')
const {once}=require('node:events')
const fs=require('node:fs')
const path=require('node:path')
const {place,intent}=require('./logic.cjs')
const {MAX_TEXT,MAX_AUDIO_BASE64}=require('./agent.cjs')
const {MAX_LIVE_AUDIO_CHUNK_BASE64,createLiveSession,redactSecrets}=require('./live.cjs')

let bar,pointer,request,desktop,timer,tempUserData,liveSession
let liveGen=0
let key=process.env.GEMINI_API_KEY?.trim()||''
let keySource=key?'env':'none'
let size=[580,104]

function cleanupTemp(){
 if(!tempUserData)return
 const dir=tempUserData
 tempUserData=null
 try{fs.rmSync(dir,{recursive:true,force:true})}catch{}
}
function alive(w){return Boolean(w&&!w.isDestroyed())}
function sendKeyStatus(){
 if(alive(bar))bar.webContents.send('key-status',{source:keySource})
}
function position(syncPointer=true){
 if(!alive(bar))return
 const area=screen.getDisplayMatching(bar.getBounds()).workArea
 bar.setBounds(place(area,...size))
 if(syncPointer&&alive(pointer)&&!pointer.isVisible())pointer.setBounds(area)
}
function show(){
 if(!alive(bar))return
 if(bar.isMinimized())bar.restore()
 position()
 bar.show()
 bar.focus()
 if(bar.webContents.isLoading())bar.webContents.once('did-finish-load',()=>{if(alive(bar))bar.webContents.send('expand')})
 else bar.webContents.send('expand')
}
function closeLiveSession(){
 liveGen++
 const active=liveSession
 liveSession=null
 active?.close()
}
function stop(){
 request?.abort()
 closeLiveSession()
 desktop?.clear()
 clearTimeout(timer)
 if(alive(pointer))pointer.hide()
 if(alive(bar))bar.webContents.send('stop')
}
function windowFor(file,extra={}){
 const w=new BrowserWindow({
  show:false,transparent:true,frame:false,resizable:false,alwaysOnTop:true,
  webPreferences:{preload:path.join(__dirname,'bridge.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false},
  ...extra
 })
 w.setAlwaysOnTop(true,'screen-saver')
 w.webContents.setWindowOpenHandler(()=>({action:'deny'}))
 w.webContents.on('will-navigate',event=>event.preventDefault())
 w.webContents.on('will-redirect',event=>event.preventDefault())
 w.loadFile(file)
 return w
}
async function launchDetached(exe){
 const child=execFile(exe,[],{stdio:'ignore',detached:true})
 await once(child,'spawn')
 child.on('error',()=>{})
 child.unref()
}
function findChrome(){
 return [process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]
  .filter(Boolean).map(d=>path.join(d,'Google','Chrome','Application','chrome.exe')).find(f=>fs.existsSync(f))
}
function findPaint(){
 const candidates=[]
 if(process.env.SystemRoot)candidates.push(path.join(process.env.SystemRoot,'System32','mspaint.exe'))
 if(process.env.LOCALAPPDATA)candidates.push(path.join(process.env.LOCALAPPDATA,'Microsoft','WindowsApps','mspaint.exe'))
 return candidates.find(f=>fs.existsSync(f))
}
async function runAllowlistedCommand(op){
 if(op==='demo'){
  clearTimeout(timer)
  position()
  if(alive(pointer)){
   pointer.showInactive()
   pointer.webContents.send('move')
   timer=setTimeout(()=>{if(alive(pointer))pointer.hide()},2800)
  }
  return 'Watch the black pointer. Your mouse stays free.'
 }
 if(op==='chrome'){
  const exe=findChrome()
  if(!exe)return 'Chrome was not found in a standard installation folder.'
  await launchDetached(exe)
  return 'Started Chrome.'
 }
 if(op==='sheets'){
  await shell.openExternal('https://sheets.google.com/')
  return 'Sent the page to your default browser.'
 }
 if(op==='paint'){
  const exe=findPaint()
  if(!exe)return 'Paint was not found on this Windows installation.'
  await launchDetached(exe)
  return 'Started Paint.'
 }
 return ''
}

if(checking){
 tempUserData=fs.mkdtempSync(path.join(app.getPath('temp'),'desk-preview-'))
 app.setPath('userData',tempUserData)
}
app.on('will-quit',()=>{
 globalShortcut.unregisterAll()
 cleanupTemp()
})

if(!app.requestSingleInstanceLock()){
 cleanupTemp()
 app.quit()
}else{
 app.on('second-instance',()=>{if(alive(bar))show()})
 app.whenReady().then(()=>{
  session.defaultSession.setPermissionCheckHandler((wc,permission)=>wc===bar?.webContents&&permission==='media')
  session.defaultSession.setPermissionRequestHandler((wc,permission,callback,details)=>{
   const ok=wc===bar?.webContents&&permission==='media'&&(!details?.mediaTypes||details.mediaTypes.every(t=>t==='audio'))
   callback(Boolean(ok))
  })
  bar=windowFor('bar.html',{...place(screen.getPrimaryDisplay().workArea,...size)})
  pointer=windowFor('pointer.html',{focusable:false,skipTaskbar:true})
  pointer.setIgnoreMouseEvents(true)
  bar.on('closed',()=>{closeLiveSession();app.quit()})
  if(checking){
   const assert=require('node:assert/strict')
   const consoleErrors=[]
   for(const w of [bar,pointer]){
    w.webContents.on('console-message',(details,...rest)=>{
     const isError=typeof details?.level==='string'?details.level==='error':typeof rest[0]==='object'&&rest[0]!==null?rest[0].level==='error':rest[0]>=3
     if(isError)consoleErrors.push(details?.message??rest[0]?.message??rest[1])
    })
   }
   const guard=setTimeout(()=>{cleanupTemp();app.exit(2)},25000)
   Promise.all([bar,pointer].map(w=>new Promise(resolve=>w.webContents.once('did-finish-load',resolve))))
   .then(async()=>{
    clearTimeout(guard)
    position()
    sendKeyStatus()
    const {unchanged}=require('./screen.cjs')
    const frame=await bar.webContents.capturePage()
    assert(!frame.isEmpty())
    assert(unchanged(frame,frame,{x:500,y:500}))
    require('./control.cjs').native()
    assert(bar.isAlwaysOnTop()&&pointer.isAlwaysOnTop())
    assert(!bar.isVisible()&&!pointer.isVisible())
    assert(await bar.webContents.executeJavaScript("typeof desk.ask==='function' && document.querySelectorAll('form').length===1"))
    pointer.webContents.send('move')
    await pointer.webContents.executeJavaScript('new Promise(r=>requestAnimationFrame(()=>r()))')
    assert(await pointer.webContents.executeJavaScript("document.getElementById('arrow').getAnimations().length<=1"))
    assert.deepEqual(consoleErrors,[],'Console errors: '+consoleErrors.join('; '))
    console.log('Hidden Electron check passed')
    cleanupTemp()
    app.exit(0)
   }).catch(err=>{
    clearTimeout(guard)
    console.error(err)
    cleanupTemp()
    app.exit(1)
   })
   return
  }
  bar.once('ready-to-show',()=>{position();bar.showInactive()})
  for(const event of ['display-added','display-removed','display-metrics-changed'])screen.on(event,()=>position())
  ipcMain.on('monitor',e=>{
   if(!alive(bar)||e.sender!==bar.webContents)return
   const displays=screen.getAllDisplays()
   if(displays.length<2)return
   const index=displays.findIndex(d=>d.id===screen.getDisplayMatching(bar.getBounds()).id)
   bar.setBounds(place(displays[(index+1)%displays.length].workArea,...size))
   position()
  })
  desktop=require('./screen.cjs').session(bar,pointer)
  const shortcuts={show:globalShortcut.register('Control+Space',show),stop:globalShortcut.register('Control+Shift+Space',stop)}
  bar.webContents.on('did-finish-load',()=>{
   bar.webContents.send('shortcuts',shortcuts)
   sendKeyStatus()
  })
  bar.on('restore',()=>{position();bar.webContents.send('expand')})
  for(const w of [bar,pointer]){
   let lastCrash=0
   w.webContents.on('render-process-gone',()=>{
    request?.abort()
    closeLiveSession()
    desktop.clear()
    if(Date.now()-lastCrash<10000){app.quit();return}
    lastCrash=Date.now()
    if(w===bar){
     size=[580,104]
     w.webContents.once('did-finish-load',show)
    }else if(alive(bar))bar.webContents.send('stop')
    if(alive(w))w.reload()
   })
  }
  ipcMain.handle('windows',e=>alive(bar)&&e.sender===bar.webContents?desktop.list():[])
  ipcMain.handle('approve',async e=>{
   if(!alive(bar)||e.sender!==bar.webContents)return
   request?.abort()
   request=new AbortController()
   try{return await desktop.approve(request.signal)}
   catch{return 'Stopped. Check the target before trying again.'}
  })
  let history=[],context=null
  ipcMain.on('size',(e,h)=>{
   if(!alive(bar)||e.sender!==bar.webContents||!Number.isFinite(h))return
   size=[h===0?92:580,h===0?92:Math.min(500,Math.max(96,Math.ceil(h)))]
   position(false)
  })
  ipcMain.on('stop',stop)
  ipcMain.on('quit',()=>app.quit())
  ipcMain.on('key',(e,k)=>{
   if(!alive(bar)||e.sender!==bar.webContents||typeof k!=='string')return
   key=k.trim()
   keySource=key?'session':'none'
   sendKeyStatus()
  })
  ipcMain.handle('ask',async function answer(e,payload){
   if(!alive(bar)||e.sender!==bar.webContents)return
   if(!payload||typeof payload!=='object')return 'Invalid request.'
   const text=typeof payload.text==='string'?payload.text:''
   const audio=typeof payload.audio==='string'?payload.audio:''
   const source=typeof payload.source==='string'?payload.source:''
   const search=payload.search===true
   if(text.length>MAX_TEXT)return 'Prompt is too long (maximum '+MAX_TEXT+' characters).'
   if(audio.length>MAX_AUDIO_BASE64)return 'Audio recording is too large. Try a shorter clip.'
   desktop.clear()
   clearTimeout(timer)
   if(context!==source){history=[];context=source}
   const op=intent(text)
   if(op!=='ask'){
    try{return await runAllowlistedCommand(op)}
    catch{return 'Could not complete the request. Try again.'}
   }
   try{
    if(!key)return 'Open Settings and enter a Gemini key for this session.'
    if(!audio&&!text.trim())return 'Type a question or record voice input first.'
    request?.abort()
    const current=request=new AbortController()
    const web=!source&&(search||/^(search online|search the web|look up|latest news|weather in)\b/i.test(text.trim()))
    const args={key,text,audio,source,search:web,signal:current.signal,history}
    const reply=source?await desktop.analyze(args):await require('./agent.cjs').ask(args)
    current.signal.throwIfAborted()
    if(source||web)return reply
    if(audio&&/^CMD:\s*/i.test(reply.trimStart())){
     const command=reply.trimStart().replace(/^CMD:\s*/i,'').trim()
     if(intent(command)!=='ask')return answer(e,{text:command})
     return 'I heard: '+command+'. Please repeat as a short command.'
    }
    if(text)history=[...history,{role:'user',text},{role:'model',text:reply}].slice(-8)
    return reply
   }catch(error){
    if(error?.name==='AbortError')return ''
    if(error?.name==='TimeoutError')return 'Request timed out. Try again.'
    if(error?.message&&/^Gemini returned [0-9]+$/.test(error.message))return error.message+'. Check key, model and quota.'
    return source?'Screen request stopped. Reselect a visible window and retry.':'Could not complete the request. Try again.'
   }
  })
  ipcMain.handle('live-start',async(e,opts)=>{
   if(!alive(bar)||e.sender!==bar.webContents)return {ok:false,error:'Window unavailable.'}
   const gen=++liveGen
   request?.abort()
   desktop?.clear()
   clearTimeout(timer)
   if(alive(pointer))pointer.hide()
   if(liveSession){
    const prev=liveSession
    liveSession=null
    prev.close()
   }
   if(opts?.source)return {ok:false,error:'Window sharing uses turn-based voice for reviewed actions.'}
   if(!key)return {ok:false,error:'Open Settings and enter a Gemini key for this session.'}
   const useSearch=opts?.search===true
   const systemInstruction='Respond concisely in English. You have no screen access in live voice chat; if asked to inspect or act on a window, suggest selecting a window in SkyDesk. Never claim to have operated a computer unless a tool succeeds. Only call run_desktop_command when the user explicitly asks to demo cursor, open Chrome, open Paint, or open Google Sheets.'+(useSearch?' Use Google Search for current or web questions.':'')
   const tools=[
    {
     functionDeclarations:[
      {
       name:'run_desktop_command',
       description:'Execute an allowlisted desktop command ONLY when explicitly requested: demo cursor, open Chrome, open Paint, or open Google Sheets.',
       parameters:{
        type:'OBJECT',
        properties:{
         command:{
          type:'STRING',
          description:'Command phrase: "demo cursor", "open Chrome", "open Paint", or "open Google Sheets".'
         }
        },
        required:['command']
       }
      }
     ]
    }
   ]
   if(useSearch)tools.push({googleSearch:{}})
   const session=createLiveSession({
    key,
    systemInstruction,
    tools,
    onEvent:ev=>{
     if(gen!==liveGen||!alive(bar))return
     if(ev.type==='tool-call'){
      Promise.all((ev.functionCalls||[]).map(async fc=>{
       if(fc?.name!=='run_desktop_command'){
        return {id:fc?.id,name:fc?.name||'unknown',response:{result:'Unsupported tool.'}}
       }
       const cmd=typeof fc.args?.command==='string'?fc.args.command:''
       const op=intent(cmd)
       let result
       if(op==='ask'){
        result='Command not allowlisted. Only demo cursor, open Chrome, open Paint, or open Google Sheets are allowed.'
       }else{
        try{result=await runAllowlistedCommand(op)}
        catch{result='Could not complete the desktop command.'}
       }
       if(gen===liveGen&&alive(bar)){
        bar.webContents.send('live-event',{type:'status',text:result})
       }
       return {id:fc.id,name:fc.name,response:{result}}
      })).then(responses=>{
       if(gen===liveGen&&session.isReady())session.sendToolResponse(responses)
      }).catch(()=>{})
      return
     }
     if(ev.type==='error'||ev.type==='closed'){
      if(liveSession===session)liveSession=null
     }
     bar.webContents.send('live-event',ev)
    }
   })
   liveSession=session
   try{
    await session.start()
   }catch(err){
    if(liveSession===session)liveSession=null
    session.close()
    if(gen!==liveGen)return {ok:false,error:'Stopped.'}
    return {ok:false,error:redactSecrets(err?.message||'Could not start live voice.')}
   }
   if(gen!==liveGen||!alive(bar)){
    session.close()
    if(liveSession===session)liveSession=null
    return {ok:false,error:'Stopped.'}
   }
   return {ok:true}
  })
  ipcMain.on('live-audio',(e,b64)=>{
   if(!alive(bar)||e.sender!==bar.webContents)return
   if(typeof b64!=='string'||!b64.length||b64.length>MAX_LIVE_AUDIO_CHUNK_BASE64)return
   if(liveSession?.isReady())liveSession.sendAudio(b64)
  })
  ipcMain.on('live-audio-end',e=>{
   if(!alive(bar)||e.sender!==bar.webContents)return
   if(liveSession?.isReady())liveSession.sendAudioEnd()
  })
  ipcMain.on('live-text',(e,text)=>{
   if(!alive(bar)||e.sender!==bar.webContents)return
   if(typeof text!=='string'||!text.trim()||text.length>MAX_TEXT)return
   if(liveSession?.isReady())liveSession.sendText(text)
  })
  ipcMain.on('live-stop',e=>{
   if(!alive(bar)||e.sender!==bar.webContents)return
   closeLiveSession()
  })
 })
}
