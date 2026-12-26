const {desktopCapturer,screen}=require('electron')
const {ask,target}=require('./agent.cjs')
const {native,perform,same,isGlobalKey,normalizeKey}=require('./control.cjs')
const {safeResizeBitmap,evaluateActionVerification,runWithVerificationLoop}=require('./verify-action.cjs')
const SELF_TITLES=new Set(['SkyDesk','SkyDesk Pointer','SkyDesk Preview'])

function formatScreenName(rawName){
 const trimmed=String(rawName||'').trim()
 if(!trimmed)return 'Entire screen'
 return /^entire screen/i.test(trimmed)?trimmed:`Entire screen · ${trimmed}`
}
function findDisplayForSource(source){
 const parts=String(source||'').split(':')
 const displayId=parts[1]
 const all=screen.getAllDisplays()
 return all.find(d=>String(d.id)===displayId)||screen.getPrimaryDisplay()
}
function displayBoundsPhysical(display){
 const rect=display.bounds
 return screen.dipToScreenRect?screen.dipToScreenRect(null,rect):{
  x:Math.round(rect.x*(display.scaleFactor||1)),
  y:Math.round(rect.y*(display.scaleFactor||1)),
  width:Math.round(rect.width*(display.scaleFactor||1)),
  height:Math.round(rect.height*(display.scaleFactor||1))
 }
}
function pointInRect(pt,rect){
 return Boolean(pt&&rect)&&pt.x>=rect.x&&pt.x<=rect.x+rect.width&&pt.y>=rect.y&&pt.y<=rect.y+rect.height
}
function frameSignature(buf){
 if(!buf||!buf.length)return ''
 let h=2166136261>>>0
 const step=Math.max(1,Math.floor(buf.length/128))
 for(let i=0;i<buf.length;i+=step){
  h^=buf[i]
  h=Math.imul(h,16777619)>>>0
 }
 return `${buf.length}:${h>>>0}`
}

