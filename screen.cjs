const {desktopCapturer,screen}=require('electron')
const {ask,target}=require('./agent.cjs')
const {native,perform,same,isGlobalKey,normalizeKey}=require('./control.cjs')
const {setTimeout:wait}=require('node:timers/promises')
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
 let pending,timeout,choices=new Map()
 function clear(){
  pending=null
  clearTimeout(timeout)
  if(!pointer.isDestroyed())pointer.hide()
 }
 function validWindow(s){
  return /^window:\d+:/.test(s.id)&&s.name&&!SELF_TITLES.has(s.name)
 }
 function validScreen(s){
  return /^screen:\d+:/.test(s.id)&&s.name
 }
 async function list(){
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
  const jpeg=frame.image.toJPEG(65)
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
 function local(bounds,plan){
  const p=screen.screenToDipPoint(target(bounds,plan.x,plan.y))
  const area=screen.getDisplayNearestPoint(p).bounds
  ensurePointerBounds(area)
  const payload={x:p.x-area.x,y:p.y-area.y,pulse:true,double:plan.action==='double_click'}
  if(plan.action==='drag'){
   const end=screen.screenToDipPoint(target(bounds,plan.toX,plan.toY))
   payload.to={x:end.x-area.x,y:end.y-area.y}
  }
  return payload
 }
 function indicate(point,ms){
  clearTimeout(timeout)
  if(pointer.isDestroyed())return
  const wasHidden=!pointer.isVisible()
  pointer.setAlwaysOnTop(true,'screen-saver')
  pointer.showInactive()
  if(typeof pointer.moveTop==='function')pointer.moveTop()
  const send=()=>{if(!pointer.isDestroyed())pointer.webContents.send('move',point)}
  if(wasHidden)setTimeout(send,24)
  else send()
  timeout=setTimeout(clear,ms)
 }
 function assertNotUnderBar(physicalPoint){
  if(!bar||bar.isDestroyed()||!bar.isVisible())return
  const barDip=bar.getBounds()
  const barPhys=screen.dipToScreenRect?screen.dipToScreenRect(bar,barDip):barDip
  if(pointInRect(physicalPoint,barPhys)){
   throw Error('SkyDesk bar is covering that spot. Drag the bar aside and try again.')
  }
 }
 async function resolveTarget(source,plan,signal){
  const entry=await ensureChoice(source)
  if(!entry)throw Error('Select window')
  if(plan.action==='key'||plan.action==='type_text'){
   const global=plan.action==='key'&&isGlobalKey(plan.key)
   const hwnd=io.active()
   if(global){
    const bounds=hwnd?(()=>{try{return io.bounds(hwnd)}catch{return null}})():null
    return {entry,frame:null,targetId:hwnd||0,targetBounds:bounds,normalizedPlan:{...plan,key:normalizeKey(plan.key)},isGlobal:true}
   }
   if(!hwnd)throw Error('Click a target window first.')
   const targetBounds=io.bounds(hwnd)
   if(targetBounds.pid===process.pid)throw Error('Click the target window first — SkyDesk is currently focused.')
   const normalizedPlan=plan.action==='key'?{...plan,key:normalizeKey(plan.key)}:plan
   return {entry,frame:null,targetId:hwnd,targetBounds,normalizedPlan,isGlobal:false}
  }
  const frame=await capture(source,signal)
  signal?.throwIfAborted()
  const pt=target(frame.bounds,plan.x,plan.y)
  assertNotUnderBar(pt)
  let targetId=frame.id
  let targetBounds=frame.bounds
  let normalizedPlan=plan
  if(frame.type==='screen'){
   const hwnd=io.hit(pt)
   if(!hwnd)throw Error('No window at target')
   targetId=hwnd
   targetBounds=io.bounds(hwnd)
   const mapAxis=(v,orig,len)=>Math.max(0,Math.min(999,Math.round((v-orig)*999/Math.max(1,len-1))))
   normalizedPlan={
    ...plan,
    x:mapAxis(pt.x,targetBounds.x,targetBounds.width),
    y:mapAxis(pt.y,targetBounds.y,targetBounds.height),
    ...(plan.action==='drag'?{
     toX:mapAxis(target(frame.bounds,plan.toX,plan.toY).x,targetBounds.x,targetBounds.width),
     toY:mapAxis(target(frame.bounds,plan.toX,plan.toY).y,targetBounds.y,targetBounds.height)
    }:{})
   }
  }
  if(!same(targetBounds,io.bounds(targetId)))throw Error('Select window')
  return {entry,frame,targetId,targetBounds,normalizedPlan,isGlobal:false}
 }
 async function pointVisual(source,x,y,signal){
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
  indicate(point,4000)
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
 async function stageReview(source,plan,signal){
  const {entry,frame,targetId,targetBounds,normalizedPlan,isGlobal}=await resolveTarget(source,plan,signal)
  const hasPoint=frame&&Number.isInteger(plan.x)&&Number.isInteger(plan.y)
  const point=hasPoint?local(frame.bounds,plan):null
  pending={id:targetId,type:frame?entry.type:'key',isGlobal,bounds:targetBounds,frameBounds:frame?.bounds||null,source,image:frame?.image||null,plan:normalizedPlan,rawPlan:plan,expires:Date.now()+20000}
  if(point)indicate(point,20000)
  return {review:true,action:plan.action,reply:plan.reply,text:plan.text||plan.key,window:entry.name}
 }
 async function executeNow(source,plan,signal){
  const {frame,targetId,targetBounds,normalizedPlan}=await resolveTarget(source,plan,signal)
  if(frame&&Number.isInteger(plan.x)&&Number.isInteger(plan.y)){
   const point=local(frame.bounds,plan)
   indicate(point,2400)
   await wait(260,null,{signal})
  }
  await perform(io,{id:targetId,bounds:targetBounds,plan:normalizedPlan},signal)
  return describeAction(normalizedPlan)
 }
 async function analyze({source,text,audio,key,signal,history}){
  clear()
  const entry=await ensureChoice(source)
  if(!entry)throw Error('Select window')
  const frame=await capture(source,signal)
  const plan=await ask({key,text,audio,history,signal,image:frame.image.toJPEG(85).toString('base64')})
  signal.throwIfAborted()
  if(plan.action==='answer')return plan.reply
  if(plan.action==='point'){
   if(frame.type==='window'&&!same(frame.bounds,io.bounds(frame.id)))throw Error('Select window')
   const point=local(frame.bounds,plan)
   indicate(point,4000)
   return plan.reply
  }
  return stageReview(source,plan,signal)
 }
 async function approve(signal){
  const item=pending
  pending=null
  clearTimeout(timeout)
  if(!item||Date.now()>item.expires){
   if(!pointer.isDestroyed())pointer.hide()
   return 'Preview expired. Ask again.'
  }
  if(!item.isGlobal){
   if(item.type==='window'){
    const fresh=await capture(item.source,signal)
    if(!same(fresh.bounds,item.bounds)||!unchanged(item.image,fresh.image,item.rawPlan||item.plan)){
     if(!pointer.isDestroyed())pointer.hide()
     return 'Window changed. No action sent.'
    }
   }else if(!same(item.bounds,io.bounds(item.id))){
    if(!pointer.isDestroyed())pointer.hide()
    return 'Target window closed or moved. No action sent.'
   }
  }
  if(item.frameBounds&&Number.isInteger((item.rawPlan||item.plan).x)){
   const point=local(item.frameBounds,item.rawPlan||item.plan)
   indicate(point,2400)
   await wait(240,null,{signal})
  }
  await perform(io,item,signal)
  await wait(200,null,{signal})
  return describeAction(item.plan)
 }
 return {clear,list,analyze,approve,captureLiveFrame,pointVisual,stageReview,executeNow}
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
