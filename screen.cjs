const {desktopCapturer,screen}=require('electron')
const {createHash}=require('node:crypto')
const {inspectAccessiblePoint,assessAccessiblePoint,verifyAccessibleTransition,findAccessibleTargets,selectAccessibleTarget,exactAccessibleIdentity,namedControl}=require('./accessibility.cjs')
const {captureWithDeadline,assertFrameCurrent}=require('./reliability.cjs')
const {runDesktopTask}=require('./task-runner.cjs')
const {ask,target,groundingCrop,cropPointToScreen}=require('./agent.cjs')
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
 return all.find(d=>String(d.id)===displayId)
}
function displayBoundsPhysical(display){
 if(!display)throw Error('Shared display disconnected. Reselect a screen.')
 const rect=display.bounds
 if(screen.dipToScreenRect)return screen.dipToScreenRect(null,rect)
 if(display.scaleFactor===1)return {...rect}
 throw Error('Physical display mapping unavailable. Reselect screen.')
}
function pointInRect(pt,rect){
 return Boolean(pt&&rect)&&pt.x>=rect.x&&pt.x<rect.x+rect.width&&pt.y>=rect.y&&pt.y<rect.y+rect.height
}
function frameSignature(buf){
 if(!buf||!buf.length)return ''
 return createHash('sha256').update(buf).digest('hex')
}

