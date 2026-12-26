const {test}=require('node:test')
const assert=require('node:assert/strict')
const {runDesktopTask}=require('./task-runner.cjs')
const {createReviewGate}=require('./review-gate.cjs')
const {parsePlan}=require('./agent.cjs')

function frame(n=0){
 const bitmap=Buffer.alloc(320*200*4,n*40)
 return {id:0,source:'screen:1:0',bounds:{x:0,y:0,width:1280,height:800},image:{resize:()=>({getSize:()=>({width:320,height:200}),toBitmap:()=>bitmap})}}
}
const click=(x=500)=>({action:'click',x,y:500,reply:'Click visible control'})
const done={action:'answer',status:'complete',reply:'Done',evidence:'Visible result'}
const blocked={action:'answer',status:'blocked',reply:'Cannot confirm the result'}

test('multi-step runner uses a fresh observation for each action and separately verifies completion',async()=>{
 let state=0,observations=0,verifications=0
 const result=await runDesktopTask({observe:async()=>{observations++;return frame(state)},planNext:async(f,h)=>{assert.equal(h.length,state);return state===2?done:click(400+state*100)},dispatch:async()=>{state++;return {observed:true,reason:'View changed'}},verify:async()=>{verifications++;return done},point:async()=>assert.fail('Unexpected pointer')})
 assert.equal(result.status,'complete');assert.equal(result.actions,2);assert.equal(observations,4);assert.equal(verifications,1)
})
test('unchanged repeated action is blocked even if the model reports a visual change',async()=>{
 let count=0
 const result=await runDesktopTask({observe:async()=>frame(),planNext:async()=>click(),dispatch:async()=>{count++;return {observed:true}},verify:async()=>assert.fail('No verifier expected')})
 assert.equal(count,1);assert.equal(result.status,'incomplete');assert.match(result.text,/Repeated action/)
})
test('a cyclic sequence stops when it revisits the same target and scene',async()=>{
 let count=0
 const result=await runDesktopTask({observe:async()=>frame(count%2),planNext:async()=>click(count%2?600:400),dispatch:async()=>{count++;return {observed:true}},verify:async()=>assert.fail('No verifier expected')})
 assert.equal(count,2);assert.equal(result.status,'incomplete')
})
test('stale observation replans once, without retrying a partially executed action',async()=>{
 let tries=0,inputs=0
 const result=await runDesktopTask({observe:async()=>frame(),planNext:async()=>click(),dispatch:async()=>{if(++tries===1)throw Object.assign(Error('stale'),{code:'STALE_FRAME'});inputs++;throw Error('Focus changed after input')},verify:async()=>assert.fail('No verifier expected')})
 assert.equal(tries,2);assert.equal(inputs,1);assert.match(result.text,/Focus changed after input/)
})
test('a claimed completion is rejected when the independent visual check disagrees',async()=>{
 let count=0
 const result=await runDesktopTask({observe:async()=>frame(count),planNext:async()=>count?done:click(),dispatch:async()=>{count++;return {observed:true}},verify:async()=>blocked})
 assert.equal(result.status,'incomplete');assert.match(result.text,/not confirmed/)
})
test('an action cap allows only a bounded number of actions and does not invent completion',async()=>{
 let count=0
 const result=await runDesktopTask({maxActions:2,observe:async()=>frame(count),planNext:async()=>click(count*100+100),dispatch:async()=>{count++;return {observed:true}},verify:async()=>done})
 assert.equal(count,2);assert.match(result.text,/Action limit/)
})
test('cancellation stops the task before any further input',async()=>{
 const ctrl=new AbortController();let count=0
 await assert.rejects(runDesktopTask({signal:ctrl.signal,observe:async()=>frame(),planNext:async()=>{ctrl.abort();return click()},dispatch:async()=>{count++;return {}},verify:async()=>done}),{name:'AbortError'})
 assert.equal(count,0)
})
test('review gate waits for explicit approval or cancellation and settles only once',async()=>{
 const gate=createReviewGate(new AbortController().signal)
 assert.equal(gate.beginApproval(),true);assert.equal(gate.beginApproval(),false)
 assert.equal(gate.finish('Applied'),true);assert.equal(gate.finish('Duplicate'),false)
 assert.equal(await gate.result,'Applied')
 const ctrl=new AbortController(),canceled=createReviewGate(ctrl.signal);ctrl.abort();assert.match(await canceled.result,/stopped/)
})
test('review expiration and approval timeout are bounded',async()=>{
 const expired=createReviewGate(null,{reviewMs:10});assert.match(await expired.result,/expired/);assert.equal(expired.beginApproval(),false)
 let timedOut=0
 const gate=createReviewGate(null,{approvalMs:10,onApprovalTimeout:()=>timedOut++});gate.beginApproval();assert.match(await gate.result,/timed out/);assert.equal(timedOut,1)
})
test('plan parser preserves only supported answer status and bounded evidence',()=>{
 assert.deepEqual(parsePlan(JSON.stringify(done)),done)
 assert.deepEqual(parsePlan(JSON.stringify({action:'answer',reply:'Hi',status:'invented'})),{action:'answer',reply:'Hi'})
})
test('whitespace-only completion evidence is rejected as incomplete without invoking verify',async()=>{
 let count=0,verifications=0
 const result=await runDesktopTask({observe:async()=>frame(count),planNext:async()=>count?{action:'answer',status:'complete',reply:'Done',evidence:'   \t\n '}:click(),dispatch:async()=>{count++;return {observed:true}},verify:async()=>{verifications++;return done}})
 assert.equal(count,1);assert.equal(verifications,0);assert.equal(result.status,'incomplete');assert.equal(result.actions,1);assert.match(result.text,/not confirmed/)
})
