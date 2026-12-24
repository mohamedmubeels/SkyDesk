const {setTimeout:delay}=require('node:timers/promises')
const {target}=require('./agent.cjs')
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
 'Win+Down':{vks:[VK.Win,VK.ArrowDown]},
 'Win+Up':{vks:[VK.Win,VK.ArrowUp]},
 'Win+Left':{vks:[VK.Win,VK.ArrowLeft]},
 'Win+Right':{vks:[VK.Win,VK.ArrowRight]},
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
const KEY_LOOKUP=new Map(Object.keys(KEY_SPECS).map(k=>[k.toLowerCase(),k]))
function normalizeKey(raw){
 if(typeof raw!=='string')return ''
 const cleaned=raw.trim().replace(/\s*\+\s*/g,'+').toLowerCase()
 return KEY_LOOKUP.get(cleaned)||''
}
function isGlobalKey(raw){
 const norm=normalizeKey(raw)
 return Boolean(norm&&KEY_SPECS[norm]?.global)
}
const POINTER_ACTIONS=new Set(['click','double_click','right_click','type','drag','scroll'])
function native(){
 const k=require('koffi'),user=k.load('user32.dll')
 const fn=s=>user.func(s)
 const getRect=k.load('dwmapi.dll').func('int DwmGetWindowAttribute(uintptr_t,uint32_t,void *,uint32_t)')
 const hit=fn('uintptr_t WindowFromPoint(int64_t)')
 const root=fn('uintptr_t GetAncestor(uintptr_t,uint32_t)')
 const focus=fn('int SetForegroundWindow(uintptr_t)')
 const active=fn('uintptr_t GetForegroundWindow()')
 const move=fn('int SetCursorPos(int,int)')
 const pos=fn('int GetCursorPos(void *)')
 const down=fn('int16_t GetAsyncKeyState(int)')
 const send=fn('uint32_t SendInput(uint32_t,void *,int)')
 const iconic=fn('int IsIconic(uintptr_t)')
 const thread=fn('uint32_t GetWindowThreadProcessId(uintptr_t,void *)')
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
  b.writeUInt32LE((spec.extended?1:0)|(up?2:0),12)
  input(b)
 }
 return {
  bounds(id){
   const b=Buffer.alloc(16),pid=Buffer.alloc(4)
   if(!thread(id,pid)||iconic(id)||getRect(id,9,b,16)!==0)throw Error('Unavailable window')
   const x=b.readInt32LE(),y=b.readInt32LE(4)
   const width=b.readInt32LE(8)-x,height=b.readInt32LE(12)-y
   if(width<=0||height<=0)throw Error('Unavailable window')
   return {x,y,width,height,pid:pid.readUInt32LE()}
  },
  focus,active,
  clear:()=>![1,2,4,16,17,18,91,92].some(key=>down(key)<0),
  hit:p=>root(hit(BigInt.asIntN(64,(BigInt(p.y)<<32n)|BigInt(p.x>>>0))),2),
  move:p=>{if(!move(p.x,p.y))throw Error('Pointer unavailable')},
  pos(){const b=Buffer.alloc(8);if(!pos(b))throw Error('Pointer unavailable');return {x:b.readInt32LE(),y:b.readInt32LE(4)}},
  button(pressed){mouseFlag(pressed?2:4)},
  rightButton(pressed){mouseFlag(pressed?8:16)},
  wheel(deltaY){mouseFlag(0x0800,Math.max(-1200,Math.min(1200,Math.round(deltaY))))},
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
async function perform(io,{id,bounds,plan},signal){
 const wait=ms=>delay(ms,null,{signal})
 signal.throwIfAborted()
 async function waitFocus(){
  const deadline=Date.now()+480
  io.focus(id)
  let retried=false
  while(Date.now()<deadline){
   signal.throwIfAborted()
   if(io.active()===id)return
   await wait(40)
   if(!retried&&Date.now()>deadline-240){
    retried=true
    try{io.focus(id)}catch{}
   }
  }
 }
 if(plan.action==='key'){
  const norm=normalizeKey(plan.key)
  const spec=KEY_SPECS[norm]
  if(!spec)throw Error('Invalid key')
  if(!spec.global){
   if(!same(io.bounds(id),bounds))throw Error('Invalid request')
   await waitFocus()
   signal.throwIfAborted()
   if(io.active()!==id||!same(io.bounds(id),bounds))throw Error('Window changed')
  }
  if(!io.clear())throw Error('Input busy')
  io.key(spec.vks)
  return
 }
 if(plan.action==='type_text'){
  if(!same(io.bounds(id),bounds))throw Error('Invalid request')
  await waitFocus()
  signal.throwIfAborted()
  if(io.active()!==id||!same(io.bounds(id),bounds))throw Error('Window changed')
  if(!io.clear())throw Error('Input busy')
  io.type(plan.text)
  if(plan.submit){
   await wait(40)
   signal.throwIfAborted()
   io.key(KEY_SPECS.Enter.vks)
  }
  return
 }
 if(!POINTER_ACTIONS.has(plan.action)||!same(io.bounds(id),bounds))throw Error('Invalid request')
 const start=target(bounds,plan.x,plan.y)
 const end=plan.action==='drag'?target(bounds,plan.toX,plan.toY):start
 function guard(p){
  signal.throwIfAborted()
  if(io.active()!==id||!same(io.bounds(id),bounds)||io.hit(p)!==id)throw Error('Window changed')
 }
 await waitFocus()
 guard(start)
 if(!io.clear())throw Error('Input busy')
 const origin=io.pos()
 let last=origin
 function check(){
  const p=io.pos()
  if(Math.hypot(p.x-last.x,p.y-last.y)>4)throw Error('User moved mouse')
 }
 function move(p){check();guard(p);io.move(p);last=p}
 try{
  move(start)
  await wait(70)
  check();guard(start)
  if(!io.clear())throw Error('Input busy')
  if(plan.action==='right_click'){
   io.rightButton(true)
   try{await wait(25)}finally{io.rightButton(false)}
  }else if(plan.action==='scroll'){
   io.wheel(plan.deltaY)
  }else if(plan.action==='double_click'){
   io.button(true)
   try{}finally{io.button(false)}
   await wait(55)
   check();guard(start)
   io.button(true)
   try{}finally{io.button(false)}
  }else{
   io.button(true)
   try{
    if(plan.action==='drag'){
     const count=Math.min(90,Math.max(12,Math.ceil(Math.hypot(end.x-start.x,end.y-start.y)/8)))
     for(let i=1;i<=count;i++){
      await wait(9)
      move({x:Math.round(start.x+(end.x-start.x)*i/count),y:Math.round(start.y+(end.y-start.y)*i/count)})
     }
    }
   }finally{io.button(false)}
   if(plan.action==='type'){
    await wait(150)
    check();guard(start)
    if(!io.clear())throw Error('Input busy')
    io.type(plan.text)
    if(plan.submit){
     await wait(40)
     signal.throwIfAborted()
     io.key(KEY_SPECS.Enter.vks)
    }
   }
  }
 }finally{
  try{
   const p=io.pos()
   if(Math.hypot(p.x-last.x,p.y-last.y)<=4)io.move(origin)
  }catch{}
 }
}
module.exports={native,perform,same,KEY_SPECS,normalizeKey,isGlobalKey}
