const {computeFrameDiff,safeResizeBitmap}=require('./verify-action.cjs')
const {same}=require('./control.cjs')

let activeCaptures=0
// Capture is read-only. Reject a hung capture without allowing later input from it.
async function captureWithDeadline(start,signal,timeoutMs=5000){
 const deadline=AbortSignal.timeout(timeoutMs)
 const combined=signal?AbortSignal.any([signal,deadline]):deadline
 combined.throwIfAborted()
 if(activeCaptures>=4)throw Error('Capture service busy. Wait and reselect the screen.')
 activeCaptures++
 let released=false
 const releaseSlot=()=>{
  if(released)return
  released=true
  activeCaptures=Math.max(0,activeCaptures-1)
 }
 const operation=Promise.resolve().then(start)
 operation.catch(()=>{})
 let listener
 try{
  return await Promise.race([
   operation,
   new Promise((_,reject)=>{
    listener=()=>reject(combined.reason)
    combined.addEventListener('abort',listener,{once:true})
    if(combined.aborted)listener()
   })
  ]).finally(releaseSlot)
 }finally{
  if(listener)combined.removeEventListener('abort',listener)
  releaseSlot()
 }
}

function stale(message){const err=Error(message);err.code='STALE_FRAME';return err}
function assertFrameCurrent(reference,fresh,plan,{maxAgeMs=30000,now=Date.now(),maxOverallPct=3,maxRegionPct=1}={}){
 if(!reference||!fresh||reference.source!==fresh.source||reference.type!==fresh.type||
    reference.id!==fresh.id||!same(reference.bounds,fresh.bounds))
  throw stale('Shared screen/window geometry changed. Observe again before acting.')
 if(!Number.isFinite(reference.capturedAt)||now-reference.capturedAt>maxAgeMs)
  throw stale('Screen observation expired. Observe again before acting.')
 const before=safeResizeBitmap(reference.image,320,200)
 const after=safeResizeBitmap(fresh.image,320,200)
 const points=[{x:plan.x,y:plan.y}]
 if(plan.action==='drag')points.push({x:plan.toX,y:plan.toY})
 for(const point of points){
  const diff=computeFrameDiff(before,after,point,35)
  if(!diff.valid||diff.overallPct>maxOverallPct||diff.regionPct>maxRegionPct)
   throw stale('Screen changed near the target. Observe again before acting.')
 }
}
module.exports={captureWithDeadline,assertFrameCurrent}
