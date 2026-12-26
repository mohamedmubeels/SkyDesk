const {test}=require('node:test')
const assert=require('node:assert/strict')
const {ask,parsePlan,target,MAX_TEXT,MAX_AUDIO_BASE64}=require('./agent.cjs')
const {native,perform,same,normalizeKey,isGlobalKey,parseKeySpec,TIMINGS}=require('./control.cjs')
const {canonicalizeChord}=require('./logic.cjs')
const {formatScreenName,pointInRect}=require('./screen.cjs')
const bounds={x:-1000,y:0,width:1000,height:1000,pid:9}
const plan={action:'click',x:250,y:500,reply:'Select'}

test('reject malformed plans and out-of-window coordinates, allow fenced JSON and safe cursor/key plans',()=>{
 for(const change of [
  {action:'shell'},{x:-1},{y:1000},{x:'1'},{action:'type',text:'a\nb'},{action:'drag'},
  {action:'key',key:'Ctrl+Alt+Delete'},{action:'key',key:'Ctrl+Shift+Space'},{action:'key',key:'Ctrl+NotAKey'},
  {action:'scroll',deltaY:0},{action:'scroll',deltaY:2500},{action:'type_text',text:'bad\nline'}
 ])
  assert.throws(()=>parsePlan(JSON.stringify({...plan,...change})))
 assert.deepEqual(parsePlan('```json\n'+JSON.stringify(plan)+'\n```'),plan)
 assert.deepEqual(parsePlan(JSON.stringify({action:'double_click',x:10,y:20,reply:'Open'})),{action:'double_click',x:10,y:20,reply:'Open'})
 assert.deepEqual(parsePlan(JSON.stringify({action:'right_click',x:10,y:20,reply:'Menu'})),{action:'right_click',x:10,y:20,reply:'Menu'})
 assert.deepEqual(parsePlan(JSON.stringify({action:'scroll',x:10,y:20,deltaY:-360,reply:'Down'})),{action:'scroll',x:10,y:20,deltaY:-360,reply:'Down'})
 assert.equal(parsePlan(JSON.stringify({action:'key',key:'win + down',reply:'Minimize'})).action,'key')
 assert.deepEqual(parsePlan(JSON.stringify({action:'type_text',text:'Spotify',submit:true,reply:'Search'})),{action:'type_text',text:'Spotify',submit:true,reply:'Search'})
 assert.equal(normalizeKey('win + down'),'Win+Down')
 assert.equal(isGlobalKey('Win'),true)
 assert.equal(isGlobalKey('Alt+F4'),false)
 assert.equal(formatScreenName('Entire screen'),'Entire screen')
 assert.equal(formatScreenName('Display 1'),'Entire screen · Display 1')
 assert.equal(pointInRect({x:50,y:50},{x:10,y:10,width:100,height:100}),true)
 assert.equal(pointInRect({x:200,y:50},{x:10,y:10,width:100,height:100}),false)
 assert.deepEqual(target(bounds,0,999),{x:-1000,y:999})
 assert.equal(same(null,bounds),false)
})

test('image and voice request, thought filtering, size guards, quota handling, cancellation',async()=>{
 const stop=new AbortController()
 const data={signal:stop.signal,key:'fake',audio:'wav',image:'image'}
 const fetcher=async(url,options)=>{
  const parts=JSON.parse(options.body).contents[0].parts
  assert.deepEqual(parts.map(p=>p.inlineData.mimeType),['image/jpeg','audio/wav'])
  return {ok:true,json:async()=>({candidates:[{content:{parts:[{thought:true,text:'internal'},{text:JSON.stringify(plan)}]}}]})}}
 assert.deepEqual(await ask({...data,fetcher}),plan)
 await assert.rejects(ask({signal:stop.signal,key:'fake',text:'   ',fetcher}),/Empty prompt/)
 await assert.rejects(ask({signal:stop.signal,key:'fake',text:'a'.repeat(MAX_TEXT+1),fetcher}),/too long/)
 await assert.rejects(ask({signal:stop.signal,key:'fake',audio:'a'.repeat(MAX_AUDIO_BASE64+1),fetcher}),/too large/)
 await assert.rejects(ask({...data,fetcher:async()=>({ok:false,status:429})}),/429/)
 stop.abort()
 await assert.rejects(ask({...data,fetcher}),/abort/i)
})

