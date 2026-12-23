const {setTimeout:delay}=require('node:timers/promises')
const {target}=require('./agent.cjs')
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
  button(pressed){const b=Buffer.alloc(40);b.writeUInt32LE(pressed?2:4,20);input(b)},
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
 const start=target(bounds,plan.x,plan.y)
 const end=plan.action==='drag'?target(bounds,plan.toX,plan.toY):start
 const wait=ms=>delay(ms,null,{signal})
 function guard(p){
  signal.throwIfAborted()
  if(io.active()!==id||!same(io.bounds(id),bounds)||io.hit(p)!==id)throw Error('Window changed')
 }
 signal.throwIfAborted()
 if(!['click','type','drag'].includes(plan.action)||!same(io.bounds(id),bounds))throw Error('Invalid request')
 io.focus(id)
 await wait(130)
 guard(start)
 if(!io.clear())throw Error('Input busy')
 const origin=io.pos()
 let last=origin
 function check(){
  const p=io.pos()
  if(p.x!==last.x||p.y!==last.y)throw Error('User moved mouse')
 }
 function move(p){check();guard(p);io.move(p);last=p}
 try{
  move(start)
  await wait(65)
  check();guard(start)
  if(!io.clear())throw Error('Input busy')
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
  }
 }finally{
  try{
   const p=io.pos()
   if(p.x===last.x&&p.y===last.y)io.move(origin)
  }catch{}
 }
}
module.exports={native,perform,same}