function session(bar,pointer){
 const io=native()
 const hwndBuf=pointer?.getNativeWindowHandle?.()
 const pointerHwnd=hwndBuf?(hwndBuf.length>=8?Number(hwndBuf.readBigUInt64LE(0)):hwndBuf.readUInt32LE(0)):0
 let actionBusy=false,pointerGeneration=0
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
  pointerGeneration++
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
   captureWithDeadline(()=>desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:0,height:0}})),
   captureWithDeadline(()=>desktopCapturer.getSources({types:['window'],thumbnailSize:{width:0,height:0}}))
  ])
  const entries=[]
  for(const s of screens.filter(validScreen)){
   const name=formatScreenName(s.name)
   entries.push([s.id,{id:s.id,name,type:'screen',rawName:s.name,displayId:s.display_id}])
  }
  for(const w of windows.filter(validWindow)){
   let pid
   try{pid=io.bounds(Number(w.id.split(':')[1])).pid}catch{}
   entries.push([w.id,{id:w.id,name:w.name,type:'window',rawName:w.name,pid}])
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
  // Never ground actions on our transient click ripple/preview overlay.
  const restore=Boolean(pointer&&!pointer.isDestroyed()&&pointer.isVisible())
  const generation=pointerGeneration
  if(restore)pointer.hide()
  try{
   if(restore)await new Promise(resolve=>setTimeout(resolve,25))
   signal?.throwIfAborted()
   return await captureRaw(source,signal,maxSize)
  }finally{
   if(restore&&generation===pointerGeneration&&!pointer.isDestroyed()&&!pointer.isVisible()&&!signal?.aborted)pointer.showInactive()
  }
 }
 async function captureRaw(source,signal,maxSize){
  const capturedAt=Date.now()
  signal?.throwIfAborted()
  trackExternalHwnd()
  if(typeof source!=='string')throw Error('Select window')
  const entry=await ensureChoice(source)
  if(!entry)throw Error('Select window')
  if(entry.type==='screen'){
   const screens=await captureWithDeadline(()=>desktopCapturer.getSources({types:['screen'],thumbnailSize:maxSize}),signal)
   signal?.throwIfAborted()
   const match=screens.find(s=>s.id===source)
   if(!match||match.thumbnail.isEmpty())throw Error('Select window')
   const all=screen.getAllDisplays()
   const display=entry.displayId?all.find(d=>String(d.id)===String(entry.displayId)):findDisplayForSource(source)
   const bounds=displayBoundsPhysical(display)
   if(match.display_id&&String(match.display_id)!==String(display.id))throw Error('Shared display mapping changed. Reselect screen.')
   const size=match.thumbnail.getSize()
   if(!size.width||!size.height||Math.abs(size.width/size.height/(bounds.width/bounds.height)-1)>.04)throw Error('Screen image aspect ratio does not match its physical display. Reselect screen.')
   let barBounds=null
   if(bar&&!bar.isDestroyed()&&bar.isVisible())barBounds=screen.dipToScreenRect?screen.dipToScreenRect(bar,bar.getBounds()):bar.getBounds()
   return {id:0,type:'screen',source,capturedAt,display,bounds,image:match.thumbnail,foreground:lastExternalHwnd,barBounds}
  }
  const id=Number(source.split(':')[1])
  if(!Number.isSafeInteger(id)||id<=0)throw Error('Select window')
  const bounds=io.bounds(id)
  const windows=await captureWithDeadline(()=>desktopCapturer.getSources({types:['window'],thumbnailSize:maxSize}),signal)
  signal?.throwIfAborted()
  const win=windows.find(s=>s.id===source&&validWindow(s))
  if(entry.pid!==undefined&&entry.pid!==bounds.pid)throw Error('Selected window identity changed. Reselect window.')
  entry.pid=bounds.pid
  if(!win||win.thumbnail.isEmpty()||!same(bounds,io.bounds(id)))throw Error('Select window')
  const size=win.thumbnail.getSize()
  if(!size.width||!size.height||!bounds.width||!bounds.height)throw Error('Unexpected window dimensions')
  if(Math.abs(size.width/size.height/(bounds.width/bounds.height)-1)>.04)throw Error('Unexpected window dimensions')
  return {id,type:'window',source,capturedAt,bounds,image:win.thumbnail,foreground:lastExternalHwnd}
 }
 async function captureLiveFrame(source,signal){
  const frame=await capture(source,signal)
  const jpeg=frame.image.toJPEG(75)
  return {
   reference:frame,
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
 function local(bounds,plan,physicalPoint){
  const startPhys=physicalPoint||target(bounds,plan.x,plan.y)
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
  pointerGeneration++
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
  pointerGeneration++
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
  if(!physicalPoint||!bar||bar.isDestroyed()||(!bar.isVisible()&&!barHiddenByDodge))return false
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
 async function inspectTargetPoint(point,signal){
  const generation=pointerGeneration
  const restore=Boolean(pointer&&!pointer.isDestroyed()&&pointer.isVisible())
  if(restore)pointer.hide()
  try{return await inspectAccessiblePoint(point,signal)}finally{
   if(restore&&generation===pointerGeneration&&!pointer.isDestroyed()&&!pointer.isVisible()&&!signal?.aborted)pointer.showInactive()
  }
 }
 const targetActions=new Set(['click','double_click','right_click','type'])
 function targetChanged(message){return Object.assign(Error(message),{code:'STALE_FRAME'})}
 function atPoint(plan,frame,point){
  return {...plan,x:Math.round((point.x-frame.bounds.x)*999/Math.max(1,frame.bounds.width-1)),y:Math.round((point.y-frame.bounds.y)*999/Math.max(1,frame.bounds.height-1))}
 }
 async function resolveTarget(source,plan,signal,opts={}){
  trackExternalHwnd()
  const entry=await ensureChoice(source)
  if(!entry)throw Error('Select window')
  if(plan.action==='key'||plan.action==='type_text'){
   if(opts.requireReference&&!opts.reference)throw Error('No current shared frame. Observe again.')
   const blockedAccelerators=opts?.blockedAccelerators
   let normalizedPlan=plan
   if(plan.action==='key'){
    const normalizedKey=normalizeKey(plan.key,{blockedAccelerators})
    if(!normalizedKey)throw Error('Invalid key')
    normalizedPlan={...plan,key:normalizedKey}
   }
   const global=plan.action==='key'&&isGlobalKey(normalizedPlan.key)
   const fresh=opts.reference?await capture(source,signal):null
   if(fresh)assertFrameCurrent(opts.reference,fresh,plan)
   let hwnd=io.active()
   if(global){
    const bounds=hwnd?(()=>{try{return io.bounds(hwnd)}catch{return null}})():null
    return {entry,frame:fresh,targetId:hwnd||0,targetBounds:bounds,normalizedPlan,isGlobal:true,shellTarget:false}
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
   if(entry.type==='window'){
    hwnd=Number(source.split(':')[1]);targetBounds=io.bounds(hwnd)
   }
   if(!hwnd)throw Error('Click a target window first.')
   if(!targetBounds)targetBounds=io.bounds(hwnd)
   if(targetBounds.pid===process.pid)throw Error('Click the target window first — SkyDesk is currently focused.')
   if(fresh){
    const b=fresh.bounds,t=targetBounds
    if(entry.type==='screen'&&(t.x>=b.x+b.width||t.y>=b.y+b.height||t.x+t.width<=b.x||t.y+t.height<=b.y))throw Error('Focused window is outside the shared screen.')
    if(entry.type==='screen'&&opts.reference.foreground&&hwnd!==opts.reference.foreground)throw Object.assign(Error('Foreground window changed since the observation. Observe again.'),{code:'STALE_FRAME'})
   }
   const shellTarget=Boolean(io.isShell?.(hwnd))
   return {entry,frame:fresh,targetId:hwnd,targetBounds,normalizedPlan,isGlobal:false,shellTarget}
  }
  const frame=await capture(source,signal)
  signal?.throwIfAborted()
  if(opts.reference||opts.requireReference)assertFrameCurrent(opts.reference,frame,plan)
  const pt=target(frame.bounds,plan.x,plan.y)
  const plannedEnd=plan.action==='drag'?target(frame.bounds,plan.toX,plan.toY):null
  const dodgePoints=[pt,plannedEnd].filter(Boolean)
  if(frame.type==='screen'&&opts.reference&&dodgePoints.some(p=>pointInRect(p,opts.reference.barBounds)||pointInRect(p,frame.barBounds)))throw Error('SkyDesk obscures the requested target. Move the floating bar aside and retry.')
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
  if(targetBounds.pid===process.pid)throw Error('SkyDesk cannot act on its own window.')
  if(!same(targetBounds,io.bounds(targetId)))throw Error('Select window')
  let normalizedPlan=plan
  if(plan.targetLabel&&targetActions.has(plan.action)){
   const accessible=await withBarDodged(dodgePoints,signal,()=>inspectTargetPoint(pt,signal))
   const verdict=assessAccessiblePoint(accessible,plan.targetLabel,targetBounds.pid)
   if(verdict==='match'){
    const control=namedControl(accessible,plan.targetLabel,targetBounds.pid)
    if(control?.identity)normalizedPlan={...plan,accessibleIdentity:control.identity}
   }else{
    const candidates=await findAccessibleTargets(targetId,plan.targetLabel,signal)
    const selection=selectAccessibleTarget(candidates,{label:plan.targetLabel,pid:targetBounds.pid,point:pt,frameBounds:frame.bounds,windowBounds:targetBounds})
    if(selection.status==='found'){
     const {point,identity}=selection.candidate
     if(isPointUnderBar(point)||pointInRect(point,opts.reference?.barBounds)||io.hit(point)!==targetId)throw targetChanged('Intended control is obscured or in another window. Observe again.')
     const confirmed=await inspectTargetPoint(point,signal)
     if(!exactAccessibleIdentity(confirmed,plan.targetLabel,targetBounds.pid,identity))throw targetChanged('Corrected control could not be confirmed. Observe again.')
     targetPoint=point
     dodgePoints[0]=point
     normalizedPlan={...atPoint(plan,frame,point),accessibleIdentity:identity}
    }else if(verdict==='mismatch'||verdict==='disabled'||['ambiguous','distant'].includes(selection.status)){
     throw targetChanged('Intended control is not uniquely reachable at the predicted location. Observe again.')
    }
   }
   assertFrameCurrent(opts.reference||frame,await capture(source,signal),normalizedPlan)
  }
  if(targetActions.has(plan.action)&&!normalizedPlan.accessibleIdentity&&opts.groundingKey){
   // Custom-drawn controls may have no UIA provider. Re-locate them in a fresh,
   // larger screenshot cropped around the approximate model target.
   const closeup=await capture(source,signal,{width:2400,height:1500})
   assertFrameCurrent(opts.reference||frame,closeup,plan)
   const size=closeup.image.getSize(),crop=groundingCrop(size,plan)
   const image=closeup.image.crop(crop).toJPEG(95).toString('base64')
   const intent=plan.targetLabel?`Exact visible label: ${plan.targetLabel}. Target description: ${plan.reply}`:`Target description: ${plan.reply}`
   const refined=await ask({key:opts.groundingKey,text:intent,image,signal,taskMode:'ground',timeoutMs:10000})
   if(refined.action!=='point')throw targetChanged('Close-up inspection could not uniquely locate the intended control. Observe again.')
   const point=cropPointToScreen(crop,size,frame.bounds,refined)
   if(!pointInRect(point,frame.bounds)||!pointInRect(point,targetBounds)||isPointUnderBar(point)||pointInRect(point,opts.reference?.barBounds)||io.hit(point)!==targetId)throw targetChanged('Refined target is outside the original unobscured window. Observe again.')
   const adjusted=atPoint(plan,frame,point)
   if(plan.targetLabel){
    const items=await inspectTargetPoint(point,signal)
    const verdict=assessAccessiblePoint(items,plan.targetLabel,targetBounds.pid)
    if(verdict==='mismatch'||verdict==='disabled')throw targetChanged('Close-up target conflicts with its accessible label. Observe again.')
    if(verdict==='match')adjusted.accessibleIdentity=namedControl(items,plan.targetLabel,targetBounds.pid)?.identity
   }
   assertFrameCurrent(opts.reference||frame,await capture(source,signal),adjusted)
   targetPoint=point
   dodgePoints[0]=point
   normalizedPlan=adjusted
  }
  return {entry,frame,targetId,targetBounds,normalizedPlan,isGlobal:false,targetPoint,endPoint,dodgePoints,shellTarget,samePidPopup}
 }
 async function pointVisual(source,x,y,signal,opts={}){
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
  if(opts.reference||opts.requireReference)assertFrameCurrent(opts.reference,await capture(source,signal),{action:'point',x,y})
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
  clear()
  const {entry,frame,targetId,targetBounds,normalizedPlan,isGlobal,targetPoint,endPoint,shellTarget,samePidPopup}=await resolveTarget(source,plan,signal,opts)
  const hasPoint=frame&&Number.isInteger(plan.x)&&Number.isInteger(plan.y)
  const point=hasPoint?local(frame.bounds,normalizedPlan,targetPoint):null
  pending={reference:frame,id:targetId,type:frame?entry.type:'key',isGlobal,bounds:targetBounds,frameBounds:frame?.bounds||null,source,image:frame?.image||null,plan:normalizedPlan,rawPlan:plan,targetPoint,endPoint,shellTarget:Boolean(shellTarget),samePidPopup:Boolean(samePidPopup),blockedAccelerators:opts?.blockedAccelerators,expires:Date.now()+20000}
  if(point)indicate(point,20000)
  return {review:true,action:plan.action,reply:plan.reply,text:plan.text||plan.key,window:entry.name,shellTarget:Boolean(shellTarget)}
 }
 async function snapshotVerificationState(source,targetId,signal,accessiblePoint=null){
  let activeHwnd=0,activeTitle='',targetBounds=null,frame=null,windowTitles=[],accessible=null
  try{activeHwnd=io.active?.()||0}catch{}
  try{activeTitle=activeHwnd?(io.title?.(activeHwnd)||''):''}catch{}
  const selectedWindow=typeof source==='string'&&source.startsWith('window:')?Number(source.split(':')[1]):0
  if(selectedWindow&&activeHwnd!==selectedWindow){activeHwnd=0;activeTitle=''}
  if(targetId){
   try{targetBounds=io.bounds(targetId)}catch{}
  }
  try{
   const sources=await captureWithDeadline(()=>desktopCapturer.getSources({types:['window'],thumbnailSize:{width:0,height:0}}),signal)
   windowTitles=sources.filter(s=>validWindow(s)&&(!selectedWindow||s.id===source)).map(s=>s.name)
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
    if(accessiblePoint)accessible=await inspectAccessiblePoint(accessiblePoint,signal)
   }catch{}finally{
    if(restorePointer&&pointer&&!pointer.isDestroyed()&&!pointer.isVisible()){
     try{pointer.showInactive()}catch{}
    }
   }
  }
  signal?.throwIfAborted()
  return {activeHwnd,activeTitle,targetBounds,frame,windowTitles,accessible}
 }
 async function verifyState(source,expectedTitle,signal){
  const snap=await snapshotVerificationState(source,0,signal)
  const wanted=String(expectedTitle||'').trim()
  if(!wanted){
   return {verified:false,reason:`Current active window: "${snap.activeTitle||'Desktop'}".`,activeTitle:snap.activeTitle,windowTitles:snap.windowTitles.slice(0,15)}
  }
  const verdict=evaluateActionVerification({action:'verify',before:{activeHwnd:snap.activeHwnd,activeTitle:'',windowTitles:[]},after:snap,expectedTitle:wanted,activeOnly:true})
  return {...verdict,windowTitles:snap.windowTitles.slice(0,15)}
 }
 async function finalPreflight(source,reference,plan,targetBounds,point,signal){
  if(!reference)return
  const fresh=await capture(source,signal)
  // Mouse hover can repaint a control border; a moved/replaced target still fails the region check.
  assertFrameCurrent(reference,fresh,plan,{maxRegionPct:point?3:1})
  if(point&&plan.targetLabel&&targetActions.has(plan.action)){
   const generation=pointerGeneration
   const restore=Boolean(pointer&&!pointer.isDestroyed()&&pointer.isVisible())
   if(restore)pointer.hide()
   try{
    const accessible=await inspectAccessiblePoint(point,signal)
    const verdict=assessAccessiblePoint(accessible,plan.targetLabel,targetBounds?.pid)
    if(verdict==='mismatch'||verdict==='disabled'||(plan.accessibleIdentity&&!exactAccessibleIdentity(accessible,plan.targetLabel,targetBounds?.pid,plan.accessibleIdentity)))throw targetChanged('Target control changed before input. Observe again.')
   }finally{
    if(restore&&generation===pointerGeneration&&!pointer.isDestroyed()&&!pointer.isVisible()&&!signal?.aborted)pointer.showInactive()
   }
  }
 }
 async function executeNow(source,plan,signal,opts={}){
  clearTimeout(timeout)
  const resolved=await resolveTarget(source,plan,signal,opts)
  const {targetId,targetBounds,normalizedPlan,targetPoint,endPoint,dodgePoints,shellTarget,samePidPopup}=resolved
  const maxAttempts=1
  const normPoint=Number.isInteger(normalizedPlan.x)&&Number.isInteger(normalizedPlan.y)?{x:normalizedPlan.x,y:normalizedPlan.y}:null
  const accessiblePoint=normalizedPlan.expectedState&&normalizedPlan.targetLabel?targetPoint:null
  try{
   const outcome=await withBarDodged(dodgePoints,signal,()=>runWithVerificationLoop({
    signal,
    maxAttempts,
    settleMs:normalizedPlan.action==='scroll'?220:380,
    retryBackoffMs:140,
    onStatus:opts?.onVerify,
    captureState:()=>snapshotVerificationState(source,targetId,signal,accessiblePoint),
    execute:async attempt=>{
     if(resolved.frame&&opts.reference&&!dodgePoints?.some(isPointUnderBar))assertFrameCurrent(resolved.frame,await capture(source,signal),normalizedPlan)
     const hooks=makeHooks(normalizedPlan,targetBounds,endPoint)
     if(resolved.frame&&!dodgePoints?.some(isPointUnderBar))hooks.beforeDispatch=()=>finalPreflight(source,resolved.frame,normalizedPlan,targetBounds,targetPoint,signal)
     await perform(io,{id:targetId,bounds:targetBounds,plan:normalizedPlan,targetPoint,endPoint,shellTarget,samePidPopup,blockedAccelerators:opts?.blockedAccelerators},signal,hooks)
    },
    evaluate:(before,after)=>verifyAccessibleTransition(before.accessible,after.accessible,normalizedPlan.targetLabel,targetBounds?.pid,normalizedPlan.expectedState)||evaluateActionVerification({action:normalizedPlan.action,before,after,normPoint}),
    shouldRetry:()=>false,
    observationPolls:opts?.verify===false?1:3,preferSemantic:Boolean(accessiblePoint)
   }))
   const base=describeAction(normalizedPlan)
   const note=outcome.verified?` (Verified: ${outcome.reason})`:outcome.observed
    ?` (Observed change, not semantic confirmation: ${outcome.reason})`
    :` (Not verified after ${outcome.attempts} ${outcome.attempts===1?'attempt':'attempts'}: ${outcome.reason})`
   return opts?.structured?{text:base+note,...outcome}:base+note
  }catch(err){
   clear()
   throw err
  }
 }
 async function analyze({source,text,audio,key,signal,history,autoAct,blockedAccelerators,onProgress}){
  clear()
  trackExternalHwnd()
  const entry=await ensureChoice(source)
  if(!entry)throw Error('Select window')
  if(autoAct===true){
   const requestPlan=(frame,taskContext,taskSignal,taskMode)=>ask({key,text,audio,history:taskMode==='verify'?[]:history,signal:taskSignal,image:frame.image.toJPEG(85).toString('base64'),blockedAccelerators,taskMode,taskContext})
   const outcome=await runDesktopTask({
    signal,onProgress,
    observe:taskSignal=>capture(source,taskSignal),
    planNext:(frame,context,taskSignal)=>requestPlan(frame,context,taskSignal,'plan'),
    verify:(frame,context,taskSignal)=>requestPlan(frame,context,taskSignal,'verify'),
    dispatch:(plan,frame,taskSignal)=>executeNow(source,plan,taskSignal,{blockedAccelerators,reference:frame,structured:true,groundingKey:key}),
    point:async(plan,frame,taskSignal)=>{
     assertFrameCurrent(frame,await capture(source,taskSignal),plan)
     indicate(local(frame.bounds,plan),4000)
    }
   })
   return outcome.text
  }
  for(let attempt=0;attempt<2;attempt++){
   const frame=await capture(source,signal)
   const plan=await ask({key,text,audio,history,signal,image:frame.image.toJPEG(85).toString('base64'),blockedAccelerators})
   signal.throwIfAborted()
   try{
    if(plan.action==='answer')return plan.reply
    if(plan.action==='point'){
     assertFrameCurrent(frame,await capture(source,signal),plan)
     const point=local(frame.bounds,plan)
     indicate(point,4000)
     return plan.reply
    }
    return await stageReview(source,plan,signal,{blockedAccelerators,reference:frame,groundingKey:key})
   }catch(err){
    // Replan once ONLY on pre-dispatch stale observation. Never repeat delivered input.
    if(err?.code!=='STALE_FRAME'||attempt===1)throw err
   }
  }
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
    hidePointer()
    if(item.reference){
     assertFrameCurrent(item.reference,await capture(item.source,signal),item.plan)
    }
    if(!same(item.bounds,io.bounds(item.id)))throw Error('Target window closed or moved. No action sent.')
   }
   if(item.isGlobal&&item.reference)assertFrameCurrent(item.reference,await capture(item.source,signal),item.plan)
   const blockedAccelerators=opts?.blockedAccelerators!==undefined?opts.blockedAccelerators:item.blockedAccelerators
   const maxAttempts=1
   const normPoint=Number.isInteger(item.plan.x)&&Number.isInteger(item.plan.y)?{x:item.plan.x,y:item.plan.y}:null
   const accessiblePoint=item.plan.expectedState&&item.plan.targetLabel?item.targetPoint:null
   const outcome=await withBarDodged([item.targetPoint,item.endPoint],signal,()=>runWithVerificationLoop({
    signal,
    maxAttempts,
    settleMs:item.plan.action==='scroll'?220:380,
    retryBackoffMs:140,
    onStatus:opts?.onVerify,
    captureState:()=>snapshotVerificationState(item.source,item.id,signal,accessiblePoint),
    execute:async attempt=>{
     if(item.reference&&![item.targetPoint,item.endPoint].filter(Boolean).some(isPointUnderBar))assertFrameCurrent(item.reference,await capture(item.source,signal),item.plan)
     const hooks=makeHooks(item.plan,item.bounds,item.endPoint)
     if(item.reference&&![item.targetPoint,item.endPoint].filter(Boolean).some(isPointUnderBar))hooks.beforeDispatch=()=>finalPreflight(item.source,item.reference,item.plan,item.bounds,item.targetPoint,signal)
     await perform(io,{...item,blockedAccelerators},signal,hooks)
    },
    evaluate:(before,after)=>verifyAccessibleTransition(before.accessible,after.accessible,item.plan.targetLabel,item.bounds?.pid,item.plan.expectedState)||evaluateActionVerification({action:item.plan.action,before,after,normPoint}),
    shouldRetry:()=>false,
    observationPolls:opts?.verify===false?1:3,preferSemantic:Boolean(accessiblePoint)
   }))
   const base=describeAction(item.plan)
   const note=outcome.verified?` (Verified: ${outcome.reason})`:outcome.observed
    ?` (Observed change, not semantic confirmation: ${outcome.reason})`
    :` (Not verified after ${outcome.attempts} ${outcome.attempts===1?'attempt':'attempts'}: ${outcome.reason})`
   return opts?.structured?{text:base+note,...outcome}:base+note
  }catch(err){
   clear()
   if(err?.message==='Unavailable window')return 'Target window closed or moved. No action sent.'
   throw err
  }
 }
 function exclusive(fn){
  return async (...args)=>{
   if(actionBusy)throw Error('Another desktop action is still running. Wait and reobserve.')
   actionBusy=true
   try{return await fn(...args)}finally{actionBusy=false}
  }
 }
 return {clear,list,analyze:exclusive(analyze),approve:exclusive(approve),captureLiveFrame,pointVisual:exclusive(pointVisual),stageReview:exclusive(stageReview),executeNow:exclusive(executeNow),verifyState,snapshotVerificationState,hasPending:()=>Boolean(pending),isBusy:()=>actionBusy}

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
