const {desktopCapturer,screen}=require('electron')
const {ask,target}=require('./agent.cjs')
const {native,perform,same}=require('./control.cjs')
const {setTimeout:wait}=require('node:timers/promises')
const SELF_TITLES=new Set(['SkyDesk','SkyDesk Pointer','SkyDesk Preview'])
function session(bar,pointer){
 const io=native()
 let pending,timeout,choices=new Map()
 function clear(){
  pending=null
  clearTimeout(timeout)
  if(!pointer.isDestroyed())pointer.hide()
 }
 function valid(s){
  return /^window:\d+:/.test(s.id)&&s.name&&!SELF_TITLES.has(s.name)
 }
 async function list(){
  const windows=await desktopCapturer.getSources({types:['window'],thumbnailSize:{width:0,height:0}})
  choices=new Map(windows.filter(valid).map(s=>[s.id,s.name]))
  return Array.from(choices,([id,name])=>({id,name}))
 }
 async function capture(source,signal){
  if(typeof source!=='string')throw Error('Select window')
  const id=Number(source.split(':')[1])
  if(!choices.has(source)||!Number.isSafeInteger(id)||id<=0)throw Error('Select window')
  const bounds=io.bounds(id)
  const windows=await desktopCapturer.getSources({types:['window'],thumbnailSize:{width:1600,height:1000}})
  signal.throwIfAborted()
  const win=windows.find(s=>s.id===source&&s.name===choices.get(source))
  if(!win||win.thumbnail.isEmpty()||!same(bounds,io.bounds(id)))throw Error('Select window')
  const size=win.thumbnail.getSize()
  if(!size.width||!size.height||!bounds.width||!bounds.height)throw Error('Unexpected window dimensions')
  if(Math.abs(size.width/size.height/(bounds.width/bounds.height)-1)>.04)throw Error('Unexpected window dimensions')
  return {id,bounds,image:win.thumbnail}
 }
 function local(bounds,plan){
  const p=screen.screenToDipPoint(target(bounds,plan.x,plan.y))
  const area=screen.getDisplayNearestPoint(p).bounds
  pointer.setBounds(area)
  const payload={x:p.x-area.x,y:p.y-area.y}
  if(plan.action==='drag'){
   const end=screen.screenToDipPoint(target(bounds,plan.toX,plan.toY))
   payload.to={x:end.x-area.x,y:end.y-area.y}
  }
  return payload
 }
 function indicate(point,ms){
  clearTimeout(timeout)
  if(pointer.isDestroyed())return
  pointer.showInactive()
  pointer.webContents.send('move',point)
  timeout=setTimeout(clear,ms)
 }
 async function analyze({source,text,audio,key,signal,history}){
  clear()
  const frame=await capture(source,signal)
  const plan=await ask({key,text,audio,history,signal,image:frame.image.toJPEG(85).toString('base64')})
  signal.throwIfAborted()
  if(plan.action==='answer')return plan.reply
  if(!same(frame.bounds,io.bounds(frame.id)))throw Error('Select window')
  const point=local(frame.bounds,plan)
  if(plan.action==='point'){
   indicate(point,3500)
   return plan.reply
  }
  // Refuse to inject into a reshaped, retitled or visually changed target.
  pending={...frame,plan,source,expires:Date.now()+20000}
  indicate(point,20000)
  return {review:true,action:plan.action,reply:plan.reply,text:plan.text,window:choices.get(source)}
 }
 async function approve(signal){
  const item=pending
  clear()
  if(!item||Date.now()>item.expires)return 'Preview expired. Ask again.'
  const fresh=await capture(item.source,signal)
  if(!same(fresh.bounds,item.bounds)||!unchanged(item.image,fresh.image,item.plan))return 'Window changed. No action sent.'
  await perform(io,item,signal)
  await wait(300,null,{signal})
  try{
   const after=await capture(item.source,signal)
   if(!after.image.toBitmap().equals(fresh.image.toBitmap()))return 'Input sent. The window changed. Check the result.'
  }catch{}
  return 'Input sent. I could not verify the result.'
 }
 return {clear,list,analyze,approve}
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
module.exports={session,unchanged}