function fixture(){
 const events=[],moves=[]
 let position={x:0,y:0}
 return {events,moves,bounds:()=>bounds,focus(){},active:()=>1,hit:()=>1,clear:()=>true,
  move:p=>{position=p;moves.push(p)},pos:()=>position,
  button:b=>events.push(b),
  rightButton:b=>events.push(b?'rdown':'rup'),
  wheel:d=>events.push(['wheel',d]),
  key:vks=>events.push(['key',vks.map(k=>k.vk)]),
  type:t=>events.push(t)}
}

test('reviewed click and Unicode typing step smoothly and leave cursor at target',async()=>{
 const io=fixture()
 const expected=target(bounds,plan.x,plan.y)
 const steps=[],clicks=[]
 io.hit=p=>p.x===expected.x&&p.y===expected.y?1:999
 await perform(
  io,
  {id:1,bounds,plan:{...plan,action:'type',text:'Hello മലയാളം'}},
  new AbortController().signal,
  {onStep:p=>steps.push(p),onClick:(p,a)=>clicks.push({p,a})}
 )
 assert.deepEqual(io.events,[true,false,'Hello മലയാളം'])
 assert.deepEqual(io.pos(),expected)
 assert(io.moves.length>=8,`Expected smooth trajectory steps, got ${io.moves.length}`)
 assert(new Set(io.moves.map(m=>`${m.x},${m.y}`)).size>=8,'Expected distinct intermediate coordinates')
 assert.deepEqual(io.moves.at(-1),expected)
 assert.deepEqual(steps,io.moves)
 assert.deepEqual(clicks,[{p:expected,a:'type'}])
})

test('double click, right click, scroll, type_text, global Win key, DPI jitter tolerance, and polled focus',async()=>{
 const io=fixture()
 await perform(io,{id:1,bounds,plan:{...plan,action:'double_click'}},new AbortController().signal)
 assert.deepEqual(io.events,[true,false,true,false])

 const io2=fixture()
 await perform(io2,{id:1,bounds,plan:{...plan,action:'right_click'}},new AbortController().signal)
 assert.deepEqual(io2.events,['rdown','rup'])

 const io3=fixture()
 await perform(io3,{id:1,bounds,plan:{...plan,action:'scroll',deltaY:-360}},new AbortController().signal)
 assert.deepEqual(io3.events,[['wheel',-120],['wheel',-120],['wheel',-120]])

 const io4=fixture()
 io4.active=()=>999 // global Win key still works even if another window is active
 await perform(io4,{id:0,bounds:null,plan:{action:'key',key:'Win',reply:'Start'}},new AbortController().signal)
 assert.deepEqual(io4.events,[['key',[0x5B]]])

 const io5=fixture()
 await perform(io5,{id:1,bounds,plan:{action:'type_text',text:'Spotify',submit:true,reply:'Search'}},new AbortController().signal)
 assert.deepEqual(io5.events,['Spotify',['key',[0x0D]]])

 // Polled focus waits until active window catches up
 const io6=fixture()
 let checks=0
 io6.active=()=>++checks>=3?1:2
 await perform(io6,{id:1,bounds,plan},new AbortController().signal)
 assert.deepEqual(io6.events,[true,false])

 // Small <=4px DPI jitter succeeds; >4px physical move aborts
 const io7=fixture()
 let jittered=false
 const origMove=io7.move
 io7.move=p=>{origMove(p);if(!jittered){jittered=true;origMove({x:p.x+2,y:p.y-2})}}
 await perform(io7,{id:1,bounds,plan},new AbortController().signal)
 assert.deepEqual(io7.events,[true,false])

 const io8=fixture()
 let jumped=false
 const origMove8=io8.move
 io8.move=p=>{origMove8(p);if(!jumped){jumped=true;origMove8({x:p.x+10,y:p.y})}}
 await assert.rejects(perform(io8,{id:1,bounds,plan},new AbortController().signal),/User moved mouse/)
})