function session(bar,pointer){
 const io=native()
 const hwndBuf=pointer?.getNativeWindowHandle?.()
 const pointerHwnd=hwndBuf?(hwndBuf.length>=8?Number(hwndBuf.readBigUInt64LE(0)):hwndBuf.readUInt32LE(0)):0
 let pending,timeout,showTimer=0,choices=new Map(),lastExternalHwnd=0,dodgeDepth=0,barHiddenByDodge=false
 function trackExternalHwnd(){
  try{
   const hwnd=io.active?.()
   if(!hwnd)return
   const b=io.bounds(hwnd)
   if(b&&b.pid!==process.pid)lastExternalHwnd=hwnd
  }catch{}
 }
 if(bar&&typeof bar.on==='function'){
  bar.on('blur',trackExternalHwnd)
 }
 function raisePointer(){
  if(pointer.isDestroyed())return
  pointer.setAlwaysOnTop(true,'screen-saver',1)
  if(pointerHwnd)io.raise?.(pointerHwnd)
 }
 function hidePointer(){
  clearTimeout(timeout)
  clearTimeout(showTimer)
  if(!pointer.isDestroyed())pointer.hide()
 }
 function clear(){
  pending=null
  hidePointer()
 }
 function validWindow(s){
  return /^window:\d+:/.test(s.id)&&s.name&&!SELF_TITLES.has(s.name)
 }
 function validScreen(s){
  return /^screen:\d+:/.test(s.id)&&s.name
 }
 async function list(){
  trackExternalHwnd()
  const [screens,windows]=await Promise.all([
   desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:0,height:0}}),
   desktopCapturer.getSources({types:['window'],thumbnailSize:{width:0,height:0}})
  ])
  const entries=[]
  for(const s of screens.filter(validScreen)){
   const name=formatScreenName(s.name)
   entries.push([s.id,{id:s.id,name,type:'screen',rawName:s.name,displayId:s.display_id}])
  }
  for(const w of windows.filter(validWindow)){
   entries.push([w.id,{id:w.id,name:w.name,type:'window',rawName:w.name}])
  }
  choices=new Map(entries)
  return Array.from(choices.values(),({id,name,type})=>({id,name,type}))
 }
 async function ensureChoice(source){
  let entry=choices.get(source)
  if(!entry){
   await list()
   entry=choices.get(source)
  }
  return entry
 }
 async function capture(source,signal,maxSize={width:1600,height:1000}){
  trackExternalHwnd()
  if(typeof source!=='string')throw Error('Select window')
  const entry=await ensureChoice(source)
  if(!entry)throw Error('Select window')
  if(entry.type==='screen'){
   const screens=await desktopCapturer.getSources({types:['screen'],thumbnailSize:maxSize})
   signal?.throwIfAborted()
   const match=screens.find(s=>s.id===source)
   if(!match||match.thumbnail.isEmpty())throw Error('Select window')
   const all=screen.getAllDisplays()
   const display=all.find(d=>String(d.id)===String(entry.displayId))||findDisplayForSource(source)
   const bounds=displayBoundsPhysical(display)
   return {id:0,type:'screen',display,bounds,image:match.thumbnail}
  }
  const id=Number(source.split(':')[1])
  if(!Number.isSafeInteger(id)||id<=0)throw Error('Select window')
  const bounds=io.bounds(id)
  const windows=await desktopCapturer.getSources({types:['window'],thumbnailSize:maxSize})
  signal?.throwIfAborted()
  const win=windows.find(s=>s.id===source&&s.name===entry.rawName)
  if(!win||win.thumbnail.isEmpty()||!same(bounds,io.bounds(id)))throw Error('Select window')
  const size=win.thumbnail.getSize()
  if(!size.width||!size.height||!bounds.width||!bounds.height)throw Error('Unexpected window dimensions')
  if(Math.abs(size.width/size.height/(bounds.width/bounds.height)-1)>.04)throw Error('Unexpected window dimensions')
  return {id,type:'window',bounds,image:win.thumbnail}
 }
 async function captureLiveFrame(source,signal){
  const frame=await capture(source,signal,{width:1024,height:640})
  const jpeg=frame.image.toJPEG(60)
  return {
   bounds:frame.bounds,
   type:frame.type,
   jpegBase64:jpeg.toString('base64'),
   signature:frameSignature(jpeg)
  }
 }
 function ensurePointerBounds(area){
  if(pointer.isDestroyed())return
  const cur=pointer.getBounds()
  if(cur.x!==area.x||cur.y!==area.y||cur.width!==area.width||cur.height!==area.height){
   pointer.setBounds(area)
  }
 }
 function toLocalDip(physicalPt,refDisplay){
  const dip=screen.screenToDipPoint(physicalPt)
  const display=refDisplay||screen.getDisplayNearestPoint(dip)
  const area=display.bounds
  if(!refDisplay)ensurePointerBounds(area)
  const physArea=displayBoundsPhysical(display)
  const sx=physArea.width>0?area.width/physArea.width:(1/(display.scaleFactor||1))
  const sy=physArea.height>0?area.height/physArea.height:(1/(display.scaleFactor||1))
  return {
   display,
   x:Number(((physicalPt.x-physArea.x)*sx).toFixed(2)),
   y:Number(((physicalPt.y-physArea.y)*sy).toFixed(2))
  }
 }
 function local(bounds,plan){
  const startPhys=target(bounds,plan.x,plan.y)
  const startDip=toLocalDip(startPhys)
  const payload={x:startDip.x,y:startDip.y,pulse:true,double:plan.action==='double_click'}
  if(plan.action==='drag'){
   const endPhys=target(bounds,plan.toX,plan.toY)
   const endDip=toLocalDip(endPhys,startDip.display)
   payload.to={x:endDip.x,y:endDip.y}
  }
  return payload
 }
 function indicate(point,ms,keepPending=false){
  clearTimeout(timeout)
  clearTimeout(showTimer)
  if(pointer.isDestroyed())return
  const wasHidden=!pointer.isVisible()
  pointer.setAlwaysOnTop(true,'screen-saver',1)
  pointer.showInactive()
  if(typeof pointer.moveTop==='function')pointer.moveTop()
  if(pointerHwnd)io.raise?.(pointerHwnd)
  const send=()=>{if(!pointer.isDestroyed())pointer.webContents.send('move',point)}
  if(wasHidden)showTimer=setTimeout(send,12)
  else send()
  timeout=setTimeout(keepPending?hidePointer:clear,ms)
 }
 function sendPointerImmediate(payload,forceRaise=false){
  clearTimeout(showTimer)
  if(pointer.isDestroyed())return
  if(!pointer.isVisible()){
   pointer.setAlwaysOnTop(true,'screen-saver',1)
   pointer.showInactive()
   if(typeof pointer.moveTop==='function')pointer.moveTop()
   if(pointerHwnd)io.raise?.(pointerHwnd)
  }else if(forceRaise){
   raisePointer()
  }
  pointer.webContents.send('move',payload)
 }
 function makeHooks(plan,targetBounds,endPoint,holdMs=0){
  const dragToPhys=plan.action==='drag'?(endPoint||target(targetBounds,plan.toX,plan.toY)):null
  return {
   holdMs,
   onStep(pt){
    clearTimeout(timeout)
    const mapped=toLocalDip(pt)
    const payload={x:mapped.x,y:mapped.y,immediate:true,pulse:false,hideArrow:true}
    if(dragToPhys){
     const endMapped=toLocalDip(dragToPhys,mapped.display)
     payload.to={x:endMapped.x,y:endMapped.y}
    }
    sendPointerImmediate(payload,false)
   },
   onClick(pt,action){
    clearTimeout(timeout)
    const mapped=toLocalDip(pt)
    sendPointerImmediate({x:mapped.x,y:mapped.y,immediate:true,pulse:true,double:action==='double_click',hideArrow:true},true)
    timeout=setTimeout(clear,1600)
   }
  }
 }
 function isPointUnderBar(physicalPoint){
  if(!bar||bar.isDestroyed()||(!bar.isVisible()&&!barHiddenByDodge))return false
  const barDip=bar.getBounds()
  const barPhys=screen.dipToScreenRect?screen.dipToScreenRect(bar,barDip):barDip
  return pointInRect(physicalPoint,barPhys)
 }
 async function withBarDodged(points,signal,fn){
  const list=(Array.isArray(points)?points:[points]).filter(Boolean)
  const hitBar=bar&&!bar.isDestroyed()&&(bar.isVisible()||barHiddenByDodge)&&list.some(isPointUnderBar)
  if(!hitBar)return fn()
  if(dodgeDepth===0&&bar.isVisible()){
   barHiddenByDodge=true
   bar.hide()
  }
  dodgeDepth++
  try{
   if(dodgeDepth===1)await new Promise(r=>setTimeout(r,35))
   signal?.throwIfAborted()
   return await fn()
  }finally{
   dodgeDepth=Math.max(0,dodgeDepth-1)
   if(dodgeDepth===0&&barHiddenByDodge){
    barHiddenByDodge=false
    if(bar&&!bar.isDestroyed()&&!bar.isVisible())bar.showInactive()
   }
  }
 }
 async function resolveTarget(source,plan,signal,opts={}){
  trackExternalHwnd()
  const entry=await ensureChoice(source)
  if(!entry)throw Error('Select window')
  if(plan.action==='key'||plan.action==='type_text'){
   const blockedAccelerators=opts?.blockedAccelerators
   let normalizedPlan=plan
   if(plan.action==='key'){
    const normalizedKey=normalizeKey(plan.key,{blockedAccelerators})
    if(!normalizedKey)throw Error('Invalid key')
    normalizedPlan={...plan,key:normalizedKey}
   }
   const global=plan.action==='key'&&isGlobalKey(normalizedPlan.key)
   let hwnd=io.active()
   if(global){
    const bounds=hwnd?(()=>{try{return io.bounds(hwnd)}catch{return null}})():null
    return {entry,frame:null,targetId:hwnd||0,targetBounds:bounds,normalizedPlan,isGlobal:true,shellTarget:false}
   }
   let targetBounds=hwnd?(()=>{try{return io.bounds(hwnd)}catch{return null}})():null
   if(hwnd&&targetBounds&&targetBounds.pid!==process.pid){
    lastExternalHwnd=hwnd
   }else if(lastExternalHwnd){
    try{
     const extBounds=io.bounds(lastExternalHwnd)
     if(extBounds&&extBounds.pid!==process.pid){
      hwnd=lastExternalHwnd
      targetBounds=extBounds
     }
    }catch{lastExternalHwnd=0}
   }
   if(!hwnd)throw Error('Click a target window first.')
   if(!targetBounds)targetBounds=io.bounds(hwnd)
   if(targetBounds.pid===process.pid)throw Error('Click the target window first — SkyDesk is currently focused.')
   const shellTarget=Boolean(io.isShell?.(hwnd))
   return {entry,frame:null,targetId:hwnd,targetBounds,normalizedPlan,isGlobal:false,shellTarget}
  }
  const frame=await capture(source,signal)
  signal?.throwIfAborted()
  const pt=target(frame.bounds,plan.x,plan.y)
  const plannedEnd=plan.action==='drag'?target(frame.bounds,plan.toX,plan.toY):null
  const dodgePoints=[pt,plannedEnd].filter(Boolean)
  let targetId=frame.id
  let targetBounds=frame.bounds
  let targetPoint,endPoint,shellTarget=false,samePidPopup=false
  if(frame.type==='screen'){
   const hwnd=await withBarDodged(dodgePoints,signal,async()=>io.hit(pt))
   if(!hwnd)throw Error('No window at target')
   targetId=hwnd
   targetBounds=io.bounds(hwnd)
   shellTarget=Boolean(io.isShell?.(targetId))
   try{
    const activeHwnd=io.active?.()||0
    if(activeHwnd&&activeHwnd!==targetId){
     const activeBounds=io.bounds(activeHwnd)
     samePidPopup=Boolean(activeBounds&&activeBounds.pid===targetBounds.pid&&(io.isPopup?.(targetId)||shellTarget))
    }
   }catch{}
   targetPoint=pt
   if(plan.action==='drag')endPoint=plannedEnd
  }else{
   targetPoint=pt
   if(plan.action==='drag')endPoint=plannedEnd
  }
  if(!same(targetBounds,io.bounds(targetId)))throw Error('Select window')
  return {entry,frame,targetId,targetBounds,normalizedPlan:plan,isGlobal:false,targetPoint,endPoint,dodgePoints,shellTarget,samePidPopup}
 }
 async function pointVisual(source,x,y,signal){
  trackExternalHwnd()
  const entry=await ensureChoice(source)
  if(!entry)throw Error('Select window')
  if(!Number.isInteger(x)||x<0||x>999||!Number.isInteger(y)||y<0||y>999)throw Error('Invalid target')
  let bounds
  if(entry.type==='screen'){
   const all=screen.getAllDisplays()
   const display=all.find(d=>String(d.id)===String(entry.displayId))||findDisplayForSource(source)
   bounds=displayBoundsPhysical(display)
  }else{
   const id=Number(source.split(':')[1])
   if(!Number.isSafeInteger(id)||id<=0)throw Error('Select window')
   bounds=io.bounds(id)
  }
  signal?.throwIfAborted()
  const point=local(bounds,{action:'point',x,y})
  indicate(point,4000,true)
  return true
 }
 function describeAction(plan){
  if(plan.action==='type'||plan.action==='type_text')return `Typed "${plan.text}"${plan.submit?' and pressed Enter':''}.`
  if(plan.action==='drag')return 'Drag completed.'
  if(plan.action==='double_click')return 'Double-clicked.'
  if(plan.action==='right_click')return 'Right-clicked.'
  if(plan.action==='scroll')return plan.deltaY>0?'Scrolled up.':'Scrolled down.'
  if(plan.action==='key')return `Pressed ${normalizeKey(plan.key)||plan.key}.`
  return 'Clicked.'
 }
 async function stageReview(source,plan,signal,opts={}){
  const {entry,frame,targetId,targetBounds,normalizedPlan,isGlobal,targetPoint,endPoint,shellTarget,samePidPopup}=await resolveTarget(source,plan,signal,opts)
  const hasPoint=frame&&Number.isInteger(plan.x)&&Number.isInteger(plan.y)
  const point=hasPoint?local(frame.bounds,plan):null
  pending={id:targetId,type:frame?entry.type:'key',isGlobal,bounds:targetBounds,frameBounds:frame?.bounds||null,source,image:frame?.image||null,plan:normalizedPlan,rawPlan:plan,targetPoint,endPoint,shellTarget:Boolean(shellTarget),samePidPopup:Boolean(samePidPopup),blockedAccelerators:opts?.blockedAccelerators,expires:Date.now()+20000}
  if(point)indicate(point,20000)
  return {review:true,action:plan.action,reply:plan.reply,text:plan.text||plan.key,window:entry.name,shellTarget:Boolean(shellTarget)}
 }
 async function snapshotVerificationState(source,targetId,signal){
  let activeHwnd=0,activeTitle='',targetBounds=null,frame=null,windowTitles=[]
  try{activeHwnd=io.active?.()||0}catch{}
  try{activeTitle=activeHwnd?(io.title?.(activeHwnd)||''):''}catch{}
  if(targetId){
   try{targetBounds=io.bounds(targetId)}catch{}
  }
  try{
   const sources=await desktopCapturer.getSources({types:['window'],thumbnailSize:{width:0,height:0}})
   windowTitles=sources.filter(validWindow).map(s=>s.name)
  }catch{}
  if(source){
   // Hide SkyDesk's own pointer overlay during capture so click ripples/drag lines never cause false-positive frame diffs.
   const restorePointer=Boolean(pointer&&!pointer.isDestroyed()&&pointer.isVisible())
   if(restorePointer){
    try{pointer.hide()}catch{}
   }
   try{
    if(restorePointer){
     await new Promise(r=>setTimeout(r,25))
     signal?.throwIfAborted()
    }
    const cap=await capture(source,signal,{width:640,height:400})
    frame=safeResizeBitmap(cap.image,96,60)
   }catch{}finally{
    if(restorePointer&&pointer&&!pointer.isDestroyed()&&!pointer.isVisible()){
     try{pointer.showInactive()}catch{}
    }
   }
  }
  return {activeHwnd,activeTitle,targetBounds,frame,windowTitles}
 }
 async function verifyState(source,expectedTitle,signal){
  const snap=await snapshotVerificationState(source,0,signal)
  const wanted=String(expectedTitle||'').trim()
  if(!wanted){
   return {verified:true,reason:`Current active window: "${snap.activeTitle||'Desktop'}".`,activeTitle:snap.activeTitle,windowTitles:snap.windowTitles.slice(0,15)}
  }
  const verdict=evaluateActionVerification({action:'verify',before:{activeHwnd:snap.activeHwnd,activeTitle:'',windowTitles:[]},after:snap,expectedTitle:wanted})
  return {...verdict,windowTitles:snap.windowTitles.slice(0,15)}
 }
 async function executeNow(source,plan,signal,opts={}){
  clearTimeout(timeout)
  const resolved=await resolveTarget(source,plan,signal,opts)
  const {targetId,targetBounds,normalizedPlan,targetPoint,endPoint,dodgePoints,shellTarget,samePidPopup}=resolved
  const isRetryableClick=['click','double_click','right_click','scroll'].includes(normalizedPlan.action)
  const isRetryableKey=normalizedPlan.action==='key'
  const maxAttempts=opts?.verify===false?1:(normalizedPlan.action==='scroll'?3:isRetryableClick?2:isRetryableKey?2:1)
  const normPoint=Number.isInteger(normalizedPlan.x)&&Number.isInteger(normalizedPlan.y)?{x:normalizedPlan.x,y:normalizedPlan.y}:null
  try{
   const outcome=await withBarDodged(dodgePoints,signal,()=>runWithVerificationLoop({
    signal,
    maxAttempts,
    settleMs:normalizedPlan.action==='scroll'?220:380,
    retryBackoffMs:140,
    onStatus:opts?.onVerify,
    captureState:()=>snapshotVerificationState(source,targetId,signal),
    execute:async attempt=>{
     let curBounds=targetBounds
     try{curBounds=io.bounds(targetId)}catch{}
     const holdMs=attempt===1?0:attempt===2?45:65
     const hooks=makeHooks(normalizedPlan,curBounds,endPoint,holdMs)
     await perform(io,{id:targetId,bounds:curBounds,plan:normalizedPlan,targetPoint,endPoint,shellTarget,samePidPopup,blockedAccelerators:opts?.blockedAccelerators},signal,hooks)
    },
    evaluate:(before,after)=>evaluateActionVerification({action:normalizedPlan.action,before,after,normPoint}),
    shouldRetry:(verdict,attempt)=>{
     if(verdict.verified||verdict.screenShifted||attempt>=maxAttempts)return false
     if(normalizedPlan.action==='scroll')return true
     return isRetryableClick||isRetryableKey
    }
   }))
   const base=describeAction(normalizedPlan)
   const note=outcome.verified
    ?` (Verified${outcome.attempts>1?` on try ${outcome.attempts}/${outcome.maxAttempts}`:''}: ${outcome.reason})`
    :` (Not verified after ${outcome.attempts} ${outcome.attempts===1?'attempt':'attempts'}: ${outcome.reason})`
   return opts?.structured?{text:base+note,...outcome}:base+note
  }catch(err){
   clear()
   throw err
  }
 }
 async function analyze({source,text,audio,key,signal,history,autoAct,blockedAccelerators}){
  clear()
  trackExternalHwnd()
  const entry=await ensureChoice(source)
  if(!entry)throw Error('Select window')
  const frame=await capture(source,signal)
  const plan=await ask({key,text,audio,history,signal,image:frame.image.toJPEG(85).toString('base64'),blockedAccelerators})
  signal.throwIfAborted()
  if(plan.action==='answer')return plan.reply
  if(plan.action==='point'){
   if(frame.type==='window'&&!same(frame.bounds,io.bounds(frame.id)))throw Error('Select window')
   const point=local(frame.bounds,plan)
   indicate(point,4000)
   return plan.reply
  }
  if(autoAct===true)return executeNow(source,plan,signal,{blockedAccelerators})
  return stageReview(source,plan,signal,{blockedAccelerators})
 }
 async function approve(signal,opts={}){
  const item=pending
  pending=null
  clearTimeout(timeout)
  clearTimeout(showTimer)
  if(!item||Date.now()>item.expires){
   if(!pointer.isDestroyed())pointer.hide()
   return 'Preview expired. Ask again.'
  }
  try{
   if(!item.isGlobal){
    if(item.type==='window'){
     const fresh=await capture(item.source,signal)
     if(!same(fresh.bounds,item.bounds)||!unchanged(item.image,fresh.image,item.rawPlan||item.plan)){
      hidePointer()
      return 'Window changed. No action sent.'
     }
    }else if(!same(item.bounds,io.bounds(item.id))){
     hidePointer()
     return 'Target window closed or moved. No action sent.'
    }
   }
   const blockedAccelerators=opts?.blockedAccelerators!==undefined?opts.blockedAccelerators:item.blockedAccelerators
   const isRetryableClick=['click','double_click','right_click','scroll'].includes(item.plan.action)
   const isRetryableKey=item.plan.action==='key'
   const maxAttempts=opts?.verify===false?1:(item.plan.action==='scroll'?3:isRetryableClick?2:isRetryableKey?2:1)
   const normPoint=Number.isInteger(item.plan.x)&&Number.isInteger(item.plan.y)?{x:item.plan.x,y:item.plan.y}:null
   const outcome=await withBarDodged([item.targetPoint,item.endPoint],signal,()=>runWithVerificationLoop({
    signal,
    maxAttempts,
    settleMs:item.plan.action==='scroll'?220:380,
    retryBackoffMs:140,
    onStatus:opts?.onVerify,
    captureState:()=>snapshotVerificationState(item.source,item.id,signal),
    execute:async attempt=>{
     let curBounds=item.bounds
     try{curBounds=io.bounds(item.id)}catch{}
     const holdMs=attempt===1?0:attempt===2?45:65
     const hooks=makeHooks(item.plan,curBounds,item.endPoint,holdMs)
     await perform(io,{...item,bounds:curBounds,blockedAccelerators},signal,hooks)
    },
    evaluate:(before,after)=>evaluateActionVerification({action:item.plan.action,before,after,normPoint}),
    shouldRetry:(verdict,attempt)=>{
     if(verdict.verified||verdict.screenShifted||attempt>=maxAttempts)return false
     if(item.plan.action==='scroll')return true
     return isRetryableClick||isRetryableKey
    }
   }))
   const base=describeAction(item.plan)
   const note=outcome.verified
    ?` (Verified${outcome.attempts>1?` on try ${outcome.attempts}/${outcome.maxAttempts}`:''}: ${outcome.reason})`
    :` (Not verified after ${outcome.attempts} ${outcome.attempts===1?'attempt':'attempts'}: ${outcome.reason})`
   return opts?.structured?{text:base+note,...outcome}:base+note
  }catch(err){
   clear()
   if(err?.message==='Unavailable window')return 'Target window closed or moved. No action sent.'
   throw err
  }
 }
 return {clear,list,analyze,approve,captureLiveFrame,pointVisual,stageReview,executeNow,verifyState,snapshotVerificationState,hasPending:()=>Boolean(pending)}
}
function unchanged(a,b,plan){
 const size=a.getSize(),other=b.getSize()
 if(!size.width||!size.height||size.width!==other.width||size.height!==other.height)return false
 const pixels=a.toBitmap(),next=b.toBitmap()
 const p=target({x:0,y:0,...size},plan.x,plan.y)
 let changed=0
 for(let i=0;i<pixels.length;i+=4){
  if(Math.abs(pixels[i]-next[i])+Math.abs(pixels[i+1]-next[i+1])+Math.abs(pixels[i+2]-next[i+2])<60)continue
  if(Math.abs(i/4%size.width-p.x)<22&&Math.abs(Math.floor(i/4/size.width)-p.y)<22)return false
  if(++changed>size.width*size.height*.008)return false
 }
 return true
}
module.exports={session,unchanged,frameSignature,formatScreenName,pointInRect}
