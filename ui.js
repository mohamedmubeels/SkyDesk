const $=id=>document.getElementById(id)
const form=document.querySelector('form'), note=document.querySelector('output')
const log=[]
let idle,version=0,busy=false,rec,limit
const resize=()=>desk.size(document.body.classList.contains('mini')?0:document.querySelector('main').offsetHeight+30)
new ResizeObserver(resize).observe(document.querySelector('main'))
function compact(value){
 document.body.classList.toggle('mini',value)
 resize()
}
function resetIdle(){
 clearTimeout(idle)
 idle=setTimeout(()=>{
  if(!busy && !rec && $('settings').hidden && $('past').hidden && !$('prompt').value && !form.matches(':hover,:focus-within')) compact(true)
 },6000)
}
form.onmouseleave=resetIdle
form.onfocusout=resetIdle
function message(s){
 note.textContent=s
 note.hidden=!s
 note.scrollTop=note.scrollHeight
 resetIdle()
}
function panel(id){
 const open=$(id).hidden
 $('past').hidden=$('settings').hidden=true
 $(id).hidden=!open
 message('')
}
$('orb').onclick=()=>{if(!busy&&!rec) compact(!document.body.classList.contains('mini'))}
$('gear').onclick=()=>panel('settings')
$('history').onclick=()=>{$('past').textContent=log.join('\n\n')||'No messages yet.';panel('past')}
$('save').onclick=()=>{
 desk.key($('secret').value)
 message($('secret').value.trim()?'Session key set.':'Session key cleared.')
 $('secret').value=''
 $('settings').hidden=true
}
$('quit').onclick=desk.quit
function working(v){
 busy=v
 $('action').textContent=v?'■':'↑'
 $('action').title=v?'Stop':'Send'
}
function release(){
 clearTimeout(limit)
 if(rec){
  rec.stream.getTracks().forEach(t=>t.stop())
  rec.ctx.close()
  rec=null
 }
 $('voice').classList.remove('live')
}
function cancel(){
 version++
 release()
 working(false)
 speechSynthesis.cancel()
 message('')
}
desk.on('stop',cancel)
desk.on('expand',()=>{compact(false);$('prompt').focus()})
document.onkeydown=e=>{if(e.key==='Escape'){desk.stop();$('settings').hidden=$('past').hidden=true}}
async function send(text,audio){
 const id=++version
 speechSynthesis.cancel()
 working(true)
 $('settings').hidden=$('past').hidden=true
 message('Working…')
 try{
  const answer=await desk.ask({text,audio})
  if(id!==version)return
  log.unshift((text||'Voice question')+'\n'+answer)
  log.length=Math.min(20,log.length)
  message(answer)
  if(audio){
   const reply=new SpeechSynthesisUtterance(answer)
   reply.lang='en-US'
   speechSynthesis.speak(reply)
  }
 }catch{if(id===version)message('Request failed.')}
 finally{if(id===version)working(false)}
}
form.onsubmit=e=>{
 e.preventDefault()
 if(busy||rec)return desk.stop()
 const text=$('prompt').value.trim()
 if(text){$('prompt').value='';send(text)}
}
async function finish(){
 if(!rec)return
 const {ctx,chunks}=rec
 release()
 const id=++version
 working(true)
 try{
  const audio=await ctx.decodeAudioData(await new Blob(chunks).arrayBuffer())
  const samples=audio.getChannelData(0)
  const buf=new DataView(new ArrayBuffer(44+samples.length*2))
  for(const [offset,tag] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']]) [...tag].forEach((c,i)=>buf.setUint8(offset+i,c.charCodeAt(0)))
  for(const [i,n] of [[4,buf.byteLength-8],[16,16],[24,audio.sampleRate],[28,audio.sampleRate*2],[40,samples.length*2]])buf.setUint32(i,n,true)
  for(const [i,n] of [[20,1],[22,1],[32,2],[34,16]])buf.setUint16(i,n,true)
  samples.forEach((s,i)=>buf.setInt16(44+i*2,32767*Math.min(1,Math.max(-1,s)),true))
  const bytes=new Uint8Array(buf.buffer)
  let raw=''
  for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192))
  if(id===version)send('',btoa(raw))
 }catch{if(id===version){working(false);message('No audio captured. Try a longer recording.')}}
}
$('voice').onclick=async()=>{
 if(rec){if(rec.media.state==='recording')rec.media.stop();return}
 if(busy)return
 const id=++version
 working(true)
 speechSynthesis.cancel()
 let stream
 try{
  stream=await navigator.mediaDevices.getUserMedia({audio:true})
  if(id!==version){stream.getTracks().forEach(t=>t.stop());return}
  const media=new MediaRecorder(stream),chunks=[]
  rec={media,stream,chunks,ctx:new AudioContext({sampleRate:16000})}
  media.ondataavailable=e=>chunks.push(e.data)
  media.onstop=()=>{if(id===version)finish()}
  media.start()
  limit=setTimeout(()=>{if(media.state==='recording')media.stop()},20000)
  $('voice').classList.add('live')
  message('Listening · Tap the waveform again to send')
 }catch{stream?.getTracks().forEach(t=>t.stop());if(id===version){cancel();message('Microphone unavailable.')}}
}
resetIdle()