test('focus loss prevents delivery',async()=>{
 const io=fixture()
 io.active=()=>2
 await assert.rejects(perform(io,{id:1,bounds,plan},new AbortController().signal))
 assert.deepEqual(io.events,[])
})

test('drag steps smoothly from start to end and leaves cursor at end',async()=>{
 const io=fixture()
 const startPt=target(bounds,200,300)
 const endPt=target(bounds,700,600)
 const steps=[],clicks=[]
 await perform(
  io,
  {id:1,bounds,plan:{action:'drag',x:200,y:300,toX:700,toY:600,reply:'Drag'}},
  new AbortController().signal,
  {onStep:p=>steps.push(p),onClick:(p,a)=>clicks.push({p,a})}
 )
 assert.deepEqual(io.events,[true,false])
 assert.deepEqual(io.pos(),endPt)
 assert(io.moves.length>=16,`Expected smooth approach + drag steps, got ${io.moves.length}`)
 assert(io.moves.some(m=>m.x===startPt.x&&m.y===startPt.y),'Expected cursor to pass through drag start')
 assert.deepEqual(io.moves.at(-1),endPt)
 assert.deepEqual(steps,io.moves)
 assert.deepEqual(clicks,[{p:endPt,a:'drag'}])
})

test('shellTarget allows StartMenu <-> SearchHost transitions without strict active === id',async()=>{
 const io=fixture()
 const targetPt={x:-750,y:500}
 io.active=()=>999
 io.hit=p=>(p.x===targetPt.x&&p.y===targetPt.y?77:0)
 io.isShell=hwnd=>hwnd===1||hwnd===77
 await perform(
  io,
  {id:1,bounds,shellTarget:true,targetPoint:targetPt,plan:{...plan}},
  new AbortController().signal
 )
 assert.deepEqual(io.events,[true,false])
 assert.deepEqual(io.pos(),targetPt)

 const ioNonShell=fixture()
 ioNonShell.active=()=>999
 ioNonShell.hit=()=>888
 ioNonShell.isShell=hwnd=>hwnd===1
 await assert.rejects(
  perform(ioNonShell,{id:1,bounds,shellTarget:true,targetPoint:targetPt,plan:{...plan}},new AbortController().signal),
  /Window changed/
 )
})

test('edge-trajectory clamping completes smoothly without User moved mouse',async()=>{
 const monitor={x:0,y:0,width:1920,height:1080}
 const clampToMonitor=p=>({
  x:Math.max(monitor.x,Math.min(monitor.x+monitor.width-1,p.x)),
  y:Math.max(monitor.y,Math.min(monitor.y+monitor.height-1,p.y))
 })
 const edgeBounds={x:0,y:0,width:1920,height:1080,pid:9}
 for(const [origin,targetPt] of [
  [{x:500,y:4},{x:100,y:4}],
  [{x:100,y:1075},{x:500,y:1075}],
  [{x:4,y:100},{x:4,y:500}],
  [{x:1915,y:100},{x:1915,y:500}]
 ]){
  const io=fixture()
  let position=origin
  io.bounds=()=>edgeBounds
  io.pos=()=>position
  io.move=p=>{position=clampToMonitor(p);io.moves.push(position)}
  io.clamp=clampToMonitor
  await perform(
   io,
   {id:1,bounds:edgeBounds,targetPoint:targetPt,plan:{action:'click',x:0,y:0,reply:'Edge click'}},
   new AbortController().signal
  )
  assert.deepEqual(io.events,[true,false])
  assert.deepEqual(io.pos(),targetPt)
  assert(io.moves.length>=8,'Expected smooth intermediate edge trajectory steps')
 }
})

