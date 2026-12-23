const $=id=>document.getElementById(id)
const form=document.querySelector('form'), note=document.querySelector('output')
const log=[]
let source='',reviewTimer,lastTrigger=null,conversation=false,speaking=false
let idle,version=0,busy=false,rec,limit

function speakText(raw){
 return raw.split('\n\nSources\n')[0].replace(/[*`#]+/g,'').trim()
}
function renderLog(){
 const host=$('past-items')
 host.replaceChildren()
 if(!log.length){
  const empty=document.createElement('div')
  empty.className='log-empty'
  empty.textContent='No messages yet.'
  host.appendChild(empty)
  return
 }
 for(const item of log){
  const card=document.createElement('div')
  card.className='log-item'
  const q=document.createElement('div')
  q.className='log-q'
  q.textContent=item.q
  const a=document.createElement('div')
  a.className='log-a'
  a.textContent=item.a
  card.append(q,a)
  host.appendChild(card)
 }
}
function setExpanded(btnId,open){
 $(btnId).setAttribute('aria-expanded',String(open))
}
function syncPanelsAria(){
 setExpanded('screen',!$('picker').hidden)
 setExpanded('history',!$('past').hidden)
 setExpanded('gear',!$('settings').hidden)
}
function setActionRunning(running){
 $('action').classList.toggle('is-running',running)
 $('action').title=running?'Stop':'Send'
 $('action').setAttribute('aria-label',running?'Stop':'Send')
}
const resize=()=>desk.size(document.body.classList.contains('mini')?0:document.querySelector('main').offsetHeight+36)
new ResizeObserver(resize).observe(document.querySelector('main'))
function compact(value){
 document.body.classList.toggle('mini',value)
 $('orb').setAttribute('aria-expanded',String(!value))
 resize()
}
function resetIdle(){
 clearTimeout(idle)
 idle=setTimeout(()=>{
  if(!$('pin').checked&&!speaking&&!busy&&!rec&&!source&&$('picker').hidden&&$('settings').hidden&&$('past').hidden&&$('review').hidden&&!$('prompt').value&&!form.matches(':hover,:focus-within'))compact(true)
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
function panel(id,triggerId){
 if(speaking)cancel()
 const open=$(id).hidden
 $('picker').hidden=$('past').hidden=$('settings').hidden=true
 $(id).hidden=!open
 lastTrigger=open&&triggerId?$(triggerId):null
 syncPanelsAria()
 message('')
}
$('screen').onclick=async()=>{
 if(busy)return
 panel('picker','screen')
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
 syncPanelsAria()
}
$('sharing').onclick=()=>{source='';$('sharing').hidden=true;desk.stop()}
$('reject').onclick=()=>{desk.stop();if(lastTrigger)lastTrigger.focus()}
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
 $('accept').focus()
 reviewTimer=setTimeout(()=>desk.stop(),20000)
}
$('monitor').onclick=()=>desk.monitor()
$('pin').checked=localStorage.getItem('stay')==='true'
$('pin').onchange=()=>{localStorage.setItem('stay',String($('pin').checked));resetIdle()}
desk.on('shortcuts',keys=>{
 $('shortcuts').textContent=(keys?.show?'Ctrl+Space to show':'Show shortcut unavailable')+' · '+(keys?.stop?'Ctrl+Shift+Space to stop':'Stop shortcut unavailable. Use the square button.')
})
desk.on('key-status',status=>{
 const badge=$('key-status')
 if(!badge)return
 const src=status?.source||'none'
 badge.classList.toggle('is-set',src!=='none')
 badge.textContent=src==='session'?'Key: Session (in memory)':src==='env'?'Key: GEMINI_API_KEY':'Key: Not set'
})
$('orb').onclick=()=>{if(!busy&&!rec&&!source)compact(!document.body.classList.contains('mini'))}
$('gear').onclick=()=>panel('settings','gear')
$('history').onclick=()=>{renderLog();panel('past','history')}
$('clear-past').onclick=()=>{log.length=0;renderLog();$('history').focus()}
function saveKey(){
 const val=$('secret').value
 desk.key(val)
 message(val.trim()?'Session key set.':'Session key cleared.')
 $('secret').value=''
 $('settings').hidden=true
 syncPanelsAria()
}
$('save').onclick=saveKey
$('secret').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();saveKey()}}
$('quit').onclick=desk.quit
function working(v){
 busy=v
 for(const id of ['screen','history','gear'])$(id).disabled=v
 setActionRunning(v||speaking)
}
function release(closeCtx=true){
 clearTimeout(limit)
 if(rec){
  if(rec.sample)clearInterval(rec.sample)
  rec.media.onstop=null
  if(rec.media.state==='recording'){try{rec.media.stop()}catch{}}
  rec.stream.getTracks().forEach(t=>t.stop())
  if(closeCtx){try{rec.ctx.close()}catch{}}
  rec=null
 }
 $('voice').classList.remove('live')
 $('voice').setAttribute('aria-pressed','false')
}
function cancel(){
 version++
 conversation=speaking=false
 clearTimeout(reviewTimer)
 $('review').hidden=$('picker').hidden=true
 syncPanelsAria()
 release(true)
 working(false)
 speechSynthesis.cancel()
 message('')
}
desk.on('stop',cancel)
desk.on('expand',()=>{compact(false);$('prompt').focus()})
document.onkeydown=e=>{
 if(e.key!=='Escape')return
 const hadOpen=!$('settings').hidden||!$('past').hidden||!$('picker').hidden||!$('review').hidden
 desk.stop()
 $('settings').hidden=$('past').hidden=true
 syncPanelsAria()
 if(hadOpen&&lastTrigger){lastTrigger.focus();lastTrigger=null}
}
async function send(text,audio){
 const id=++version
 speaking=false
 speechSynthesis.cancel()
 working(true)
 $('settings').hidden=$('past').hidden=true
 syncPanelsAria()
 message('Working…')
 try{
  $('picker').hidden=true
  syncPanelsAria()
  const answer=await desk.ask({text,audio,source,search:!source&&$('web').checked})
  if(id!==version)return
  if(answer?.review){preview(answer);return}
  if(!answer){message('');return}
  log.unshift({q:text||'Voice question',a:answer})
  log.length=Math.min(20,log.length)
  message(answer)
  if(audio){
   const reply=new SpeechSynthesisUtterance(speakText(answer))
   reply.lang='en-US'
   speaking=true
   setActionRunning(true)
   reply.onend=reply.onerror=e=>{
    if(id!==version)return
    speaking=false
    working(false)
    if(e.type==='end'&&conversation&&!answer.startsWith('Gemini returned')&&!answer.includes('Settings')&&!answer.startsWith('Could not')&&!answer.startsWith('Screen request stopped'))$('voice').click()
   }
   speechSynthesis.speak(reply)
  }
 }catch{if(id===version)message('Request failed.')}
 finally{if(id===version&&$('review').hidden){working(false)}}
}
form.onsubmit=e=>{
 e.preventDefault()
 if(busy||rec||(speaking&&!$('prompt').value.trim()))return desk.stop()
 const text=$('prompt').value.trim()
 if(text){$('prompt').value='';send(text)}
}
function downmixMono(audio){
 const n=audio.length,channels=audio.numberOfChannels
 if(channels<=1)return audio.getChannelData(0)
 const out=new Float32Array(n)
 for(let c=0;c<channels;c++){
  const data=audio.getChannelData(c)
  for(let i=0;i<n;i++)out[i]+=data[i]
 }
 for(let i=0;i<n;i++)out[i]/=channels
 return out
}
async function finish(){
 if(!rec)return
 const {ctx,chunks,media}=rec
 release(false)
 const id=++version
 working(true)
 try{
  const mime=media.mimeType||chunks[0]?.type||'audio/webm'
  const arrayBuf=await new Blob(chunks,{type:mime}).arrayBuffer()
  const audio=await ctx.decodeAudioData(arrayBuf)
  const samples=downmixMono(audio)
  const buf=new DataView(new ArrayBuffer(44+samples.length*2))
  for(const [offset,tag] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])[...tag].forEach((c,i)=>buf.setUint8(offset+i,c.charCodeAt(0)))
  for(const [i,n] of [[4,buf.byteLength-8],[16,16],[24,audio.sampleRate],[28,audio.sampleRate*2],[40,samples.length*2]])buf.setUint32(i,n,true)
  for(const [i,n] of [[20,1],[22,1],[32,2],[34,16]])buf.setUint16(i,n,true)
  for(let i=0;i<samples.length;i++){
   const clamped=Math.min(1,Math.max(-1,samples[i]))
   buf.setInt16(44+i*2,clamped<0?clamped*32768:clamped*32767,true)
  }
  const bytes=new Uint8Array(buf.buffer)
  let raw=''
  for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192))
  if(id===version)send('',btoa(raw))
 }catch{if(id===version){working(false);message('No audio captured. Try a longer recording.')}}
 finally{try{ctx.close()}catch{}}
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
  media.ondataavailable=e=>{if(e.data?.size)chunks.push(e.data)}
  media.onstop=()=>{if(id===version)finish()}
  $('settings').hidden=$('past').hidden=$('picker').hidden=true
  syncPanelsAria()
  media.start()
  if($('automatic').checked||conversation){
   const analyser=rec.ctx.createAnalyser()
   rec.ctx.createMediaStreamSource(stream).connect(analyser)
   const samples=new Float32Array(analyser.fftSize)
   let voiced=0,last=0
   const started=performance.now()
   rec.sample=setInterval(()=>{
    if(!rec||media.state!=='recording'||version!==id)return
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
  $('voice').setAttribute('aria-pressed','true')
  message(rec.sample?'Listening · Pause to send · ■ stops':'Listening · Tap the waveform again to send')
 }catch(err){
  stream?.getTracks().forEach(t=>t.stop())
  if(id===version){
   cancel()
   const msg=err?.name==='NotAllowedError'?'Microphone permission denied.':err?.name==='NotFoundError'?'No microphone detected.':'Microphone unavailable.'
   message(msg)
  }
 }
}
renderLog()
resetIdle()
