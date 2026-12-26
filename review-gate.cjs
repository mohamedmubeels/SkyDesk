// Live tool-call response must wait for the actual review outcome, not the preview.
function createReviewGate(signal,{reviewMs=20000,approvalMs=30000,onApprovalTimeout}={}){
 let state='pending',timer,resolve
 const result=new Promise(r=>{resolve=r})
 const finish=text=>{
  if(state==='finished')return false
  state='finished';clearTimeout(timer);signal?.removeEventListener('abort',abort)
  resolve(text);return true
 }
 const abort=()=>finish('Review stopped; no further action authorized.')
 const beginApproval=()=>{
  if(state!=='pending')return false
  state='approving';clearTimeout(timer)
  timer=setTimeout(()=>{onApprovalTimeout?.();finish('Approval timed out. Inspect the screen before retrying.')},approvalMs)
  return true
 }
 timer=setTimeout(()=>finish('Preview expired. No action sent.'),reviewMs)
 signal?.addEventListener('abort',abort,{once:true})
 if(signal?.aborted)abort()
 return {result,finish,beginApproval,get state(){return state}}
}
module.exports={createReviewGate}