test('native bounds DWMWA_CLOAKED rejection, GetWindowRect fallback, and AttachThreadInput focus cleanup',()=>{
 const koffiPath=require.resolve('koffi')
 const controlPath=require.resolve('./control.cjs')
 const origKoffi=require.cache[koffiPath]
 const origControl=require.cache[controlPath]
 const state={
  cloaked:0,
  dwmRectHr:0,
  dwmRect:[10,20,310,220],
  winRect:[100,200,500,400],
  visible:1,
  iconic:0,
  fg:900,
  fgAfterAttach:900,
  currThread:11,
  fgThread:22,
  targetThread:33,
  attachFail:false,
  throwOnFocus:false,
  attachCalls:[],
  setFgCalls:[],
  bringCalls:[],
  className:'Windows.UI.Core.CoreWindow'
 }
 const writeRect=(buf,r)=>{
  if(!buf)return
  buf.writeInt32LE(r[0],0)
  buf.writeInt32LE(r[1],4)
  buf.writeInt32LE(r[2],8)
  buf.writeInt32LE(r[3],12)
 }
 const fakeFns={
  DwmGetWindowAttribute:(hwnd,attr,buf)=>{
   if(attr===14){
    if(buf)buf.writeUInt32LE(state.cloaked,0)
    return 0
   }
   if(attr===9){
    if(state.dwmRectHr!==0)return state.dwmRectHr
    writeRect(buf,state.dwmRect)
    return 0
   }
   return -1
  },
  GetWindowRect:(hwnd,buf)=>{writeRect(buf,state.winRect);return 1},
  IsWindowVisible:()=>state.visible,
  IsIconic:()=>state.iconic,
  GetWindowThreadProcessId:(hwnd,pidBuf)=>{
   if(pidBuf&&typeof pidBuf.writeUInt32LE==='function')pidBuf.writeUInt32LE(4242,0)
   if(hwnd===state.fg)return state.fgThread
   if(hwnd===777)return state.targetThread
   return state.currThread
  },
  GetForegroundWindow:()=>state.fg,
  GetCurrentThreadId:()=>state.currThread,
  AttachThreadInput:(a,b,attach)=>{
   state.attachCalls.push([a,b,Boolean(attach)])
   if(state.attachFail)return 0
   if(attach)state.fg=state.fgAfterAttach
   return 1
  },
  BringWindowToTop:hwnd=>{state.bringCalls.push(hwnd);return 1},
  SetForegroundWindow:hwnd=>{
   state.setFgCalls.push(hwnd)
   if(state.throwOnFocus)throw Error('focus boom')
   return state.fg===hwnd?1:0
  },
  GetClassNameW:(hwnd,buf,max)=>{
   const txt=state.className.slice(0,Math.max(0,(max||256)-1))
   if(Buffer.isBuffer(buf))buf.write(txt+'\0',0,'utf16le')
   else if(ArrayBuffer.isView(buf)){
    for(let i=0;i<txt.length;i++)buf[i]=txt.charCodeAt(i)
    buf[txt.length]=0
   }
   return txt.length
  },
  SetWindowPos:()=>1,
  WindowFromPoint:()=>0,
  GetAncestor:h=>h,
  SetCursorPos:()=>1,
  GetCursorPos:()=>1,
  GetAsyncKeyState:()=>0,
  SendInput:count=>count
 }
 try{
  require.cache[koffiPath]={
   id:koffiPath,filename:koffiPath,loaded:true,
   exports:{load:()=>({func:sig=>{
    const m=/\b([A-Za-z0-9_]+)\s*\(/.exec(sig)
    const fnName=m?m[1]:''
    return fakeFns[fnName]||( ()=>0 )
   }})}
  }
  delete require.cache[controlPath]
  const mockedIo=require('./control.cjs').native()

  // 1. DWMWA_CLOAKED !== 0 rejects even when IsWindowVisible === 1
  state.cloaked=2
  assert.throws(()=>mockedIo.bounds(777),/Unavailable window/)

  // 2. Uncloaked shell window falls back to GetWindowRect when DwmGetWindowAttribute(9) fails
  state.cloaked=0
  state.dwmRectHr=-2147467259
  assert.deepEqual(mockedIo.bounds(777),{x:100,y:200,width:400,height:200,pid:4242})
  assert.equal(mockedIo.isShell(777),true)

  // 3. focus(id) attaches curr->fg and curr->target threads and detaches both in finally
  state.fg=900
  state.fgAfterAttach=777
  mockedIo.focus(777)
  assert.deepEqual(state.setFgCalls,[777,777])
  assert.deepEqual(state.bringCalls,[777])
  assert.equal(state.attachCalls.length,4)
  assert.deepEqual(state.attachCalls.slice(0,2).sort((a,b)=>a[1]-b[1]),[[11,22,true],[11,33,true]])
  assert.deepEqual(state.attachCalls.slice(2,4).sort((a,b)=>a[1]-b[1]),[[11,22,false],[11,33,false]])

  // 4. UIPI/AttachThreadInput failure or BringWindowToTop error tolerates cleanup without throwing
  state.attachCalls.length=0
  state.fg=900
  state.attachFail=true
  assert.doesNotThrow(()=>mockedIo.focus(777))
 }finally{
  if(origKoffi)require.cache[koffiPath]=origKoffi
  else delete require.cache[koffiPath]
  if(origControl)require.cache[controlPath]=origControl
  else delete require.cache[controlPath]
 }

 if(process.platform==='win32'){
  const realIo=native()
  assert.equal(typeof realIo.raise,'function')
  assert.equal(typeof realIo.className,'function')
  assert.equal(typeof realIo.isShell,'function')
  assert.equal(typeof realIo.clamp,'function')
  const curPos=realIo.pos()
  assert.deepEqual(realIo.clamp(curPos),curPos)
  const clampedFar=realIo.clamp({x:-50000,y:-50000})
  assert(Number.isFinite(clampedFar.x)&&Number.isFinite(clampedFar.y))
  assert(clampedFar.x>-50000&&clampedFar.y>-50000)
  assert.throws(()=>realIo.bounds(0),/Unavailable window/)
  const koffi=require('koffi')
  const findWin=koffi.load('user32.dll').func('uintptr_t FindWindowW(str16, str16)')
  const tb=findWin('Shell_TrayWnd',null)
  if(tb){
   assert.equal(realIo.className(tb),'Shell_TrayWnd')
   assert.equal(realIo.isShell(tb),true)
   const b=realIo.bounds(tb)
   assert(b.width>0&&b.height>0&&b.pid>0)
  }
 }
})

test('interrupted drag releases button even if cursor restore throws',async()=>{
 const io=fixture(),stop=new AbortController()
 let buttonCalls=0
 io.button=b=>{io.events.push(b);buttonCalls++;if(b)stop.abort()}
 const origPos=io.pos
 io.pos=()=>buttonCalls>=2?(()=>{throw Error('Cursor gone')})():origPos()
 await assert.rejects(perform(io,{id:1,bounds,plan:{...plan,action:'drag',toX:1,toY:2}},stop.signal),/abort/i)
 assert.deepEqual(io.events,[true,false])
})

test('search separates web from chat, requires sources and ignores non-HTTPS links',async()=>{
 const request=async urls=>ask({signal:new AbortController().signal,key:'fake',search:true,text:'weather',
  history:[{role:'user',text:'private'}],fetcher:async(url,options)=>{
   const body=JSON.parse(options.body)
   assert.deepEqual(body.tools,[{google_search:{}}])
   assert.equal(body.contents.length,1)
   return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:'Result'}]},groundingMetadata:{groundingChunks:urls.map(uri=>({web:{uri}}))}}]})}
  }})
 assert.match(await request([]),/could not verify/)
 assert.equal(await request(['file:///ignore','https://example.org']),'Result\n\nSources\nhttps://example.org')
})

