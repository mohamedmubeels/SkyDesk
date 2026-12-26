const {setTimeout:delay}=require('node:timers/promises')
const {target}=require('./agent.cjs')
const {canonicalizeChord,parseKeySpec,normalizeKey,isGlobalKey}=require('./logic.cjs')

const TIMINGS=Object.freeze({
 glideMaxSteps:20,
 glideStepPx:40,
 stepDelayMs:4,
 preClickMs:30,
 leftClickHoldMs:22,
 rightClickHoldMs:24,
 doubleClickGapMs:45,
 wheelNotchGapMs:10,
 dragMaxSteps:32,
 dragStepPx:22,
 typeSettleMs:50,
 submitPauseMs:20,
 focusPollMs:15,
 focusRetryMs:120,
 focusDeadlineMs:360
})

function normalizeWheelDelta(raw){
 const n=Math.round(Number(raw))
 if(!Number.isFinite(n)||n===0)return -360
 if(Math.abs(n)<40)return Math.max(-1200,Math.min(1200,Math.sign(n)*Math.min(10,Math.abs(n))*120))
 return Math.max(-1200,Math.min(1200,n))
}

const VK={
 Shift:{vk:0x10,extended:false},
 Ctrl:{vk:0x11,extended:false},
 Alt:{vk:0x12,extended:false},
 Win:{vk:0x5B,extended:true},
 Backspace:{vk:0x08,extended:false},
 Tab:{vk:0x09,extended:false},
 Enter:{vk:0x0D,extended:false},
 Escape:{vk:0x1B,extended:false},
 Space:{vk:0x20,extended:false},
 PageUp:{vk:0x21,extended:true},
 PageDown:{vk:0x22,extended:true},
 End:{vk:0x23,extended:true},
 Home:{vk:0x24,extended:true},
 ArrowLeft:{vk:0x25,extended:true},
 ArrowUp:{vk:0x26,extended:true},
 ArrowRight:{vk:0x27,extended:true},
 ArrowDown:{vk:0x28,extended:true},
 Delete:{vk:0x2E,extended:true}
}
const KEY_SPECS={
 Enter:{vks:[VK.Enter]},
 Escape:{vks:[VK.Escape]},
 Tab:{vks:[VK.Tab]},
 'Shift+Tab':{vks:[VK.Shift,VK.Tab]},
 Backspace:{vks:[VK.Backspace]},
 Delete:{vks:[VK.Delete]},
 Space:{vks:[VK.Space]},
 ArrowUp:{vks:[VK.ArrowUp]},
 ArrowDown:{vks:[VK.ArrowDown]},
 ArrowLeft:{vks:[VK.ArrowLeft]},
 ArrowRight:{vks:[VK.ArrowRight]},
 Home:{vks:[VK.Home]},
 End:{vks:[VK.End]},
 PageUp:{vks:[VK.PageUp]},
 PageDown:{vks:[VK.PageDown]},
 Win:{vks:[VK.Win],global:true},
 'Win+D':{vks:[VK.Win,{vk:0x44,extended:false}],global:true},
 'Win+Down':{vks:[VK.Win,VK.ArrowDown],global:true},
 'Win+Up':{vks:[VK.Win,VK.ArrowUp],global:true},
 'Win+Left':{vks:[VK.Win,VK.ArrowLeft],global:true},
 'Win+Right':{vks:[VK.Win,VK.ArrowRight],global:true},
 'Alt+Tab':{vks:[VK.Alt,VK.Tab],global:true},
 'Ctrl+A':{vks:[VK.Ctrl,{vk:0x41,extended:false}]},
 'Ctrl+C':{vks:[VK.Ctrl,{vk:0x43,extended:false}]},
 'Ctrl+V':{vks:[VK.Ctrl,{vk:0x56,extended:false}]},
 'Ctrl+X':{vks:[VK.Ctrl,{vk:0x58,extended:false}]},
 'Ctrl+Z':{vks:[VK.Ctrl,{vk:0x5A,extended:false}]},
 'Ctrl+Y':{vks:[VK.Ctrl,{vk:0x59,extended:false}]},
 'Ctrl+F':{vks:[VK.Ctrl,{vk:0x46,extended:false}]},
 'Ctrl+L':{vks:[VK.Ctrl,{vk:0x4C,extended:false}]},
 'Ctrl+T':{vks:[VK.Ctrl,{vk:0x54,extended:false}]},
 'Ctrl+W':{vks:[VK.Ctrl,{vk:0x57,extended:false}]},
 'Ctrl+S':{vks:[VK.Ctrl,{vk:0x53,extended:false}]},
 'Ctrl+Tab':{vks:[VK.Ctrl,VK.Tab]},
 'Ctrl+Shift+Tab':{vks:[VK.Ctrl,VK.Shift,VK.Tab]},
 'Ctrl+Shift+Esc':{vks:[VK.Ctrl,VK.Shift,VK.Escape],global:true}
}

