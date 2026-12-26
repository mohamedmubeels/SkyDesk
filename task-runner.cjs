const {createHash}=require('node:crypto')
const {computeFrameDiff,safeResizeBitmap}=require('./verify-action.cjs')
const {same}=require('./control.cjs')

const MAX_TASK_ACTIONS=6
const MAX_TASK_PLANS=10
const MAX_TASK_MS=90000

function actionIdentity(plan){
 const {action,x,y,toX,toY,key,text,submit,deltaY}=plan
 // Hash typed content so task diagnostics do not disclose it.
 return createHash('sha256').update(JSON.stringify({action,x,y,toX,toY,key,text,submit,deltaY})).digest('hex')
}
function visuallySame(a,b){
 if(!a||!b||a.source!==b.source||a.id!==b.id||!same(a.bounds,b.bounds))return false
 const diff=computeFrameDiff(safeResizeBitmap(a.image,320,200),safeResizeBitmap(b.image,320,200))
 return diff.valid&&diff.overallPct<0.5
}

// One observation/plan per action. Never retry a dispatched input on an uncertain result.
async function runDesktopTask({observe,planNext,dispatch,point,verify,signal,onProgress,maxActions=MAX_TASK_ACTIONS,maxPlans=MAX_TASK_PLANS,timeoutMs=MAX_TASK_MS}){
 const deadline=AbortSignal.timeout(timeoutMs)
 const taskSignal=signal?AbortSignal.any([signal,deadline]):deadline
 const history=[]
 const attempts=[]
 let staleCount=0
 const stopped=reason=>({status:'incomplete',actions:history.length,text:`${history.length?`${history.length} action(s) sent. `:''}${reason} Task completion was not confirmed.`})
 try{
  for(let iteration=0;iteration<Math.min(maxPlans,MAX_TASK_PLANS);iteration++){
   taskSignal.throwIfAborted()
   onProgress?.({phase:'observing',actions:history.length})
   const frame=await observe(taskSignal)
   taskSignal.throwIfAborted()
   const plan=await planNext(frame,history.map(x=>({...x})),taskSignal)
   taskSignal.throwIfAborted()
   if(plan.action==='answer'){
    if(!history.length)return {status:'answer',actions:0,text:plan.reply}
    if(plan.status!=='complete'||!plan.evidence?.trim())return stopped(plan.reply||'The model could not establish completion.')
    const result=await verify(await observe(taskSignal),history.map(x=>({...x})),taskSignal)
    taskSignal.throwIfAborted()
    if(result.action==='answer'&&result.status==='complete'&&result.evidence?.trim()){
     return {status:'complete',actions:history.length,text:`${plan.reply}\nVisual confirmation: ${result.evidence}`}
    }
    return stopped(result.reply||'Independent visual check could not establish completion.')
   }
   if(plan.action==='point'){
    if(history.length)return stopped('The task planner returned a pointer instead of a completion check.')
    await point(plan,frame,taskSignal)
    return {status:'point',actions:0,text:plan.reply}
   }
   if(history.length>=Math.min(maxActions,MAX_TASK_ACTIONS))return stopped('Action limit reached.')
   const identity=actionIdentity(plan)
   // Repeated input on an unchanged view is a loop, even if an earlier step was unverified.
   if(attempts.some(prior=>prior.identity===identity&&(visuallySame(prior.frame,frame)||['type','type_text','key','double_click'].includes(plan.action)&&!prior.observed)))return stopped('Repeated action blocked to prevent duplicate input.')
   onProgress?.({phase:'executing',actions:history.length,action:plan.action})
   try{
    const outcome=await dispatch(plan,frame,taskSignal)
    history.push({action:plan.action,description:String(plan.reply||'').slice(0,300),observed:outcome.observed===true,reason:String(outcome.reason||'').slice(0,300)})
    attempts.push({identity,frame,observed:outcome.observed===true})
    staleCount=0
   }catch(err){
    if(err?.code==='STALE_FRAME'&&staleCount++<1)continue
    if(err?.name==='AbortError'||err?.name==='TimeoutError')throw err
    return stopped(err?.message||'An action could not be completed. Inspect before retrying.')
   }
  }
  return stopped('Planning limit reached.')
 }catch(err){
  if(signal?.aborted)throw signal.reason
  if(deadline.aborted||err?.name==='TimeoutError')return stopped('Task timed out; inspect the current screen before retrying.')
  if(history.length)return stopped(err?.message||'Task could not continue.')
  throw err
 }
}
module.exports={runDesktopTask,actionIdentity,visuallySame,MAX_TASK_ACTIONS,MAX_TASK_PLANS,MAX_TASK_MS}