test('R2 TIMINGS are faster than v0.0.4 baseline with <50% simulated delay and Windows-safe wall-clock bounds',async()=>{
 assert(TIMINGS.stepDelayMs<9,`Expected stepDelayMs < 9, got ${TIMINGS.stepDelayMs}`)
 assert(TIMINGS.preClickMs<40,`Expected preClickMs < 40, got ${TIMINGS.preClickMs}`)
 assert(TIMINGS.rightClickHoldMs<25,`Expected rightClickHoldMs < 25, got ${TIMINGS.rightClickHoldMs}`)
 assert(TIMINGS.doubleClickGapMs<55,`Expected doubleClickGapMs < 55, got ${TIMINGS.doubleClickGapMs}`)
 assert(TIMINGS.typeSettleMs<150,`Expected typeSettleMs < 150, got ${TIMINGS.typeSettleMs}`)
 assert(TIMINGS.submitPauseMs<40,`Expected submitPauseMs < 40, got ${TIMINGS.submitPauseMs}`)
 assert(TIMINGS.focusPollMs<40,`Expected focusPollMs < 40, got ${TIMINGS.focusPollMs}`)
 assert(TIMINGS.focusDeadlineMs<480,`Expected focusDeadlineMs < 480, got ${TIMINGS.focusDeadlineMs}`)
 assert(TIMINGS.glideMaxSteps<40,`Expected glideMaxSteps < 40, got ${TIMINGS.glideMaxSteps}`)
 assert(TIMINGS.dragMaxSteps<90,`Expected dragMaxSteps < 90, got ${TIMINGS.dragMaxSteps}`)

 // Simulated delay sum via injected delay hook (< 50% of v0.0.4 baseline: 800px glide 40*9+40=400ms, drag 90*9+40+40*9=1210ms)
 {
  let simClickMs=0
  const io=fixture()
  await perform(
   io,
   {id:1,bounds,plan:{action:'click',x:800,y:0,reply:'Fast click'}},
   new AbortController().signal,
   {delay:async ms=>{simClickMs+=ms}}
  )
  assert.deepEqual(io.events,[true,false])
  assert(io.moves.length>=8,`Expected >= 8 smooth steps, got ${io.moves.length}`)
  assert(simClickMs<200,`Expected simulated click delay < 50% of 400ms baseline, got ${simClickMs}ms`)
 }

 {
  let simDragMs=0
  const io=fixture()
  await perform(
   io,
   {id:1,bounds,plan:{action:'drag',x:100,y:100,toX:900,toY:100,reply:'Fast drag'}},
   new AbortController().signal,
   {delay:async ms=>{simDragMs+=ms}}
  )
  assert.deepEqual(io.events,[true,false])
  assert(simDragMs<450,`Expected simulated drag delay < 50% of 900ms+ baseline, got ${simDragMs}ms`)
 }

 // Real wall-clock bounds on Windows (tolerant of parallel CI timer jitter; simulated sums stay strict above)
 {
  const io=fixture()
  const t0=Date.now()
  await perform(io,{id:1,bounds,plan:{action:'click',x:600,y:400,reply:'Real click'}},new AbortController().signal)
  const clickElapsed=Date.now()-t0
  assert(clickElapsed<1000,`Expected click elapsed < 1000ms, got ${clickElapsed}ms`)
  assert(io.moves.length>=8)
 }

 {
  const io=fixture()
  const t0=Date.now()
  await perform(io,{id:1,bounds,plan:{action:'drag',x:100,y:200,toX:800,toY:500,reply:'Real drag'}},new AbortController().signal)
  const dragElapsed=Date.now()-t0
  assert(dragElapsed<2200,`Expected drag elapsed < 2200ms, got ${dragElapsed}ms`)
  assert(io.moves.length>=12)
 }
})