const SHELL_CLASSES=new Set([
 'Shell_TrayWnd',
 'Shell_SecondaryTrayWnd',
 'Windows.UI.Core.CoreWindow',
 'Progman',
 'WorkerW',
 'XamlExplorerHostWindow',
 'NotifyIconOverflowWindow',
 '#32768'
])
const POPUP_CLASS_RE=/popup|menu|drop.?shadow|xaml.?island|tooltip|combolbox/i
const POINTER_ACTIONS=new Set(['click','double_click','right_click','type','drag','scroll'])
function native(){
 const k=require('koffi'),user=k.load('user32.dll'),kernel=k.load('kernel32.dll')
 const fn=s=>user.func(s)
 const getRect=k.load('dwmapi.dll').func('int DwmGetWindowAttribute(uintptr_t,uint32_t,void *,uint32_t)')
 const winRect=fn('int GetWindowRect(uintptr_t,void *)')
 const hit=fn('uintptr_t WindowFromPoint(int64_t)')
 const root=fn('uintptr_t GetAncestor(uintptr_t,uint32_t)')
 const getWindow=fn('uintptr_t GetWindow(uintptr_t,uint32_t)')
 const setFocus=fn('int SetForegroundWindow(uintptr_t)')
 const active=fn('uintptr_t GetForegroundWindow()')
 const bringToTop=fn('int BringWindowToTop(uintptr_t)')
 const setWindowPos=fn('int SetWindowPos(uintptr_t,intptr_t,int,int,int,int,uint32_t)')
 const getClassName=fn('int GetClassNameW(uintptr_t,void *,int)')
 const getWindowText=fn('int GetWindowTextW(uintptr_t,void *,int)')
 const isVisible=fn('int IsWindowVisible(uintptr_t)')
 const attachThread=fn('int AttachThreadInput(uint32_t,uint32_t,int)')
 const currThreadId=kernel.func('uint32_t GetCurrentThreadId()')
 const monitorFromPoint=fn('uintptr_t MonitorFromPoint(int64_t,uint32_t)')
 const getMonitorInfo=fn('int GetMonitorInfoW(uintptr_t,void *)')
 const move=fn('int SetPhysicalCursorPos(int,int)')
 const pos=fn('int GetPhysicalCursorPos(void *)')
 const down=fn('int16_t GetAsyncKeyState(int)')
 const send=fn('uint32_t SendInput(uint32_t,void *,int)')
 const mapVk=fn('uint32_t MapVirtualKeyW(uint32_t,uint32_t)')
 const iconic=fn('int IsIconic(uintptr_t)')
 const thread=fn('uint32_t GetWindowThreadProcessId(uintptr_t,void *)')
 const guiThreadInfo=fn('int GetGUIThreadInfo(uint32_t,void *)')
 const WATCH_KEYS=[[1,'Left mouse'],[2,'Right mouse'],[4,'Middle mouse'],[16,'Shift'],[17,'Ctrl'],[18,'Alt'],[91,'Win'],[92,'Win']]
 const MODIFIER_VKS=new Set([0x10,0x11,0x12,0x5B,0x5C,0xA0,0xA1,0xA2,0xA3,0xA4,0xA5])
 const recentSyntheticModifiers=new Map()
 function className(hwnd){
  if(!hwnd)return ''
  const b=Buffer.alloc(512)
  const len=getClassName(hwnd,b,256)
  return len>0?b.toString('utf16le',0,len*2):''
 }
 function title(hwnd){
  if(!hwnd)return ''
  const b=Buffer.alloc(1024)
  const len=getWindowText(hwnd,b,512)
  return len>0?b.toString('utf16le',0,len*2):''
 }
 function focus(id){
  if(!id)return 0
  if(setFocus(id)&&active()===id)return 1
  let attachedFg=false,attachedTarget=false
  let fgThread=0,targetThread=0
  const currThread=currThreadId()
  try{
   const fg=active()
   fgThread=fg?thread(fg,null):0
   targetThread=thread(id,null)
   if(fgThread&&fgThread!==currThread){
    try{attachedFg=Boolean(attachThread(currThread,fgThread,1))}catch{}
   }
   if(targetThread&&targetThread!==currThread&&targetThread!==fgThread){
    try{attachedTarget=Boolean(attachThread(currThread,targetThread,1))}catch{}
   }
   try{bringToTop(id)}catch{}
   return setFocus(id)
  }finally{
   if(attachedTarget){try{attachThread(currThread,targetThread,0)}catch{}}
   if(attachedFg){try{attachThread(currThread,fgThread,0)}catch{}}
  }
 }
 function input(b){if(send(b.length/40,b,40)!==b.length/40)throw Error('Blocked input')}
 function mouseFlag(flag,mouseData=0){
  const b=Buffer.alloc(40)
  if(mouseData)b.writeInt32LE(mouseData,16)
  b.writeUInt32LE(flag,20)
  input(b)
 }
 function sendVk(spec,up){
  const b=Buffer.alloc(40)
  b.writeUInt32LE(1,0)
  b.writeUInt16LE(spec.vk,8)
  b.writeUInt16LE(mapVk(spec.vk,0),10)
  b.writeUInt32LE((spec.extended?1:0)|(up?2:0),12)
  input(b)
  if(MODIFIER_VKS.has(spec.vk)){
   if(up)recentSyntheticModifiers.delete(spec.vk)
   else recentSyntheticModifiers.set(spec.vk,{ext:Boolean(spec.extended),ts:Date.now()})
  }
 }
 function heldKeys(){
  const names=[]
  for(const [vk,label] of WATCH_KEYS){
   if(down(vk)<0&&!names.includes(label))names.push(label)
  }
  return names
 }
 function releaseSynthetic(){
  const now=Date.now()
  let released=false
  for(const [vk,rec] of recentSyntheticModifiers){
   if(down(vk)>=0){recentSyntheticModifiers.delete(vk);continue}
   if(now-rec.ts<=30000){
    try{sendVk({vk,extended:rec.ext},true);released=true}catch{}
   }
  }
  return released
 }
 return {
  bounds(id){
   const b=Buffer.alloc(16),pid=Buffer.alloc(4),cloaked=Buffer.alloc(4)
   if(!id||!thread(id,pid)||iconic(id)||isVisible(id)===0)throw Error('Unavailable window')
   if(getRect(id,14,cloaked,4)===0&&cloaked.readUInt32LE(0)!==0)throw Error('Unavailable window')
   if(getRect(id,9,b,16)!==0&&!winRect(id,b))throw Error('Unavailable window')
   const x=b.readInt32LE(),y=b.readInt32LE(4)
   const width=b.readInt32LE(8)-x,height=b.readInt32LE(12)-y
   if(width<=0||height<=0)throw Error('Unavailable window')
   return {x,y,width,height,pid:pid.readUInt32LE()}
  },
  focus,active,
  focusToken(){
   // GUITHREADINFO on the packaged Windows x64 target. Only HWND identity, never field contents.
   const b=Buffer.alloc(72);b.writeUInt32LE(b.length,0)
   if(!guiThreadInfo(0,b))return null
   return b.readBigUInt64LE(16).toString()
  },
  raise:hwnd=>hwnd?Boolean(setWindowPos(hwnd,-1,0,0,0,0,0x0001|0x0002|0x0010|0x0040)):false,
  className,
  title,
  isShell:hwnd=>SHELL_CLASSES.has(className(hwnd)),
  isPopup(hwnd){
   if(!hwnd)return false
   const cls=className(hwnd)
   if(SHELL_CLASSES.has(cls)||POPUP_CLASS_RE.test(cls))return true
   try{return Boolean(getWindow(hwnd,4))}catch{return false}
  },
  clear:()=>!WATCH_KEYS.some(([vk])=>down(vk)<0),
  heldKeys,
  releaseSynthetic,
  hit:p=>root(hit(BigInt.asIntN(64,(BigInt(p.y)<<32n)|BigInt(p.x>>>0))),2),
  clamp(p){
   const m=monitorFromPoint(BigInt.asIntN(64,(BigInt(p.y)<<32n)|BigInt(p.x>>>0)),2)
   if(!m)return p
   const mi=Buffer.alloc(40)
   mi.writeUInt32LE(40,0)
   if(!getMonitorInfo(m,mi))return p
   return {
    x:Math.max(mi.readInt32LE(4),Math.min(mi.readInt32LE(12)-1,p.x)),
    y:Math.max(mi.readInt32LE(8),Math.min(mi.readInt32LE(16)-1,p.y))
   }
  },
  move:p=>{if(!move(p.x,p.y))throw Error('Pointer unavailable')},
  pos(){const b=Buffer.alloc(8);if(!pos(b))throw Error('Pointer unavailable');return {x:b.readInt32LE(),y:b.readInt32LE(4)}},
  button(pressed){mouseFlag(pressed?2:4)},
  rightButton(pressed){mouseFlag(pressed?8:16)},
  wheel(deltaY){
   // perform() already normalized the model's delta; do not re-expand a partial notch.
   const total=Math.max(-1200,Math.min(1200,Math.round(Number(deltaY))))
   if(!Number.isFinite(total)||!total)return
   const sign=Math.sign(total)
   let rem=Math.abs(total)
   while(rem>0){
    const notch=Math.min(120,rem)
    mouseFlag(0x0800,sign*notch)
    rem-=notch
   }
  },
  key(vks){
   const pressed=[]
   try{
    for(const spec of vks){sendVk(spec,false);pressed.push(spec)}
   }finally{
    for(let i=pressed.length-1;i>=0;i--){try{sendVk(pressed[i],true)}catch{}}
   }
  },
  type(text){
   const b=Buffer.alloc(text.length*80)
   for(let i=0;i<text.length*2;i++){
    b.writeUInt32LE(1,i*40)
    b.writeUInt16LE(text.charCodeAt(i>>1),i*40+10)
    b.writeUInt32LE(i%2?6:4,i*40+12)
   }
   input(b)
  }
 }
}
function same(a,b){return Boolean(a&&b)&&['x','y','width','height','pid'].every(k=>a[k]===b[k])}
async function perform(io,item,signal,hooks){
 const {id,bounds,plan}=item
 const shellTarget=Boolean(item.shellTarget)
 const samePidPopup=Boolean(item.samePidPopup)
 const delayFn=typeof hooks?.delay==='function'?hooks.delay:delay
 const wait=async ms=>{
  signal.throwIfAborted()
  await delayFn(ms,null,{signal})
  signal.throwIfAborted()
 }
 signal.throwIfAborted()
 function isFocusedTarget(){
  const fg=io.active()
  if(fg===id)return true
  if(shellTarget)return fg===id||Boolean(io.isShell?.(fg))
  if(samePidPopup&&fg){
   try{return io.bounds(fg).pid===bounds.pid}catch{return false}
  }
  return false
 }
 function focusToken(){try{return io.focusToken?.()??null}catch{return null}}
 function requireSubmitFocus(token){
  if(!same(io.bounds(id),bounds)||io.active()!==id||(token!==null&&focusToken()!==token))throw Error('Focus changed before submission; text was entered but Enter was not sent.')
 }
 async function waitFocus(){
  if(isFocusedTarget())return
  if(shellTarget&&POINTER_ACTIONS.has(plan.action))return
  const deadline=Date.now()+TIMINGS.focusDeadlineMs
  let waited=0
  try{io.focus(id)}catch{}
  if(shellTarget)return
  let retried=false
  while(waited<TIMINGS.focusDeadlineMs&&Date.now()<deadline){
   signal.throwIfAborted()
   if(isFocusedTarget())return
   await wait(TIMINGS.focusPollMs)
   waited+=TIMINGS.focusPollMs
   if(!retried&&(waited>=TIMINGS.focusDeadlineMs-TIMINGS.focusRetryMs||Date.now()>deadline-TIMINGS.focusRetryMs)){
    retried=true
    try{io.focus(id)}catch{}
   }
  }
 }
 async function ensureInputClear(){
  if(io.clear())return
  if(typeof io.releaseSynthetic==='function'){
   try{io.releaseSynthetic()}catch{}
   if(io.clear())return
  }
  const deadline=Date.now()+350
  while(Date.now()<deadline){
   await wait(25)
   if(io.clear())return
  }
  const held=typeof io.heldKeys==='function'?io.heldKeys():[]
  throw Error(held.length?`Input busy (${held.join('/')} held — release and retry)`:'Input busy')
 }
 if(plan.action==='key'){
  const blockedAccelerators=item.blockedAccelerators!==undefined
   ?item.blockedAccelerators
   :hooks?.blockedAccelerators
  const spec=parseKeySpec(plan.key,{blockedAccelerators})
  if(!spec)throw Error('Invalid key')
  if(!spec.global){
   if(!same(io.bounds(id),bounds))throw Error('Invalid request')
   await waitFocus()
   signal.throwIfAborted()
   if(!same(io.bounds(id),bounds)||(!isFocusedTarget()))throw Error('Window changed')
  }
  await ensureInputClear()
  if(hooks?.beforeDispatch){await hooks.beforeDispatch();signal.throwIfAborted();await ensureInputClear()}
  if(!spec.global&&(!same(io.bounds(id),bounds)||(!isFocusedTarget())))throw Error('Window changed')
  io.key(spec.vks)
  return
 }
 if(plan.action==='type_text'){
  if(!same(io.bounds(id),bounds))throw Error('Invalid request')
  await waitFocus()
  signal.throwIfAborted()
  if(!same(io.bounds(id),bounds)||(!isFocusedTarget()))throw Error('Window changed')
  await ensureInputClear()
  if(hooks?.beforeDispatch){await hooks.beforeDispatch();signal.throwIfAborted();await ensureInputClear()}
  if(!same(io.bounds(id),bounds)||(!isFocusedTarget()))throw Error('Window changed')
  const token=focusToken()
  io.type(plan.text)
  if(plan.submit){
   await wait(TIMINGS.submitPauseMs)
   signal.throwIfAborted()
   requireSubmitFocus(token)
   await ensureInputClear()
   requireSubmitFocus(token)
   io.key(KEY_SPECS.Enter.vks)
  }
  return
 }
 if(!POINTER_ACTIONS.has(plan.action)||!same(io.bounds(id),bounds))throw Error('Invalid request')
 const start=item.targetPoint||target(bounds,plan.x,plan.y)
 const end=plan.action==='drag'?(item.endPoint||target(bounds,plan.toX,plan.toY)):start
 function checkIntegrity(){
  signal.throwIfAborted()
  if(!same(io.bounds(id),bounds)||(!shellTarget&&!isFocusedTarget()))throw Error('Window changed')
 }
 function guard(p){
  checkIntegrity()
  const hitId=io.hit(p)
  if(shellTarget){
   if(hitId!==id&&!io.isShell?.(hitId))throw Error('Window changed')
  }else if(samePidPopup&&hitId!==id){
   let hitSamePid=false
   try{hitSamePid=io.bounds(hitId).pid===bounds.pid}catch{}
   if(!hitSamePid&&!io.isShell?.(hitId))throw Error('Window changed')
  }else if(hitId!==id){
   throw Error('Window changed')
  }
 }
 await waitFocus()
 guard(start)
 await ensureInputClear()
 const origin=io.pos()
 let last=origin
 function check(){
  const p=io.pos()
  if(Math.hypot(p.x-last.x,p.y-last.y)>4)throw Error('User moved mouse')
 }
 function clampStep(p,from,to){
  if(io.clamp)return io.clamp(p)
  return {
   x:from&&to&&from.x>=0&&to.x>=0?Math.max(0,p.x):p.x,
   y:from&&to&&from.y>=0&&to.y>=0?Math.max(0,p.y):p.y
  }
 }
 function moveStep(p){
  check()
  checkIntegrity()
  io.move(p)
  last=p
  hooks?.onStep?.(p)
 }
 async function glide(from,to){
  const dx=to.x-from.x,dy=to.y-from.y
  const dist=Math.hypot(dx,dy)
  if(dist<=2){
   moveStep(clampStep(to,from,to))
   return
  }
  const steps=Math.min(TIMINGS.glideMaxSteps,Math.max(8,Math.round(dist/TIMINGS.glideStepPx)))
  const perpLen=Math.min(28,Math.max(0,dist*0.08))
  let sign=((from.x+from.y)&1)?1:-1
  const nxBase=(-dy/dist)*perpLen
  const nyBase=(dx/dist)*perpLen
  const midX=(from.x+to.x)/2,midY=(from.y+to.y)/2
  const cPos={x:Math.round(midX+nxBase*sign),y:Math.round(midY+nyBase*sign)}
  const cNeg={x:Math.round(midX-nxBase*sign),y:Math.round(midY-nyBase*sign)}
  if(io.clamp){
   const clPos=io.clamp(cPos),clNeg=io.clamp(cNeg)
   const ovPos=Math.hypot(clPos.x-cPos.x,clPos.y-cPos.y)
   const ovNeg=Math.hypot(clNeg.x-cNeg.x,clNeg.y-cNeg.y)
   if(ovPos>0&&ovNeg<ovPos)sign=-sign
  }else if((cPos.y<0&&from.y>=0&&to.y>=0&&cNeg.y>=0)||(cPos.x<0&&from.x>=0&&to.x>=0&&cNeg.x>=0)){
   sign=-sign
  }
  const cx=midX+nxBase*sign
  const cy=midY+nyBase*sign
  for(let i=1;i<=steps;i++){
   await wait(TIMINGS.stepDelayMs)
   const t=i/steps
   const u=t*t*(3-2*t)
   const omt=1-u
   const x=i===steps?to.x:Math.round(omt*omt*from.x+2*omt*u*cx+u*u*to.x)
   const y=i===steps?to.y:Math.round(omt*omt*from.y+2*omt*u*cy+u*u*to.y)
   moveStep(clampStep({x,y},from,to))
  }
 }
 await glide(origin,start)
 await wait(TIMINGS.preClickMs)
 check()
 guard(start)
 await ensureInputClear()
 check()
 guard(start)
 function requireExactPoint(point){
  const actual=io.pos()
  if(Math.hypot(actual.x-point.x,actual.y-point.y)>1)throw Error('Pointer could not reach the exact target')
  return actual
 }
 guard(requireExactPoint(start))
 if(hooks?.beforeDispatch){
  await hooks.beforeDispatch()
  signal.throwIfAborted();check();await ensureInputClear();check();guard(requireExactPoint(start))
 }
 if(plan.action==='right_click'){
  hooks?.onClick?.(start,plan.action)
  io.rightButton(true)
  try{await wait(Math.max(TIMINGS.rightClickHoldMs,Number(hooks?.holdMs)||0))}finally{io.rightButton(false)}
 }else if(plan.action==='scroll'){
  hooks?.onClick?.(start,plan.action)
  const total=normalizeWheelDelta(plan.deltaY)
  let remaining=Math.abs(total)
  while(remaining>0){
   signal.throwIfAborted()
   check();guard(requireExactPoint(start))
   const delta=Math.min(120,remaining)
   io.wheel(Math.sign(total)*delta)
   remaining-=delta
   if(remaining>0)await wait(TIMINGS.wheelNotchGapMs)
  }
 }else if(plan.action==='double_click'){
  const hold=Math.max(TIMINGS.leftClickHoldMs,Number(hooks?.holdMs)||0)
  hooks?.onClick?.(start,plan.action)
  io.button(true)
  try{await wait(hold)}finally{io.button(false)}
  await wait(TIMINGS.doubleClickGapMs)
  check()
  guard(requireExactPoint(start))
  await ensureInputClear()
  guard(requireExactPoint(start))
  io.button(true)
  try{await wait(hold)}finally{io.button(false)}
 }else{
  if(plan.action!=='drag')hooks?.onClick?.(start,plan.action)
  io.button(true)
  try{
   if(plan.action==='drag'){
    const dragDist=Math.hypot(end.x-start.x,end.y-start.y)
    const count=Math.min(TIMINGS.dragMaxSteps,Math.max(12,Math.ceil(dragDist/TIMINGS.dragStepPx)))
    for(let i=1;i<=count;i++){
     await wait(TIMINGS.stepDelayMs)
     const t=i/count
     const u=t*t*(3-2*t)
     const rawPt={x:Math.round(start.x+(end.x-start.x)*u),y:Math.round(start.y+(end.y-start.y)*u)}
     const pt=clampStep(rawPt,start,end)
     check()
     if(item.endPoint)checkIntegrity()
     else guard(pt)
     io.move(pt)
     last=pt
     hooks?.onStep?.(pt)
    }
    requireExactPoint(end)
    hooks?.onClick?.(end,plan.action)
   }else{
    await wait(Math.max(TIMINGS.leftClickHoldMs,Number(hooks?.holdMs)||0))
   }
  }finally{io.button(false)}
  if(plan.action==='type'){
   await wait(TIMINGS.typeSettleMs)
   check()
   guard(start)
   await ensureInputClear()
   guard(requireExactPoint(start))
   const token=focusToken()
   io.type(plan.text)
   if(plan.submit){
    await wait(TIMINGS.submitPauseMs)
    signal.throwIfAborted()
    requireSubmitFocus(token)
    await ensureInputClear()
    requireSubmitFocus(token)
    io.key(KEY_SPECS.Enter.vks)
   }
  }
 }
}
module.exports={
 native,
 perform,
 same,
 normalizeWheelDelta,
 KEY_SPECS,
 TIMINGS,
 canonicalizeChord,
 parseKeySpec,
 normalizeKey,
 isGlobalKey
}
