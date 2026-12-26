const LIVE_MODEL='gemini-3.8-live'
const MAX_LIVE_AUDIO_CHUNK_BASE64=262144
const MAX_LIVE_VIDEO_CHUNK_BASE64=1500000
const MAX_TEXT=4000
const SETUP_TIMEOUT_MS=15000
const LIVE_ENDPOINT='wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'

function redactSecrets(text){
 return String(text??'')
  .replace(/([?&](?:key|access_token)=)[^&\s"'`]+/gi,'$1[REDACTED]')
  .replace(/(?<![A-Za-z0-9-])AIza[0-9A-Za-z_-]+/g,'[REDACTED]')
  .replace(/(?<![A-Za-z0-9-])AQ\.[0-9A-Za-z_-]{20,}/g,'[REDACTED]')
}

async function decodeMessageData(data){
 if(typeof data==='string')return data
 if(Buffer.isBuffer(data))return data.toString('utf8')
 if(data instanceof ArrayBuffer)return Buffer.from(data).toString('utf8')
 if(ArrayBuffer.isView(data))return Buffer.from(data.buffer,data.byteOffset,data.byteLength).toString('utf8')
 if(data&&typeof data.text==='function')return await data.text()
 return String(data??'')
}

function extractGroundingUrls(groundingMetadata){
 const chunks=groundingMetadata?.groundingChunks
 if(!Array.isArray(chunks)||!chunks.length)return []
 return [...new Set(
  chunks.map(c=>c?.web?.uri).filter(u=>typeof u==='string'&&/^https:\/\//i.test(u))
 )].slice(0,5)
}

function createLiveSession({
 key,
 model=LIVE_MODEL,
 systemInstruction='',
 tools=[],
 WebSocketImpl=globalThis.WebSocket,
 onEvent=()=>{}
}={}){
 const trimmedKey=typeof key==='string'?key.trim():''
 if(!trimmedKey)throw Error('Gemini API key is required.')
 if(typeof WebSocketImpl!=='function')throw Error('WebSocket implementation is unavailable.')

 const modelName=String(model||LIVE_MODEL).trim()||LIVE_MODEL
 const modelResource=modelName.startsWith('models/')?modelName:`models/${modelName}`
 const url=`${LIVE_ENDPOINT}?key=${encodeURIComponent(trimmedKey)}`

 let ws=null
 let ready=false
 let closedByClient=false
 let terminalEmitted=false
 let setupTimer=null
 let startPromise=null
 let resolveStart=null
 let rejectStart=null

 function clearSetupTimer(){
  if(setupTimer){
   clearTimeout(setupTimer)
   setupTimer=null
  }
 }

 function safeEmit(ev){
  try{onEvent(ev)}catch{}
 }

 function settleReject(message){
  clearSetupTimer()
  const err=Error(redactSecrets(message))
  if(rejectStart){
   const rej=rejectStart
   resolveStart=null
   rejectStart=null
   rej(err)
  }
 }

 function settleResolve(){
  clearSetupTimer()
  if(resolveStart){
   const res=resolveStart
   resolveStart=null
   rejectStart=null
   res()
  }
 }

 function isOpen(){
  return Boolean(ws&&ws.readyState===WebSocketImpl.OPEN)
 }

 function isReady(){
  return Boolean(ready&&isOpen())
 }

 function sendJson(payload){
  if(!isOpen())return false
  try{
   if(Number(ws.bufferedAmount)>4*1024*1024)return false
   ws.send(JSON.stringify(payload))
   return true
  }catch{ return false }
 }

 function close(){
  closedByClient=true
  ready=false
  clearSetupTimer()
  if(rejectStart)settleReject('Live session stopped.')
  if(ws){
   const socket=ws
   ws=null
   try{
    if(socket.readyState===WebSocketImpl.OPEN||socket.readyState===WebSocketImpl.CONNECTING){
     socket.close(1000,'Client closed')
    }
   }catch{}
  }
 }

 function handleServerMessage(msg){
  if(!msg||typeof msg!=='object')return

  if(msg.setupComplete!==undefined){
   if(!ready){
    ready=true
    settleResolve()
    safeEmit({type:'ready'})
   }
   return
  }

  const content=msg.serverContent
  if(content&&typeof content==='object'){
   if(Array.isArray(content.modelTurn?.parts)){
    for(const part of content.modelTurn.parts){
     if(!part||part.thought)continue
     const inline=part.inlineData
     if(inline?.data&&(!inline.mimeType||inline.mimeType.startsWith('audio/pcm'))){
      safeEmit({
       type:'audio',
       data:inline.data,
       mimeType:inline.mimeType||'audio/pcm;rate=24000'
      })
     }
    }
   }
   if(typeof content.inputTranscription?.text==='string'&&content.inputTranscription.text){
    safeEmit({type:'input-transcript',text:content.inputTranscription.text})
   }
   if(typeof content.outputTranscription?.text==='string'&&content.outputTranscription.text){
    safeEmit({type:'output-transcript',text:content.outputTranscription.text})
   }
   const urls=extractGroundingUrls(content.groundingMetadata)
   if(urls.length){
    safeEmit({type:'sources',urls})
   }
   if(content.interrupted===true){
    safeEmit({type:'interrupted'})
   }
   if(content.turnComplete===true){
    safeEmit({type:'turn-complete'})
   }
  }

  if(Array.isArray(msg.toolCall?.functionCalls)&&msg.toolCall.functionCalls.length){
   const calls=msg.toolCall.functionCalls.slice(0,128).filter(fc=>fc&&typeof fc==='object'&&typeof fc.name==='string'&&fc.name.length<=128)
   if(calls.length)safeEmit({type:'tool-call',functionCalls:calls})
  }
  if(Array.isArray(msg.toolCallCancellation?.ids)&&msg.toolCallCancellation.ids.length){
   safeEmit({type:'tool-cancelled',ids:msg.toolCallCancellation.ids.filter(id=>typeof id==='string').slice(0,128)})
  }

  if(msg.goAway!==undefined){
   safeEmit({type:'go-away',timeLeft:String(msg.goAway?.timeLeft||'')})
  }
 }

 function start(){
  if(startPromise)return startPromise
  startPromise=new Promise((resolve,reject)=>{
   resolveStart=resolve
   rejectStart=reject
   closedByClient=false
   terminalEmitted=false
   ready=false
   let msgChain=Promise.resolve()

   try{
    ws=new WebSocketImpl(url)
   }catch(err){
    settleReject(err?.message||'Failed to open Live WebSocket.')
    return
   }

   setupTimer=setTimeout(()=>{
    const msg='Live session setup timed out.'
    terminalEmitted=true
    settleReject(msg)
    close()
   },SETUP_TIMEOUT_MS)

   ws.addEventListener('open',()=>{
    if(closedByClient||!isOpen())return
    const setup={
     model:modelResource,
     generationConfig:{
      responseModalities:['AUDIO']
     },
     contextWindowCompression:{
      slidingWindow:{}
     },
     inputAudioTranscription:{},
     outputAudioTranscription:{}
    }
    if(typeof systemInstruction==='string'&&systemInstruction.trim()){
     setup.systemInstruction={parts:[{text:systemInstruction.trim()}]}
    }
    if(Array.isArray(tools)&&tools.length>0){
     setup.tools=tools
    }
    if(!sendJson({setup})){settleReject('Could not send Live setup.');close()}
   })

   ws.addEventListener('message',ev=>{
    if(closedByClient||terminalEmitted)return
    const data=ev?.data
    msgChain=msgChain.then(async()=>{
     if(closedByClient||terminalEmitted)return
     const raw=await decodeMessageData(data)
     if(closedByClient||terminalEmitted||!raw)return
     const parsed=JSON.parse(raw)
     handleServerMessage(parsed)
    }).catch(()=>{})
   })

   ws.addEventListener('error',ev=>{
    ready=false
    const rawMsg=ev?.error?.message||ev?.message||'Live WebSocket error.'
    const message=redactSecrets(rawMsg)
    if(rejectStart){
     terminalEmitted=true
     settleReject(message)
    }else if(!closedByClient&&!terminalEmitted){
     terminalEmitted=true
     safeEmit({type:'error',message})
    }
    if(ws){
     const socket=ws
     ws=null
     try{socket.close()}catch{}
    }
   })

   ws.addEventListener('close',ev=>{
    ready=false
    clearSetupTimer()
    ws=null
    const reason=redactSecrets(ev?.reason||'')
    const code=typeof ev?.code==='number'?ev.code:1006
    if(rejectStart){
     const message=reason||`Live connection closed (${code}).`
     terminalEmitted=true
     settleReject(message)
     return
    }
    if(!closedByClient&&!terminalEmitted){
     terminalEmitted=true
     if(code!==1000||reason){
      safeEmit({type:'error',message:reason||`Live connection closed (${code}).`})
     }else{
      safeEmit({type:'closed',message:'Live session ended.'})
     }
    }
   })
  })
  return startPromise
 }

 function sendAudio(base64){
  if(!isReady())return false
  if(typeof base64!=='string'||!base64.length||base64.length>MAX_LIVE_AUDIO_CHUNK_BASE64)return false
  return sendJson({
   realtimeInput:{
    audio:{
     data:base64,
     mimeType:'audio/pcm;rate=16000'
    }
   }
  })
 }

 function sendAudioEnd(){
  if(!isReady())return false
  return sendJson({
   realtimeInput:{
    audioStreamEnd:true
   }
  })
 }

 function sendVideo(base64,mimeType='image/jpeg'){
  if(!isReady())return false
  if(typeof base64!=='string'||!base64.length||base64.length>MAX_LIVE_VIDEO_CHUNK_BASE64)return false
  if(mimeType!=='image/jpeg'&&mimeType!=='image/png')return false
  return sendJson({
   realtimeInput:{
    video:{
     data:base64,
     mimeType
    }
   }
  })
 }

 function sendText(text){
  if(!isReady())return false
  if(typeof text!=='string')return false
  const trimmed=text.trim()
  if(!trimmed||text.length>MAX_TEXT)return false
  return sendJson({
   realtimeInput:{
    text:trimmed
   }
  })
 }

 function sendToolResponse(functionResponses){
  if(!isReady())return false
  if(!Array.isArray(functionResponses)||!functionResponses.length)return false
  return sendJson({
   toolResponse:{
    functionResponses
   }
  })
 }

 return {
  start,
  sendAudio,
  sendAudioEnd,
  sendVideo,
  sendText,
  sendToolResponse,
  close,
  isReady,
  isOpen
 }
}

module.exports={
 LIVE_MODEL,
 MAX_LIVE_AUDIO_CHUNK_BASE64,
 MAX_LIVE_VIDEO_CHUNK_BASE64,
 redactSecrets,
 createLiveSession
}
