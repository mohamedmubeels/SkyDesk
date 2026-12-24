const $=id=>document.getElementById(id)
const form=document.querySelector('form'), note=document.querySelector('output')
const log=[]
let source='',reviewTimer,lastTrigger=null,conversation=false,speaking=false
let idle,version=0,busy=false,rec,limit
let liveActive=false,liveState=null,userTranscript='',modelTranscript='',liveSources=[],liveWarning=''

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
const resize=()=>desk.size(document.body.classList.contains('mini')?0:document.querySelector('main').offsetHeight+30)
new ResizeObserver(resize).observe(document.querySelector('main'))
function compact(value){
 document.body.classList.toggle('mini',value)
 $('orb').setAttribute('aria-expanded',String(!value))
 resize()
}
function toggleCompact(){
 if(!liveActive&&!busy&&!rec&&!source)compact(!document.body.classList.contains('mini'))
}
let drag=null,suppressOrbClick=false
function canStartDrag(target){
 if(target.closest('#orb'))return true
 return !target.closest('button,input,select,a,section,output,#sharing')
}
form.addEventListener('pointerdown',e=>{
 if(e.button!==0||!canStartDrag(e.target))return
 drag={pointerId:e.pointerId,startX:e.screenX,startY:e.screenY,moved:false,captured:false,fromOrb:Boolean(e.target.closest('#orb'))}
})
form.addEventListener('pointermove',e=>{
 if(!drag||e.pointerId!==drag.pointerId)return
 const dx=e.screenX-drag.startX
 const dy=e.screenY-drag.startY
 if(!drag.moved){
  if(Math.hypot(dx,dy)<5)return
  drag.moved=true
  form.classList.add('is-dragging')
  try{form.setPointerCapture(e.pointerId);drag.captured=true}catch{}
  desk.dragStart?.()
 }
 desk.dragMove?.(dx,dy)
})
function endDrag(e){
 if(!drag||(e&&e.pointerId!==undefined&&e.pointerId!==drag.pointerId))return
 const wasMoved=drag.moved
 const wasCaptured=drag.captured
 const fromOrb=drag.fromOrb
 if(wasCaptured&&e?.pointerId!==undefined){
  try{form.releasePointerCapture(e.pointerId)}catch{}
 }
 drag=null
 form.classList.remove('is-dragging')
 if(wasMoved){
  desk.dragEnd?.()
  if(fromOrb){
   suppressOrbClick=true
   setTimeout(()=>{suppressOrbClick=false},80)
  }
 }
}
form.addEventListener('pointerup',endDrag)
form.addEventListener('pointercancel',endDrag)
window.addEventListener('blur',()=>endDrag())
form.addEventListener('dblclick',e=>{
 if(e.target.closest('input,select,button,section,output,#sharing'))return
 e.preventDefault()
 toggleCompact()
})
function resetIdle(){
 clearTimeout(idle)
 idle=setTimeout(()=>{
  if(!liveActive&&!$('pin').checked&&!speaking&&!busy&&!rec&&!source&&$('picker').hidden&&$('settings').hidden&&$('past').hidden&&$('review').hidden&&!$('prompt').value&&!form.matches(':hover,:focus-within'))compact(true)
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
 if(liveActive)renderLiveOutput()
 else message('')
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
$('reject').onclick=()=>{
 clearTimeout(reviewTimer)
 $('review').hidden=true
 if(liveActive){
  desk.clearReview?.()
  message('Action cancelled.')
  return
 }
 desk.stop()
 if(lastTrigger)lastTrigger.focus()
}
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
 finally{if(id===version)working(liveActive)}
}
function preview(plan){
 clearTimeout(reviewTimer)
 message('')
 $('proposal').textContent=plan.action.toUpperCase()+' · '+plan.window
 $('detail').textContent=plan.reply+(plan.text?'\nInsert: '+plan.text:'')
 $('review').hidden=false
 if(!plan.shellTarget)$('accept').focus()
 reviewTimer=setTimeout(()=>{
  $('review').hidden=true
  if(liveActive){
   desk.clearReview?.()
   message('Preview expired.')
  }else{
   desk.stop()
  }
 },20000)
}
$('monitor').onclick=()=>desk.monitor()
$('pin').checked=localStorage.getItem('stay')==='true'
$('pin').onchange=()=>{localStorage.setItem('stay',String($('pin').checked));resetIdle()}
$('duplex').checked=localStorage.getItem('duplex')!=='false'
$('duplex').onchange=()=>{localStorage.setItem('duplex',String($('duplex').checked))}
if($('autoScreen')){
 $('autoScreen').checked=localStorage.getItem('autoScreen')==='true'
 $('autoScreen').onchange=()=>{localStorage.setItem('autoScreen',String($('autoScreen').checked))}
}
if($('autoAct')){
 $('autoAct').checked=localStorage.getItem('autoAct')==='true'
 $('autoAct').onchange=()=>{
  const enabled=Boolean($('autoAct').checked)
  localStorage.setItem('autoAct',String(enabled))
  desk.setAutoAct?.(enabled)
 }
}
for(const id of ['prompt','secret','gear']){
 $(id)?.addEventListener('pointerdown',()=>{
  if(!$('review').hidden)desk.focusBar?.()
 })
}
for(const id of ['prompt','secret']){
 $(id)?.addEventListener('focus',()=>{
  if(!$('review').hidden)desk.focusBar?.()
 })
}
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
$('orb').onclick=()=>{
 if(suppressOrbClick){suppressOrbClick=false;return}
 toggleCompact()
}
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
 $('screen').disabled=v
 $('history').disabled=v
 $('gear').disabled=v&&!liveActive
 for(const id of ['secret','save','autoScreen','duplex']){
  if($(id))$(id).disabled=liveActive
 }
 setActionRunning(v||speaking||liveActive)
}
function bytesToBase64(bytes){
 let raw=''
 for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192))
 return btoa(raw)
}
function floatToPcm16(float32,inputRate){
 const targetRate=16000
 if(inputRate===targetRate){
  const out=new Int16Array(float32.length)
  for(let i=0;i<float32.length;i++){
   const c=Math.max(-1,Math.min(1,float32[i]))
   out[i]=c<0?c*32768:c*32767
  }
  return out
 }
 const ratio=inputRate/targetRate
 const outLen=Math.max(1,Math.floor(float32.length/ratio))
 const out=new Int16Array(outLen)
 for(let i=0;i<outLen;i++){
  const pos=i*ratio
  const idx=Math.floor(pos)
  const frac=pos-idx
  const s=idx+1<float32.length?float32[idx]+(float32[idx+1]-float32[idx])*frac:float32[idx]
  const c=Math.max(-1,Math.min(1,s))
  out[i]=c<0?c*32768:c*32767
 }
 return out
}
function clearPlaybackQueue(){
 if(!liveState)return
 for(const s of liveState.activeSources){
  try{s.stop()}catch{}
 }
 liveState.activeSources.clear()
 liveState.nextPlayTime=0
}
function renderLiveOutput(){
 const parts=[]
 if(liveWarning)parts.push(liveWarning)
 if(userTranscript)parts.push('You: '+userTranscript)
 if(modelTranscript)parts.push(modelTranscript)
 if(liveSources.length)parts.push('Sources\n'+liveSources.join('\n'))
 const text=parts.join('\n\n')
 note.textContent=text||(source?'Live voice + screen · Speak naturally · ■ stops':'Live voice · Speak naturally · ■ stops')
 note.hidden=false
 note.scrollTop=note.scrollHeight
 if(liveWarning)note.setAttribute('data-state','warning')
 else note.removeAttribute('data-state')
}
function commitLiveTurn(){
 const q=userTranscript.trim()
 const aParts=[]
 if(modelTranscript.trim())aParts.push(modelTranscript.trim())
 if(liveSources.length)aParts.push('Sources\n'+liveSources.join('\n'))
 const a=aParts.join('\n\n')
 if(q||a){
  log.unshift({q:q||'Live voice',a:a||'Spoken response'})
  log.length=Math.min(20,log.length)
 }
 userTranscript=''
 modelTranscript=''
 liveSources=[]
}
function teardownLive(notifyMain=false){
 const wasActive=liveActive||Boolean(liveState)
 liveActive=false
 clearTimeout(reviewTimer)
 reviewTimer=0
 $('review').hidden=true
 for(const id of ['secret','save','autoScreen','duplex']){
  if($(id))$(id).disabled=false
 }
 clearPlaybackQueue()
 if(liveState){
  if(liveState.workletNode){
   liveState.workletNode.port.onmessage=null
   try{liveState.workletNode.disconnect()}catch{}
  }
  if(liveState.processorNode){
   liveState.processorNode.onaudioprocess=null
   try{liveState.processorNode.disconnect()}catch{}
  }
  if(liveState.silentGain){
   try{liveState.silentGain.disconnect()}catch{}
  }
  if(liveState.stream){
   liveState.stream.getTracks().forEach(t=>t.stop())
  }
  if(liveState.captureCtx){
   try{liveState.captureCtx.close()}catch{}
  }
  if(liveState.playCtx){
   try{liveState.playCtx.close()}catch{}
  }
  liveState=null
 }
 userTranscript=''
 modelTranscript=''
 liveSources=[]
 liveWarning=''
 note.removeAttribute('data-state')
 $('voice').classList.remove('live')
 $('voice').setAttribute('aria-pressed','false')
 if(notifyMain&&wasActive)desk.liveStop?.()
}
function playLivePcm24k(base64){
 if(!liveState?.playCtx||!base64)return
 const bin=atob(base64)
 const usable=bin.length-(bin.length%2)
 if(!usable)return
 const bytes=new Uint8Array(usable)
 for(let i=0;i<usable;i++)bytes[i]=bin.charCodeAt(i)
 const pcm=new Int16Array(bytes.buffer)
 const floats=new Float32Array(pcm.length)
 for(let i=0;i<pcm.length;i++)floats[i]=pcm[i]/32768
 const buf=liveState.playCtx.createBuffer(1,floats.length,24000)
 buf.getChannelData(0).set(floats)
 const src=liveState.playCtx.createBufferSource()
 src.buffer=buf
 src.connect(liveState.playCtx.destination)
 const startAt=Math.max(liveState.playCtx.currentTime,liveState.nextPlayTime)
 liveState.nextPlayTime=startAt+buf.duration
 liveState.activeSources.add(src)
 src.onended=()=>liveState?.activeSources.delete(src)
 src.start(startAt)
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
 teardownLive(true)
 release(true)
 working(false)
 speechSynthesis.cancel()
 message('')
}
desk.on('stop',cancel)
desk.on('expand',()=>{compact(false);$('prompt').focus()})
desk.on('live-event',ev=>{
 if(!liveActive||!ev)return
 if(ev.type==='audio'){playLivePcm24k(ev.data);return}
 if(ev.type==='interrupted'){clearPlaybackQueue();return}
 if(ev.type==='input-transcript'){if(ev.text){userTranscript+=ev.text;renderLiveOutput()}return}
 if(ev.type==='output-transcript'){if(ev.text){modelTranscript+=ev.text;renderLiveOutput()}return}
 if(ev.type==='status'){if(ev.text){modelTranscript=modelTranscript?modelTranscript+'\n\n'+ev.text:ev.text;renderLiveOutput()}return}
 if(ev.type==='review'){preview(ev);return}
 if(ev.type==='sources'){
  if(Array.isArray(ev.urls)&&ev.urls.length){
   liveSources=[...new Set([...liveSources,...ev.urls])].slice(0,5)
   renderLiveOutput()
  }
  return
 }
 if(ev.type==='turn-complete'){commitLiveTurn();return}
 if(ev.type==='go-away'){
  liveWarning='Live session ending soon'+(ev.timeLeft?' ('+ev.timeLeft+')':'')+' — tap mic to reconnect.'
  renderLiveOutput()
  return
 }
 if(ev.type==='error'||ev.type==='closed'){
  commitLiveTurn()
  const msg=ev.message||(ev.type==='error'?'Live voice connection failed.':'Live voice ended.')
  teardownLive(false)
  working(false)
  message(msg)
 }
})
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
  const answer=await desk.ask({text,audio,source,search:!source&&$('web').checked,autoAct:Boolean($('autoAct')?.checked)})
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
 const text=$('prompt').value.trim()
 if(liveActive){
  if(text){
   $('prompt').value=''
   userTranscript=userTranscript?userTranscript+' '+text:text
   renderLiveOutput()
   desk.liveText?.(text)
  }else{
   desk.stop()
  }
  return
 }
 if(busy||rec||(speaking&&!text))return desk.stop()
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
  if(id===version)send('',bytesToBase64(bytes))
 }catch{if(id===version){working(false);message('No audio captured. Try a longer recording.')}}
 finally{try{ctx.close()}catch{}}
}
$('voice').onclick=async()=>{
 if(liveActive){cancel();return}
 if(rec){if(rec.media.state==='recording')rec.media.stop();return}
 if(busy)return
 const useDuplex=Boolean($('duplex')?.checked)&&typeof desk.liveStart==='function'
 if(useDuplex){
  const id=++version
  speaking=false
  speechSynthesis.cancel()
  working(true)
  $('settings').hidden=$('past').hidden=$('picker').hidden=true
  syncPanelsAria()
  message(source?'Connecting live voice + screen…':'Connecting live voice…')
  let stream,captureCtx,playCtx
  try{
   playCtx=new AudioContext({sampleRate:24000})
   await playCtx.resume().catch(()=>{})
   stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true}})
   if(id!==version){stream.getTracks().forEach(t=>t.stop());try{playCtx.close()}catch{};return}
   let autoAttached=false
   if(!source&&$('autoScreen')?.checked&&typeof desk.windows==='function'){
    try{
     const list=await desk.windows()
     if(id!==version){stream.getTracks().forEach(t=>t.stop());try{playCtx.close()}catch{};return}
     const primary=(list||[]).find(item=>item.type==='screen')
     if(primary){
      source=primary.id
      autoAttached=true
      $('sharing').textContent='Sharing · '+primary.name+'  ×'
      $('sharing').hidden=false
     }
    }catch{}
   }
   const res=await desk.liveStart({search:$('web').checked,source,autoAct:Boolean($('autoAct')?.checked)})
   if(id!==version){stream.getTracks().forEach(t=>t.stop());try{playCtx.close()}catch{};if(res?.ok)desk.liveStop?.();return}
   if(!res?.ok){
    if(autoAttached){source='';$('sharing').hidden=true}
    stream.getTracks().forEach(t=>t.stop())
    try{playCtx.close()}catch{}
    working(false)
    message(res?.error||'Could not start live voice.')
    return
   }
   captureCtx=new AudioContext({sampleRate:16000})
   await captureCtx.resume().catch(()=>{})
   if(id!==version){stream.getTracks().forEach(t=>t.stop());try{captureCtx.close()}catch{};try{playCtx.close()}catch{};desk.liveStop?.();return}
   const srcNode=captureCtx.createMediaStreamSource(stream)
   const silentGain=captureCtx.createGain()
   silentGain.gain.value=0
   silentGain.connect(captureCtx.destination)
   liveState={captureCtx,stream,workletNode:null,processorNode:null,silentGain,playCtx,nextPlayTime:0,activeSources:new Set()}
   liveActive=true
   working(true)
   userTranscript=''
   modelTranscript=''
   liveSources=[]
   liveWarning=''
   const canWorklet=Boolean(captureCtx.audioWorklet)&&(window.location.protocol!=='file:'||navigator.userAgent.includes('Electron'))
   if(canWorklet){
    await captureCtx.audioWorklet.addModule('audio-worklet.js')
    if(id!==version||!liveActive){teardownLive(true);working(false);return}
    const workletNode=new AudioWorkletNode(captureCtx,'pcm-capture-processor')
    workletNode.port.onmessage=e=>{
     if(!liveActive||!(e.data instanceof ArrayBuffer))return
     desk.liveAudio?.(bytesToBase64(new Uint8Array(e.data)))
    }
    srcNode.connect(workletNode)
    workletNode.connect(silentGain)
    liveState.workletNode=workletNode
   }else{
    const processorNode=captureCtx.createScriptProcessor(4096,1,1)
    processorNode.onaudioprocess=e=>{
     if(!liveActive)return
     const pcm=floatToPcm16(e.inputBuffer.getChannelData(0),captureCtx.sampleRate)
     desk.liveAudio?.(bytesToBase64(new Uint8Array(pcm.buffer)))
    }
    srcNode.connect(processorNode)
    processorNode.connect(silentGain)
    liveState.processorNode=processorNode
   }
   $('voice').classList.add('live')
   $('voice').setAttribute('aria-pressed','true')
   renderLiveOutput()
  }catch(err){
   stream?.getTracks().forEach(t=>t.stop())
   try{captureCtx?.close()}catch{}
   try{playCtx?.close()}catch{}
   if(id===version){
    teardownLive(true)
    working(false)
    const msg=err?.name==='NotAllowedError'?'Microphone permission denied.':err?.name==='NotFoundError'?'No microphone detected.':'Could not start live voice.'
    message(msg)
   }
  }
  return
 }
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
  media.start(100)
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
