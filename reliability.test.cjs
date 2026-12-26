const {test}=require('node:test')
const assert=require('node:assert/strict')
const {target}=require('./agent.cjs')
const {captureWithDeadline,assertFrameCurrent}=require('./reliability.cjs')
const {assessAccessiblePoint}=require('./accessibility.cjs')
const {evaluateActionVerification,runWithVerificationLoop}=require('./verify-action.cjs')
const {perform}=require('./control.cjs')

function frame({bounds={x:-1920,y:100,width:1920,height:1080},source='screen:2:0',age=0,paint=false}={}){
 const w=320,h=200,b=Buffer.alloc(w*h*4)
 if(paint)for(let y=90;y<110;y++)for(let x=150;x<170;x++)b.fill(255,(y*w+x)*4,(y*w+x)*4+4)
 const image={resize:()=>({getSize:()=>({width:w,height:h}),toBitmap:()=>b})}
 return {id:0,type:'screen',source,bounds,capturedAt:Date.now()-age,image}
}
test('normalized coordinates correctly preserve negative monitor origins and last valid pixel',()=>{
 assert.deepEqual(target({x:-1920,y:100,width:1920,height:1080},0,0),{x:-1920,y:100})
 assert.deepEqual(target({x:-1920,y:100,width:1920,height:1080},999,999),{x:-1,y:1179})
 assert.deepEqual(target({x:2560,y:-1440,width:2560,height:1440},500,500),{x:3841,y:-720})
})
test('stale screen, monitor replacement, changed region and expired frame are rejected',()=>{
 const a=frame(),plan={action:'click',x:500,y:500}
 assert.doesNotThrow(()=>assertFrameCurrent(a,frame(),plan))
 assert.throws(()=>assertFrameCurrent(a,frame({source:'screen:3:0'}),plan),/geometry/)
 assert.throws(()=>assertFrameCurrent(a,frame({bounds:{...a.bounds,x:0}}),plan),/geometry/)
 assert.throws(()=>assertFrameCurrent(a,frame({paint:true}),plan),/changed near/)
 assert.throws(()=>assertFrameCurrent(frame({age:31000}),frame(),plan),/expired/)
})
test('capture deadline rejects stalled reads, including emergency abort',async()=>{
 // AbortSignal timeout timers are unrefed, keep the test process alive while exercising one.
 const keep=setTimeout(()=>{},100)
 try{
  await assert.rejects(captureWithDeadline(()=>new Promise(()=>{}),null,15),{name:'TimeoutError'})
  const c=new AbortController(),pending=captureWithDeadline(()=>new Promise(()=>{}),c.signal)
  c.abort()
  await assert.rejects(pending,{name:'AbortError'})
 }finally{clearTimeout(keep)}
})
test('UI Automation guard matches explicit names only and rejects disabled controls',()=>{
 const item={kind:'ControlType.Button',name:'Save',enabled:true,pid:3}
 assert.equal(assessAccessiblePoint([item],'Save',3),'match')
 assert.equal(assessAccessiblePoint([item],'Cancel',3),'mismatch')
 assert.equal(assessAccessiblePoint([{...item,enabled:false}],'Save',3),'disabled')
 assert.equal(assessAccessiblePoint([item],'Save',2),'unknown')
 assert.equal(assessAccessiblePoint(null,'Save',3),'unknown')
})
test('an existing background window and unrelated change do not verify an intended outcome',()=>{
 const before={activeTitle:'Notepad',windowTitles:['Chrome','Notepad']}
 const after={activeTitle:'Notepad',windowTitles:['Chrome','Notepad','Calculator']}
 assert.equal(evaluateActionVerification({action:'verify',before,after,expectedTitle:'Chrome',activeOnly:true}).verified,false)
 const observed=evaluateActionVerification({action:'click',before,after})
 assert.equal(observed.verified,false)
 assert.equal(observed.observed,true)
})
test('delayed observation polls do not duplicate physical input',async()=>{
 let calls=0,polls=0
 const outcome=await runWithVerificationLoop({maxAttempts:1,observationPolls:3,settleMs:0,delayFn:async()=>{},execute:async()=>{calls++},captureState:async()=>++polls,evaluate:(_b,a)=>({verified:false,observed:a===4,reason:'change'})})
 assert.equal(calls,1)
 assert.equal(polls,4)
 assert.equal(outcome.observed,true)
 assert.equal(outcome.attempts,1)
})
test('native operation refuses Enter when focus switches after typing',async()=>{
 let active=1,keys=0,typed=0
 const bounds={x:0,y:0,width:1000,height:800,pid:10}
 const io={bounds:()=>bounds,active:()=>active,clear:()=>true,type:()=>{typed++;active=2},key:()=>keys++}
 await assert.rejects(perform(io,{id:1,bounds,plan:{action:'type_text',text:'hello',submit:true}},new AbortController().signal,{delay:async()=>{}}),/Focus changed/)
 assert.equal(typed,1)
 assert.equal(keys,0)
})

