const $=id=>document.getElementById(id)
const form=document.querySelector('form'), note=document.querySelector('output')
const log=[]
let source='',reviewTimer
$('screen').onclick=async()=>{
 if(busy)return
 panel('picker')
 if($('picker').hidden)return
 $('windows').replaceChildren()
 $('share').disabled=true
 try{
  const list=await desk.windows()
  for(const item of list)$('windows').add(new Option(item.name,item.id))
  $('share').disabled=!list.length
  if(!list.length)message('No window available.')
 }catch{message('Could not list windows.')}
}
$('share').onclick=()=>{
 source=$('windows').value
 if(!source)return
 $('sharing').textContent='Sharing · '+$('windows').selectedOptions[0].text+'  ×'
 $('sharing').hidden=false
 $('picker').hidden=true
}
$('sharing').onclick=()=>{source='';$('sharing').hidden=true;desk.stop()}
$('reject').onclick=()=>desk.stop()
$('accept').onclick=async()=>{
 clearTimeout(reviewTimer)
 $('review').hidden=true
 const id=++version
 working(true)
 message('Checking target…')
 try{
  const result=await desk.approve()
  if(id===version)message(result)
 }catch{if(id===version)message('Action stopped.')}
 finally{if(id===version)working(false)}
}
function preview(plan){
 message('')
 $('proposal').textContent=plan.action.toUpperCase()+' · '+plan.window
 $('detail').textContent=plan.reply+(plan.text?'\nInsert: '+plan.text:'')
 $('review').hidden=false
 reviewTimer=setTimeout(()=>desk.stop(),20000)
}
let conversation=false,speaking=false
$('monitor').onclick=()=>desk.monitor()
$('pin').checked=localStorage.getItem('stay')==='true'
$('pin').onchange=()=>{localStorage.setItem('stay',String($('pin').checked));resetIdle()}
desk.on('shortcuts',keys=>{
 $('shortcuts').textContent=(keys.show?'Ctrl+Space to show':'Show shortcut unavailable')+' · '+(keys.stop?'Ctrl+Shift+Space to stop':'Stop shortcut unavailable. Use the square button.')
})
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
  if(!$("pin").checked && !speaking && !busy && !rec && !source && $('picker').hidden && $('settings').hidden && $('past').hidden && !$('prompt').value && !form.matches(':hover,:focus-within')) compact(true)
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
 if(speaking)cancel()
 const open=$(id).hidden
 $('picker').hidden=$('past').hidden=$('settings').hidden=true
 $(id).hidden=!open
 message('')
}
$('orb').onclick=()=>{if(!busy&&!rec&&!source) compact(!document.body.classList.contains('mini'))}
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
 for(const id of ['screen','history','gear'])$(id).disabled=v
 $('action').textContent=v?'■':'↑'
 $('action').title=v?'Stop':'Send'
}
function release(){
 clearTimeout(limit)
 if(rec)clearInterval(rec.sample)
 if(rec){
  rec.stream.getTracks().forEach(t=>t.stop())
  rec.ctx.close()
  rec=null
 }
 $('voice').classList.remove('live')
}
function cancel(){
 version++
 conversation=speaking=false
 clearTimeout(reviewTimer)
 $('review').hidden=$('picker').hidden=true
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
 speaking=false
 speechSynthesis.cancel()
 working(true)
 $('settings').hidden=$('past').hidden=true
 message('Working…')
 try{
  $('picker').hidden=true
  const answer=await desk.ask({text,audio,source,search:!source&&$('web').checked})
  if(id!==version)return
  if(answer?.review){preview(answer);return}
  log.unshift((text||'Voice question')+'\n'+answer)
  log.length=Math.min(20,log.length)
  message(answer)
  if(audio){
   const reply=new SpeechSynthesisUtterance(answer.split('\n\nSources\n')[0])
   reply.lang='en-US'
   speaking=true
   $('action').textContent='■'
   $('action').title='Stop'
   reply.onend=reply.onerror=e=>{
    if(id!==version)return
    speaking=false
    working(false)
    if(e.type==='end'&&conversation && !answer.startsWith('Gemini returned') && !answer.includes('Settings') && !answer.startsWith('Could not') && !answer.startsWith('Screen request stopped')) $('voice').click()
   }
   speechSynthesis.speak(reply)
  }
 }catch{if(id===version)message('Request failed.')}
 finally{if(id===version && $("review").hidden){working(false);if(speaking){$("action").textContent="■";$("action").title="Stop"}}}
}
form.onsubmit=e=>{
 e.preventDefault()
 if(busy||rec||(speaking&&!$('prompt').value.trim()))return desk.stop()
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
 conversation=$('conversation').checked
 speaking=false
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
  $('settings').hidden=$('past').hidden=$('picker').hidden=true
  media.start()
  if($('automatic').checked||conversation){
   const analyser=rec.ctx.createAnalyser()
   rec.ctx.createMediaStreamSource(stream).connect(analyser)
   const samples=new Float32Array(analyser.fftSize)
   let voiced=0,last=0
   const started=performance.now()
   rec.sample=setInterval(()=>{
    if(media.state!=='recording'||version!==id)return
    analyser.getFloatTimeDomainData(samples)
    const rms=Math.sqrt(samples.reduce((n,v)=>n+v*v,0)/samples.length)
    const now=performance.now()
    if(rms>.018){voiced++;last=now}
    if(voiced>=4&&now-last>900)media.stop()
    else if(voiced<4&&now-started>8500){cancel();message('No speech detected. Recording stopped.')}
   },60)
  }
  limit=setTimeout(()=>{if(media.state==='recording')media.stop()},20000)
  $('voice').classList.add('live')
  message(rec.sample?'Listening · Pause to send · ■ stops':'Listening · Tap the waveform again to send')
 }catch{stream?.getTracks().forEach(t=>t.stop());if(id===version){cancel();message('Microphone unavailable.')}}
}
resetIdle()