test('R2 unrestricted keys (Alt+F4 non-global, Win+R global, F1-F12, Ctrl+Shift+Esc), canonicalizeChord, and emergency-stop block',async()=>{
 // canonicalizeChord matches Electron accelerators against Win32 chords
 assert.equal(canonicalizeChord('Control+Shift+Space'),'ctrl+shift+space')
 assert.equal(canonicalizeChord('ctrl + shift + space'),'ctrl+shift+space')
 assert.equal(canonicalizeChord('CmdOrCtrl+Alt+Del'),canonicalizeChord('alt + ctrl + delete'))
 assert.equal(canonicalizeChord('Win + Esc'),canonicalizeChord('Meta + Escape'))

 // Alt+F4 is allowed in parsePlan and non-global (must target external window, not SkyDesk)
 assert.equal(isGlobalKey('Alt+F4'),false)
 const altF4Plan=parsePlan(JSON.stringify({action:'key',key:'Alt+F4',reply:'Close external window'}))
 assert.equal(normalizeKey(altF4Plan.key),'Alt+F4')
 const ioExternal=fixture()
 await perform(ioExternal,{id:1,bounds,plan:altF4Plan},new AbortController().signal)
 assert.deepEqual(ioExternal.events,[['key',[0x12,0x73]]])
 const ioUnfocused=fixture()
 ioUnfocused.active=()=>999
 await assert.rejects(perform(ioUnfocused,{id:1,bounds,plan:altF4Plan},new AbortController().signal),/Window changed/)

 // Win+R is allowed in parsePlan and global
 assert.equal(isGlobalKey('Win+R'),true)
 const winRPlan=parsePlan(JSON.stringify({action:'key',key:'Win+R',reply:'Open Run'}))
 assert.equal(normalizeKey(winRPlan.key),'Win+R')
 const ioGlobal=fixture()
 ioGlobal.active=()=>999
 await perform(ioGlobal,{id:0,bounds:null,plan:winRPlan},new AbortController().signal)
 assert.deepEqual(ioGlobal.events,[['key',[0x5B,0x52]]])

 // F1-F12 and Ctrl+Shift+Esc work
 for(let n=1;n<=12;n++){
  const fk=parsePlan(JSON.stringify({action:'key',key:`F${n}`,reply:`F${n}`}))
  assert.equal(normalizeKey(fk.key),`F${n}`)
 }
 assert.equal(isGlobalKey('Ctrl+Shift+Esc'),true)
 assert(parseKeySpec('Ctrl+Shift+Esc'))

 // Ctrl+Alt+Delete and active emergency-stop shortcuts are rejected
 assert.throws(()=>parsePlan(JSON.stringify({action:'key',key:'Ctrl+Alt+Delete',reply:'SAS'})),/Invalid key/)
 assert.throws(()=>parsePlan(JSON.stringify({action:'key',key:'Control+Shift+Space',reply:'Stop'})),/Invalid key/)
 assert.throws(()=>parsePlan(JSON.stringify({action:'key',key:'Alt+X',reply:'Custom stop'}),{blockedAccelerators:['Alt+X']}),/Invalid key/)
 assert.throws(()=>parseKeySpec('Alt+X',{blockedAccelerators:['Alt+X']}),/Invalid key|blocked|reserved/i)
 // Default Control+Shift+Space becomes allowed when emergency stop was rebound away from it
 assert.doesNotThrow(()=>parsePlan(JSON.stringify({action:'key',key:'Ctrl+Shift+Space',reply:'Space'}),{blockedAccelerators:['Alt+X']}))
})