test('fractional model coordinates at the monitor boundary map consistently',()=>{
 const {normalizeLiveToolPlan}=require('./logic.cjs')
 const p=normalizeLiveToolPlan('click',{x:0,y:0.5})
 assert.equal(p.x,0);assert.equal(p.y,500)
})

test('UI Automation verifies only the same named control changing to an explicit supported state',()=>{
 const {verifyAccessibleTransition}=require('./accessibility.cjs')
 const before={kind:'ControlType.CheckBox',name:'Enable notifications',pid:42,identity:'1.2.3',toggle:'off'}
 const after={...before,toggle:'on'}
 assert.equal(verifyAccessibleTransition([before],[after],before.name,42,'checked').verified,true)
 assert.equal(verifyAccessibleTransition([before],[{...after,identity:'different'}],before.name,42,'checked'),null)
 assert.equal(verifyAccessibleTransition([after],[after],before.name,42,'checked'),null)
 assert.equal(verifyAccessibleTransition([{...before,toggle:undefined}],[after],before.name,42,'checked'),null)
})

test('same top-level HWND but changed child focus prevents Enter',async()=>{
 let current='child-a',typed=0,keys=0
 const bounds={x:0,y:0,width:1000,height:800,pid:10}
 const io={bounds:()=>bounds,active:()=>1,focusToken:()=>current,clear:()=>true,type:()=>{typed++;current='child-b'},key:()=>keys++}
 await assert.rejects(perform(io,{id:1,bounds,plan:{action:'type_text',text:'hello',submit:true}},new AbortController().signal,{delay:async()=>{}}),/Focus changed/)
 assert.equal(typed,1);assert.equal(keys,0)
})

test('title verification does not match a substring inside an unrelated word',()=>{
 const {titleMatchesQuery}=require('./verify-action.cjs')
 assert.equal(titleMatchesQuery('Somechrome document','Chrome'),false)
 assert.equal(titleMatchesQuery('New tab - Google Chrome','Chrome'),true)
})

test('final pre-dispatch inspection can reject a changed target without pressing the mouse',async()=>{
 const bounds={x:0,y:0,width:1000,height:800,pid:10}
 let pos={x:0,y:0},presses=0
 const io={bounds:()=>bounds,active:()=>1,hit:()=>1,clear:()=>true,pos:()=>pos,move:p=>{pos=p},button:()=>{presses++}}
 await assert.rejects(perform(io,{id:1,bounds,plan:{action:'click',x:500,y:500}},new AbortController().signal,{delay:async()=>{},beforeDispatch:async()=>{throw Object.assign(Error('Target changed after hover'),{code:'STALE_FRAME'})}}),/Target changed/)
 assert.equal(presses,0)
})

test('hung captures rejecting via timeout or abort release concurrency slots immediately',async()=>{
 const keep=setTimeout(()=>{},250)
 try{
  for(let i=0;i<2;i++){
   await assert.rejects(captureWithDeadline(()=>new Promise(()=>{}),null,15),{name:'TimeoutError'})
  }
  for(let i=0;i<2;i++){
   const c=new AbortController(),pending=captureWithDeadline(()=>new Promise(()=>{}),c.signal,200)
   c.abort()
   await assert.rejects(pending,{name:'AbortError'})
  }
  assert.equal(await captureWithDeadline(async()=>'ok',null,100),'ok')
 }finally{clearTimeout(keep)}
})

test('late settlement of timed-out captures does not double-decrement activeCaptures or emit unhandledRejection',async()=>{
 const keep=setTimeout(()=>{},250)
 const unhandled=[]
 const onUnhandled=err=>unhandled.push(err)
 process.on('unhandledRejection',onUnhandled)
 try{
  let resolveLate,rejectLate
  await assert.rejects(captureWithDeadline(()=>new Promise(r=>{resolveLate=r}),null,15),{name:'TimeoutError'})
  const c=new AbortController(),aborted=captureWithDeadline(()=>new Promise((_,rej)=>{rejectLate=rej}),c.signal,200)
  c.abort()
  await assert.rejects(aborted,{name:'AbortError'})

  resolveLate('late-resolve')
  rejectLate(Error('late-reject'))
  await new Promise(r=>setTimeout(r,20))
  assert.equal(unhandled.length,0)

  await assert.rejects(captureWithDeadline(async()=>{throw Error('fast-failure')},null,100),/fast-failure/)

  const releases=[]
  const active=Array.from({length:4},()=>captureWithDeadline(()=>new Promise(r=>{releases.push(r)}),null,200))
  await Promise.resolve()
  await assert.rejects(captureWithDeadline(async()=>'fifth',null,100),/Capture service busy/)
  for(const release of releases)release('done')
  assert.deepEqual(await Promise.all(active),['done','done','done','done'])
  assert.equal(await captureWithDeadline(async()=>'after-drain',null,100),'after-drain')
 }finally{
  process.removeListener('unhandledRejection',onUnhandled)
  clearTimeout(keep)
 }
})
