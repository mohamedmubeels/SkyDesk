const checking=process.argv.includes('--isolated-check') && !require('electron').app.isPackaged
const {app,BrowserWindow,globalShortcut,screen,ipcMain,shell}=require('electron')
const {execFile}=require('node:child_process')
const fs=require('node:fs')
const path=require('node:path')
const {place,intent}=require('./logic.cjs')
let bar,pointer,request,key='',size=[580,100],timer
function position(){
 const area=screen.getPrimaryDisplay().workArea
 bar.setBounds(place(area,...size))
 pointer.setBounds(area)
}
function show(){
 if(bar.isMinimized()) bar.restore()
 position()
 bar.show()
 bar.webContents.send('expand')
}
function stop(){
 request?.abort()
 clearTimeout(timer)
 pointer.hide()
 bar.webContents.send('stop')
}
function windowFor(file,extra={}){
 const w=new BrowserWindow({show:false,transparent:true,frame:false,resizable:false,alwaysOnTop:true,
   webPreferences:{preload:path.join(__dirname,'bridge.cjs'),sandbox:true,contextIsolation:true},...extra})
 w.setAlwaysOnTop(true,'screen-saver')
 w.webContents.setWindowOpenHandler(()=>({action:'deny'}))
 w.webContents.on('will-navigate',event=>event.preventDefault())
 w.loadFile(file)
 return w
}
if(checking) app.setPath('userData',fs.mkdtempSync(path.join(app.getPath('temp'),'desk-preview-')))
if(!app.requestSingleInstanceLock()) app.quit()
else{
 app.on('second-instance',()=>{if(bar)show()})
 app.whenReady().then(()=>{
  bar=windowFor('bar.html')
  pointer=windowFor('pointer.html',{focusable:false,skipTaskbar:true})
  pointer.setIgnoreMouseEvents(true)
  bar.on('closed',()=>app.quit())
  if(checking){
   const assert=require('node:assert/strict')
   setTimeout(()=>app.exit(2),10000)
   Promise.all([bar,pointer].map(w=>new Promise(resolve=>w.webContents.once('did-finish-load',resolve))))
   .then(async()=>{
    position()
    assert(bar.isAlwaysOnTop() && pointer.isAlwaysOnTop())
    assert(!bar.isVisible() && !pointer.isVisible())
    assert(await bar.webContents.executeJavaScript("typeof desk.ask==='function' && document.querySelectorAll('form').length===1"))
    pointer.webContents.send('move')
    assert(await pointer.webContents.executeJavaScript("document.getAnimations().length===1"))
    console.log('Hidden Electron check passed')
    app.exit(0)
   }).catch(err=>{console.error(err);app.exit(1)})
   return
  }
  bar.once('ready-to-show',()=>{position();bar.showInactive()})
  for(const event of ['display-added','display-removed','display-metrics-changed']) screen.on(event,position)
  globalShortcut.register('Control+Space',show)
  ipcMain.on('size',(e,h)=>{
   if(e.sender!==bar.webContents || !Number.isFinite(h))return
   size=[h===0?86:580,h===0?86:Math.min(450,Math.max(94,Math.ceil(h)))]
   position()
  })
  ipcMain.on('stop',stop)
  ipcMain.on('quit',()=>app.quit())
  ipcMain.on('key',(e,k)=>{if(e.sender===bar.webContents)key=k.trim()})
  ipcMain.handle('ask',async function answer(e,{text,audio}){
   if(e.sender!==bar.webContents)return
   const op=intent(text)
   if(op==='demo'){
    clearTimeout(timer)
    pointer.showInactive()
    pointer.webContents.send('move')
    timer=setTimeout(()=>pointer.hide(),2800)
    return 'Watch the black pointer. Your mouse stays free.'
   }
   try{
    if(op==='chrome'){
     const exe=[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]
      .filter(Boolean).map(d=>path.join(d,'Google','Chrome','Application','chrome.exe')).find(f=>fs.existsSync(f))
     if(!exe)return 'Chrome was not found in a standard installation folder.'
     const child=execFile(exe,[])
     await require('node:events').once(child,'spawn')
     return 'Started Chrome.'
    }
    if(op==='sheets'){
     const url='https://sheets.google.com/'
     await shell.openExternal(url)
     return 'Sent the page to your default browser.'
    }
    if(op==='paint'){
     const child=execFile(path.join(process.env.SystemRoot,'System32','mspaint.exe'),[])
     await require('node:events').once(child,'spawn')
     return 'Started Paint.'
    }
    if(!key)return 'Open Settings and enter a Gemini key for this session.'
    request?.abort()
    const current=request=new AbortController()
    const part=audio?{inlineData:{mimeType:'audio/wav',data:audio}}:{text}
    const response=await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',{
     method:'POST',signal:AbortSignal.any([request.signal,AbortSignal.timeout(25000)]),
     headers:{'content-type':'application/json','x-goog-api-key':key},
     body:JSON.stringify({systemInstruction:{parts:[{text:(audio?'If the entire recording is exactly a request to open Chrome, Paint, or Google Sheets, or demo cursor, return CMD: followed by the literal verbatim English transcript only. Otherwise answer the question. ':'')+'Reply briefly in English. You cannot see or operate the desktop. Never claim an action was performed.'}]},contents:[{parts:[part]}]})
    })
    if(!response.ok)return 'Gemini returned '+response.status+'. Check your key, model access and quota.'
    const reply=(await response.json()).candidates?.[0]?.content?.parts?.map(p=>p.text).join(' ')||'No answer returned.'
    if(current.signal.aborted)return ''
    if(audio && reply.startsWith('CMD:')){
     const command=reply.slice(4).trim()
     if(intent(command)!=='ask')return answer(e,{text:command})
     return 'I heard: '+command+'. Please repeat as a short command.'
    }
    return reply
   }catch{return 'Could not complete the request. Try again.'}
  })
 })
}


