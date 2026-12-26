const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const http=require('node:http')
const path=require('node:path')
const {
 LIVE_MODEL,
 MAX_LIVE_AUDIO_CHUNK_BASE64,
 MAX_LIVE_VIDEO_CHUNK_BASE64,
 redactSecrets,
 createLiveSession
}=require('./live.cjs')

function makeMockWebSocket(){
 const sockets=[]
 class MockWebSocket{
  static CONNECTING=0
  static OPEN=1
  static CLOSING=2
  static CLOSED=3
  constructor(url){
   this.url=url
   this.readyState=MockWebSocket.CONNECTING
   this.sent=[]
   this.closedWith=null
   this.listeners=new Map()
   sockets.push(this)
  }
  addEventListener(type,fn){
   if(!this.listeners.has(type))this.listeners.set(type,[])
   this.listeners.get(type).push(fn)
  }
  emit(type,ev){
   for(const fn of this.listeners.get(type)||[])fn(ev)
  }
  send(data){
   this.sent.push(JSON.parse(data))
  }
  close(code=1000,reason=''){
   this.closedWith={code,reason}
   this.readyState=MockWebSocket.CLOSED
  }
  open(){
   this.readyState=MockWebSocket.OPEN
   this.emit('open',{})
  }
  serverMessage(obj){
   const payload=typeof obj==='string'?obj:JSON.stringify(obj)
   this.emit('message',{data:payload})
  }
 }
 return {MockWebSocket,sockets}
}

async function flushMicrotasks(){
 await new Promise(r=>setImmediate(r))
}

test('live tool cancellation is surfaced, malformed calls are excluded, and backpressure rejects unsent frames',async()=>{
 const {MockWebSocket,sockets}=makeMockWebSocket()
 const events=[]
 const live=createLiveSession({key:'test-key',WebSocketImpl:MockWebSocket,onEvent:ev=>events.push(ev)})
 const ready=live.start();sockets[0].open();sockets[0].serverMessage({setupComplete:{}});await ready
 sockets[0].serverMessage({toolCall:{functionCalls:[null,{name:'press_key',id:'one',args:{key:'Enter'}}]}})
 sockets[0].serverMessage({toolCallCancellation:{ids:['one']}})
 await flushMicrotasks()
 assert.equal(events.find(e=>e.type==='tool-call').functionCalls.length,1)
 assert.deepEqual(events.find(e=>e.type==='tool-cancelled').ids,['one'])
 sockets[0].bufferedAmount=5*1024*1024
 assert.equal(live.sendVideo('AAAA'),false)
 live.close()
})

test('redactSecrets strips key, access_token, and AIza tokens (including underscore-prefixed)',()=>{
 const raw='wss://example.test/ws?foo=1&key=AIzaSyFakeSecret123&access_token=ya29.secret-tok failed with AIzaSyAnotherKey_99 and prefix_AIzaSyTest123'
 const clean=redactSecrets(raw)
 assert(!clean.includes('AIzaSyFakeSecret123'))
 assert(!clean.includes('ya29.secret-tok'))
 assert(!clean.includes('AIzaSyAnotherKey_99'))
 assert(!clean.includes('AIzaSyTest123'))
 assert.match(clean,/key=\[REDACTED\]/)
 assert.match(clean,/access_token=\[REDACTED\]/)
 assert.match(clean,/failed with \[REDACTED\]/)
 assert.match(clean,/prefix_\[REDACTED\]/)
})

test('redactSecrets also strips AQ-format Gemini credentials',()=>{
 const fake='AQ.'+'exampleOnly_'.repeat(4)
 assert.equal(redactSecrets('Failed: '+fake),'Failed: [REDACTED]')
})

test('createLiveSession validates key and WebSocketImpl',()=>{
 const {MockWebSocket}=makeMockWebSocket()
 assert.throws(()=>createLiveSession({key:'   ',WebSocketImpl:MockWebSocket}),/key is required/i)
 assert.throws(()=>createLiveSession({key:'fake-key',WebSocketImpl:null}),/WebSocket implementation/i)
})

test('setup payload structure, conditional tools, and unsupported fields omitted',async()=>{
 const {MockWebSocket,sockets}=makeMockWebSocket()
 const tools=[
  {googleSearch:{}},
  {functionDeclarations:[{name:'run_desktop_command',description:'Run command',parameters:{type:'OBJECT',properties:{command:{type:'STRING'}},required:['command']}}]}
 ]
 const events=[]
 const session=createLiveSession({
  key:'fake+key/1',
  systemInstruction:'  Be concise.  ',
  tools,
  WebSocketImpl:MockWebSocket,
  onEvent:ev=>events.push(ev)
 })

 const startPromise=session.start()
 assert.equal(sockets.length,1)
 const ws=sockets[0]
 assert.equal(
  ws.url,
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=fake%2Bkey%2F1'
 )

 ws.open()
 assert.equal(ws.sent.length,1)
 const {setup}=ws.sent[0]
 assert.equal(LIVE_MODEL,'gemini-3.8-live')
 assert.equal(setup.model,'models/gemini-3.8-live')
 assert.deepEqual(setup.generationConfig,{responseModalities:['AUDIO']})
 assert.deepEqual(setup.contextWindowCompression,{slidingWindow:{}})
 assert.deepEqual(setup.inputAudioTranscription,{})
 assert.deepEqual(setup.outputAudioTranscription,{})
 assert.deepEqual(setup.systemInstruction,{parts:[{text:'Be concise.'}]})
 assert.deepEqual(setup.tools,tools)
 assert.equal('thinkingConfig' in setup,false)
 assert.equal('thinkingConfig' in setup.generationConfig,false)
 assert.equal('thinkingLevel' in setup,false)
 assert.equal('proactiveAudio' in setup,false)
 assert.equal('enableAffectiveDialog' in setup,false)

 ws.serverMessage({setupComplete:{}})
 await startPromise
 assert.deepEqual(events,[{type:'ready'}])
 session.close()

 // When tools & systemInstruction are empty, omit them cleanly and avoid double models/ prefix
 const {MockWebSocket:MockWS2,sockets:sockets2}=makeMockWebSocket()
 const s2=createLiveSession({
  key:'fake-key-2',
  model:'models/gemini-3.8-live',
  systemInstruction:'   ',
  tools:[],
  WebSocketImpl:MockWS2
 })
 const p2=s2.start()
 sockets2[0].open()
 const setup2=sockets2[0].sent[0].setup
 assert.equal(setup2.model,'models/gemini-3.8-live')
 assert.equal('tools' in setup2,false)
 assert.equal('systemInstruction' in setup2,false)
 sockets2[0].serverMessage({setupComplete:{}})
 await p2
 s2.close()
})

test('setupComplete gating blocks outbound frames before ready and enables after ready',async()=>{
 const {MockWebSocket,sockets}=makeMockWebSocket()
 const session=createLiveSession({key:'fake-key',WebSocketImpl:MockWebSocket})

 assert.equal(session.isOpen(),false)
 assert.equal(session.isReady(),false)
 assert.equal(session.sendAudio('AAAA'),false)
 assert.equal(session.sendAudioEnd(),false)
 assert.equal(session.sendText('hello'),false)
 assert.equal(session.sendToolResponse([{id:'1',name:'run_desktop_command',response:{result:'ok'}}]),false)

 const p=session.start()
 const ws=sockets[0]
 ws.open()

 assert.equal(session.isOpen(),true)
 assert.equal(session.isReady(),false)
 assert.equal(ws.sent.length,1)
 assert.equal(session.sendAudio('AAAA'),false)
 assert.equal(session.sendAudioEnd(),false)
 assert.equal(session.sendText('hello'),false)
 assert.equal(session.sendToolResponse([{id:'1',name:'run_desktop_command',response:{result:'ok'}}]),false)
 assert.equal(ws.sent.length,1)

 ws.serverMessage({setupComplete:{}})
 await p
 assert.equal(session.isReady(),true)

 // Valid outbound frames
 assert.equal(session.sendAudio('AQID'),true)
 assert.equal(session.sendAudioEnd(),true)
 assert.equal(session.sendText('  test prompt  '),true)
 assert.equal(session.sendToolResponse([{id:'call-1',name:'run_desktop_command',response:{result:'Started Paint.'}}]),true)

 assert.deepEqual(ws.sent.slice(1),[
  {realtimeInput:{audio:{data:'AQID',mimeType:'audio/pcm;rate=16000'}}},
  {realtimeInput:{audioStreamEnd:true}},
  {realtimeInput:{text:'test prompt'}},
  {toolResponse:{functionResponses:[{id:'call-1',name:'run_desktop_command',response:{result:'Started Paint.'}}]}}
 ])

 // Size caps & invalid inputs
 assert.equal(session.sendAudio(''),false)
 assert.equal(session.sendAudio(null),false)
 assert.equal(session.sendAudio('A'.repeat(MAX_LIVE_AUDIO_CHUNK_BASE64)),true)
 assert.equal(session.sendAudio('A'.repeat(MAX_LIVE_AUDIO_CHUNK_BASE64+1)),false)
 assert.equal(session.sendText('   '),false)
 assert.equal(session.sendText('a'.repeat(4001)),false)
 assert.equal(session.sendToolResponse([]),false)
 assert.equal(session.sendToolResponse(null),false)

 session.close()
 session.close()
 assert.equal(session.isReady(),false)
})

test('setup timeout rejects cleanly and closes socket',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 try{
  const {MockWebSocket,sockets}=makeMockWebSocket()
  const session=createLiveSession({key:'fake-key',WebSocketImpl:MockWebSocket})
  const p=session.start()
  sockets[0].open()
  t.mock.timers.tick(15000)
  await assert.rejects(p,/timed out/i)
  assert.equal(sockets[0].readyState,MockWebSocket.CLOSED)
 }finally{
  t.mock.timers.reset()
 }
})

test('inbound serverContent, toolCall, goAway, and Buffer/ArrayBuffer decoding',async()=>{
 const {MockWebSocket,sockets}=makeMockWebSocket()
 const events=[]
 const session=createLiveSession({
  key:'fake-key',
  WebSocketImpl:MockWebSocket,
  onEvent:ev=>events.push(ev)
 })

 const p=session.start()
 const ws=sockets[0]
 ws.open()
 ws.serverMessage({setupComplete:{}})
 await p

 // Multi-part modelTurn: filters thought and non-audio parts, keeps audio/pcm and missing mimeType
 ws.serverMessage({
  serverContent:{
   modelTurn:{
    parts:[
     {thought:true,inlineData:{data:'ignored',mimeType:'audio/pcm;rate=24000'}},
     {text:'ignored text part'},
     {inlineData:{data:'ignored-img',mimeType:'image/png'}},
     {inlineData:{data:'PCM1',mimeType:'audio/pcm;rate=24000'}},
     {inlineData:{data:'PCM2'}}
    ]
   },
   inputTranscription:{text:'Open Paint'},
   outputTranscription:{text:'Opening Paint now.'},
   groundingMetadata:{
    groundingChunks:[
     {web:{uri:'http://insecure.example'}},
     {web:{uri:'file:///etc/passwd'}},
     {web:{uri:'https://one.example/a'}},
     {web:{uri:'https://one.example/a'}},
     {web:{uri:'https://two.example/b'}},
     {web:{uri:'https://three.example/c'}},
     {web:{uri:'https://four.example/d'}},
     {web:{uri:'https://five.example/e'}},
     {web:{uri:'https://six.example/f'}}
    ]
   },
   interrupted:true,
   turnComplete:true
  }
 })

 // Buffer-encoded toolCall + goAway
 ws.emit('message',{
  data:Buffer.from(JSON.stringify({
   toolCall:{functionCalls:[{id:'c1',name:'run_desktop_command',args:{command:'open Paint'}}]},
   goAway:{timeLeft:'30s'}
  }),'utf8')
 })
 await flushMicrotasks()

 assert.deepEqual(events,[
  {type:'ready'},
  {type:'audio',data:'PCM1',mimeType:'audio/pcm;rate=24000'},
  {type:'audio',data:'PCM2',mimeType:'audio/pcm;rate=24000'},
  {type:'input-transcript',text:'Open Paint'},
  {type:'output-transcript',text:'Opening Paint now.'},
  {
   type:'sources',
   urls:[
    'https://one.example/a',
    'https://two.example/b',
    'https://three.example/c',
    'https://four.example/d',
    'https://five.example/e'
   ]
  },
  {type:'interrupted'},
  {type:'turn-complete'},
  {type:'tool-call',functionCalls:[{id:'c1',name:'run_desktop_command',args:{command:'open Paint'}}]},
  {type:'go-away',timeLeft:'30s'}
 ])

 ws.emit('close',{code:1000,reason:''})
 assert.deepEqual(events.at(-1),{type:'closed',message:'Live session ended.'})
})

test('error and close events redact secrets both pre-ready and post-ready',async()=>{
 // Pre-ready ErrorEvent.error.message
 {
  const {MockWebSocket,sockets}=makeMockWebSocket()
  const session=createLiveSession({key:'AIzaSySecretPre1',WebSocketImpl:MockWebSocket})
  const p=session.start()
  sockets[0].emit('error',{
   error:{message:'connect failed wss://host/ws?key=AIzaSySecretPre1&access_token=tok1'},
   message:'fallback'
  })
  await assert.rejects(p,err=>{
   assert(!err.message.includes('AIzaSySecretPre1'))
   assert(!err.message.includes('tok1'))
   assert.match(err.message,/key=\[REDACTED\]/)
   assert.match(err.message,/access_token=\[REDACTED\]/)
   return true
  })
 }

 // Pre-ready CloseEvent.reason
 {
  const {MockWebSocket,sockets}=makeMockWebSocket()
  const session=createLiveSession({key:'AIzaSySecretPre2',WebSocketImpl:MockWebSocket})
  const p=session.start()
  sockets[0].emit('close',{code:1008,reason:'Rejected ?key=AIzaSySecretPre2 token AIzaSyExtraKey'})
  await assert.rejects(p,err=>{
   assert(!err.message.includes('AIzaSySecretPre2'))
   assert(!err.message.includes('AIzaSyExtraKey'))
   assert.match(err.message,/key=\[REDACTED\]/)
   return true
  })
 }

 // Post-ready ErrorEvent.message and CloseEvent.reason
 {
  const {MockWebSocket,sockets}=makeMockWebSocket()
  const events=[]
  const session=createLiveSession({
   key:'AIzaSySecretPost',
   WebSocketImpl:MockWebSocket,
   onEvent:ev=>events.push(ev)
  })
  const p=session.start()
  sockets[0].open()
  sockets[0].serverMessage({setupComplete:{}})
  await p

  sockets[0].emit('error',{message:'Unexpected ?key=AIzaSySecretPost failure'})
  const errEv=events.find(e=>e.type==='error')
  assert(errEv)
  assert(!errEv.message.includes('AIzaSySecretPost'))
  assert.match(errEv.message,/key=\[REDACTED\]/)
 }

 {
  const {MockWebSocket,sockets}=makeMockWebSocket()
  const events=[]
  const session=createLiveSession({
   key:'AIzaSySecretClose',
   WebSocketImpl:MockWebSocket,
   onEvent:ev=>events.push(ev)
  })
  const p=session.start()
  sockets[0].open()
  sockets[0].serverMessage({setupComplete:{}})
  await p

  sockets[0].emit('close',{code:1011,reason:'Server error wss://host/ws?access_token=secret_tok&key=AIzaSySecretClose'})
  const errEv=events.find(e=>e.type==='error')
  assert(errEv)
  assert(!errEv.message.includes('secret_tok'))
  assert(!errEv.message.includes('AIzaSySecretClose'))
  assert.match(errEv.message,/access_token=\[REDACTED\]/)
  assert.match(errEv.message,/key=\[REDACTED\]/)
 }
})

test('mixed async Blob frame followed by sync Uint8Array and string frames preserves arrival order',async()=>{
 const {MockWebSocket,sockets}=makeMockWebSocket()
 const events=[]
 const session=createLiveSession({
  key:'fake-key',
  WebSocketImpl:MockWebSocket,
  onEvent:ev=>events.push(ev)
 })

 const p=session.start()
 const ws=sockets[0]
 ws.open()
 ws.serverMessage({setupComplete:{}})
 await p

 // 1. Real Blob frame followed immediately by Uint8Array turnComplete
 const blob1=new Blob([JSON.stringify({serverContent:{outputTranscription:{text:'First blob'}}})])
 const syncUint8=new TextEncoder().encode(JSON.stringify({serverContent:{turnComplete:true}}))
 ws.emit('message',{data:blob1})
 ws.emit('message',{data:syncUint8})

 // 2. Delayed async text() Blob-like frame followed immediately by string turnComplete
 const delayedBlob={
  text:async()=>{
   await new Promise(r=>setTimeout(r,20))
   return JSON.stringify({serverContent:{outputTranscription:{text:'Delayed blob'}}})
  }
 }
 ws.emit('message',{data:delayedBlob})
 ws.emit('message',{data:JSON.stringify({serverContent:{turnComplete:true}})})

 const deadline=Date.now()+2000
 while(events.length<5&&Date.now()<deadline){
  await new Promise(r=>setTimeout(r,10))
 }
 assert.deepEqual(events,[
  {type:'ready'},
  {type:'output-transcript',text:'First blob'},
  {type:'turn-complete'},
  {type:'output-transcript',text:'Delayed blob'},
  {type:'turn-complete'}
 ])
 session.close()
})

test('sendVideo sends realtimeInput.video only when ready, enforces mimeType and size cap',async()=>{
 const {MockWebSocket,sockets}=makeMockWebSocket()
 const session=createLiveSession({key:'fake-key',WebSocketImpl:MockWebSocket})
 assert.equal(session.sendVideo('AAAA'),false)
 const p=session.start()
 sockets[0].open()
 assert.equal(session.sendVideo('AAAA'),false)
 sockets[0].serverMessage({setupComplete:{}})
 await p
 assert.equal(session.sendVideo('/9j/4AAQ','image/jpeg'),true)
 assert.deepEqual(sockets[0].sent.at(-1),{realtimeInput:{video:{data:'/9j/4AAQ',mimeType:'image/jpeg'}}})
 assert.equal(session.sendVideo('AAAA','image/gif'),false)
 assert.equal(session.sendVideo(''),false)
 assert.equal(session.sendVideo('A'.repeat(MAX_LIVE_VIDEO_CHUNK_BASE64+1)),false)
 session.close()
})

async function launchTestBrowser(args=[]){
 const {chromium}=require('playwright-core')
 let lastErr
 for(const opts of [
  {channel:'chrome',headless:true,args},
  {channel:'msedge',headless:true,args},
  {headless:true,args}
 ]){
  try{return await chromium.launch(opts)}catch(err){lastErr=err}
 }
 throw lastErr
}

function startStaticUiServer(){
 const mimeTypes={
  '.html':'text/html; charset=utf-8',
  '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8',
  '.svg':'image/svg+xml'
 }
 const allowed=new Set(['/bar.html','/ui.js','/ui.css','/audio-worklet.js','/orb.svg'])
 const server=http.createServer((req,res)=>{
  const reqPath=(req.url||'/').split('?')[0]
  if(reqPath==='/favicon.ico'){res.writeHead(204);res.end();return}
  if(!allowed.has(reqPath)){res.writeHead(404);res.end('Not found');return}
  const filePath=path.join(__dirname,reqPath.slice(1))
  fs.readFile(filePath,(err,data)=>{
   if(err){res.writeHead(500);res.end('Error');return}
   const ext=path.extname(reqPath)
   res.writeHead(200,{'Content-Type':mimeTypes[ext]||'application/octet-stream'})
   res.end(data)
  })
 })
 return new Promise((resolve,reject)=>{
  server.once('error',reject)
  server.listen(0,'127.0.0.1',()=>{
   const addr=server.address()
   resolve({server,url:`http://127.0.0.1:${addr.port}`})
  })
 })
}

test('AC1/AC4/AC5 UI: defaults, persistence, wake-triggered flow, and shortcut customization/rollback',async()=>{
 const {server,url}=await startStaticUiServer()
 const browser=await launchTestBrowser(['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'])
 try{
  const context=await browser.newContext({reducedMotion:'no-preference'})
  const page=await context.newPage(),errors=[],consoleErrors=[]
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')consoleErrors.push(m.text())})
  await page.route(/^https?:/,r=>r.request().url().startsWith(url)?r.continue():r.abort())

  await page.addInitScript(()=>{
   window.events={}
   window.liveStartCalls=[]
   window.liveStopCount=0
   window.askCalls=[]
   window.settingsPatches=[]
   window.shortcutCalls=[]
   window.resetShortcutCalls=0
   window.wakePausedLog=[]
   const savedMock=sessionStorage.getItem('__mockShortcuts')
   window.__mockShortcuts=savedMock?JSON.parse(savedMock):{
    showAccelerator:'Control+Space',
    stopAccelerator:'Control+Shift+Space',
    showKey:'Ctrl+Space',
    stopKey:'Ctrl+Shift+Space',
    rejectNext:null
   }
   function persistMockShortcuts(){
    sessionStorage.setItem('__mockShortcuts',JSON.stringify(window.__mockShortcuts))
   }

   window.desk={
    on:(k,f)=>{events[k]=f;return()=>{delete events[k]}},
    size:()=>{},quit:()=>{},monitor:()=>{},key:()=>{},
    windows:async()=>[{id:'screen:1:0',name:'Entire screen',type:'screen'},{id:'window:9:0',name:'Notes',type:'window'}],
    approve:async()=>'Applied',
    clearReview:()=>{},
    stop:()=>events.stop?.(),
    ask:async data=>{window.askCalls.push(data);return data.autoAct?'Executed directly.':{review:true,window:'Notes',action:'click',reply:'Preview'}},
    liveStart:async opts=>{
     window.liveStartCalls.push(opts)
     if(window.__failNextLiveStart){
      const msg=window.__failNextLiveStart
      window.__failNextLiveStart=null
      return {ok:false,error:msg}
     }
     return {ok:true}
    },
    liveAudio:()=>{},
    liveAudioEnd:()=>{},
    liveText:()=>{},
    liveStop:()=>{window.liveStopCount++},
    setAutoAct:()=>{},
    getSettings:async()=>({}),
    updateSettings:async patch=>{
     window.settingsPatches.push(patch)
     return {ok:true,settings:patch}
    },
    setWakePaused:p=>{window.wakePausedLog.push(Boolean(p))},
    setShortcuts:async pair=>{
     window.shortcutCalls.push(pair)
     const st=window.__mockShortcuts
     if(st.rejectNext){
      const err=st.rejectNext
      st.rejectNext=null
      persistMockShortcuts()
      return {
       ok:false,
       reverted:true,
       show:true,
       stop:true,
       showAccelerator:st.showAccelerator,
       stopAccelerator:st.stopAccelerator,
       showKey:st.showKey,
       stopKey:st.stopKey,
       error:err
      }
     }
     st.showAccelerator=pair.show
     st.stopAccelerator=pair.stop
     st.showKey=pair.show.replace(/Control/g,'Ctrl').replace(/Super/g,'Win')
     st.stopKey=pair.stop.replace(/Control/g,'Ctrl').replace(/Super/g,'Win')
     persistMockShortcuts()
     const payload={
      ok:true,
      show:true,
      stop:true,
      showAccelerator:st.showAccelerator,
      stopAccelerator:st.stopAccelerator,
      showKey:st.showKey,
      stopKey:st.stopKey
     }
     events.shortcuts?.(payload)
     return payload
    },
    resetShortcuts:async()=>{
     window.resetShortcutCalls++
     const st=window.__mockShortcuts
     st.showAccelerator='Control+Space'
     st.stopAccelerator='Control+Shift+Space'
     st.showKey='Ctrl+Space'
     st.stopKey='Ctrl+Shift+Space'
     persistMockShortcuts()
     const payload={
      ok:true,
      show:true,
      stop:true,
      showAccelerator:st.showAccelerator,
      stopAccelerator:st.stopAccelerator,
      showKey:st.showKey,
      stopKey:st.stopKey
     }
     events.shortcuts?.(payload)
     return payload
    }
   }
   speechSynthesis.speak=u=>setTimeout(()=>u.onend?.({type:'end'}),20)
  })

  await page.goto(`${url}/bar.html`)
  await page.waitForFunction(()=>!!window.events['live-event'])

  // 1. AC1: #autoScreen, #autoAct, #wakeWord default to true and persist across reload
  await page.click('#gear')
  assert.equal(await page.isChecked('#autoScreen'),true)
  assert.equal(await page.isChecked('#autoAct'),true)
  assert.equal(await page.isChecked('#wakeWord'),true)
  assert.equal(await page.inputValue('#wakePhrase'),'SkyDesk')
  assert.match(await page.innerText('#shortcuts'),/Ctrl\+Space to show · Ctrl\+Shift\+Space to stop/)

  // Uncheck and verify false persists across reload
  await page.uncheck('#autoScreen')
  await page.uncheck('#autoAct')
  await page.uncheck('#wakeWord')
  assert.equal(await page.evaluate(()=>localStorage.getItem('autoScreen')),'false')
  assert.equal(await page.evaluate(()=>localStorage.getItem('autoAct')),'false')
  assert.equal(await page.evaluate(()=>localStorage.getItem('wakeWordEnabled')),'false')

  await page.reload()
  await page.waitForFunction(()=>!!window.events['live-event'])
  await page.click('#gear')
  assert.equal(await page.isChecked('#autoScreen'),false)
  assert.equal(await page.isChecked('#autoAct'),false)
  assert.equal(await page.isChecked('#wakeWord'),false)

  // Re-check and verify true persists across reload + auto-attach screen + no #review on autoAct
  await page.check('#autoScreen')
  await page.check('#autoAct')
  await page.check('#wakeWord')
  await page.reload()
  await page.waitForFunction(()=>!!window.events['live-event'])
  await page.click('#gear')
  assert.equal(await page.isChecked('#autoScreen'),true)
  assert.equal(await page.isChecked('#autoAct'),true)
  assert.equal(await page.isChecked('#wakeWord'),true)
  await page.click('#gear')

  await page.click('#voice')
  await page.waitForSelector('#voice.live')
  assert.equal(await page.evaluate(()=>window.liveStartCalls.length),1)
  assert.equal(await page.evaluate(()=>window.liveStartCalls[0].source),'screen:1:0')
  assert.equal(await page.evaluate(()=>window.liveStartCalls[0].autoAct),true)
  assert(await page.locator('#sharing').isVisible())
  await page.click('#sharing')
  await page.waitForSelector('#voice.live',{state:'hidden'})

  // Multi-step ask with autoAct=true executes without #review
  await page.fill('#prompt','Click item')
  await page.press('#prompt','Enter')
  await page.waitForFunction(()=>window.askCalls.length===1)
  assert.equal(await page.evaluate(()=>window.askCalls[0].autoAct),true)
  assert(await page.locator('#review').isHidden())
  assert.equal(await page.innerText('output'),'Executed directly.')

  // 2. AC4: #wakePhrase persistence and wake-triggered flow
  await page.click('#gear')
  await page.fill('#wakePhrase','Hey Nova')
  await page.locator('#wakePhrase').dispatchEvent('change')
  await page.reload()
  await page.waitForFunction(()=>!!window.events['live-event'])
  await page.click('#gear')
  assert.equal(await page.inputValue('#wakePhrase'),'Hey Nova')

  // Disable user preferences to verify wake-triggered does NOT overwrite persisted settings
  await page.uncheck('#autoAct')
  await page.uncheck('#autoScreen')
  await page.uncheck('#duplex')
  await page.click('#gear')

  // Select a single window and collapse bar first
  await page.click('#screen')
  await page.selectOption('#windows','window:9:0')
  await page.click('#share')
  await page.evaluate(()=>{window.liveStartCalls.length=0})

  // Emit wake-triggered -> expands bar, replaces single-window with primary screen, starts liveStart with autoAct: true
  await page.evaluate(()=>events['wake-triggered']?.({phrase:'Hey Nova',transcript:'Hey Nova open Chrome'}))
  await page.waitForSelector('#voice.live')
  assert.equal(await page.getAttribute('#orb','aria-expanded'),'true')
  assert.equal(await page.evaluate(()=>window.liveStartCalls.length),1)
  assert.equal(await page.evaluate(()=>window.liveStartCalls[0].source),'screen:1:0')
  assert.equal(await page.evaluate(()=>window.liveStartCalls[0].autoAct),true)
  assert.match(await page.innerText('#sharing'),/Entire screen/)
  assert(await page.locator('#review').isHidden())

  // Persisted preferences must remain false (not overwritten by wake-triggered)
  await page.click('#sharing')
  await page.waitForSelector('#voice.live',{state:'hidden'})
  await page.click('#gear')
  assert.equal(await page.isChecked('#autoAct'),false)
  assert.equal(await page.isChecked('#autoScreen'),false)
  assert.equal(await page.isChecked('#duplex'),false)
  assert.equal(await page.evaluate(()=>localStorage.getItem('autoAct')),'false')
  assert.equal(await page.evaluate(()=>localStorage.getItem('autoScreen')),'false')

  // 3. AC5: Shortcut customization, validation error, live #shortcuts label, conflict rollback, reset, and persistence
  assert.equal(await page.inputValue('#shortcutShow'),'Control+Space')
  assert.equal(await page.inputValue('#shortcutStop'),'Control+Shift+Space')

  const saveBtn=page.locator('#shortcutSave')
  const resetBtn=page.locator('#shortcutReset')

  // Validation rejects identical pair and displays #shortcutError without calling setShortcuts
  await page.fill('#shortcutShow','Alt+Space')
  await page.fill('#shortcutStop','Alt+Space')
  await saveBtn.click()
  assert.equal(await page.evaluate(()=>window.shortcutCalls.length),0)
  assert.equal(await page.locator('#shortcutError').isVisible(),true)
  assert.match(await page.innerText('#shortcutError'),/different/i)
  assert.equal(await page.inputValue('#shortcutShow'),'Control+Space')

  await page.fill('#shortcutShow','Alt+Space')
  await page.fill('#shortcutStop','Alt+Shift+S')
  await saveBtn.click()

  await page.waitForFunction(()=>window.shortcutCalls.length===1)
  assert.equal(await page.locator('#shortcutError').isHidden(),true)
  assert.match(await page.innerText('#shortcuts'),/Alt\+Space to show · Alt\+Shift\+S to stop/)

  // Survives reload via persisted settings/localStorage
  await page.reload()
  await page.waitForFunction(()=>!!window.events['live-event'])
  await page.click('#gear')
  assert.equal(await page.inputValue('#shortcutShow'),'Alt+Space')
  assert.equal(await page.inputValue('#shortcutStop'),'Alt+Shift+S')
  assert.match(await page.innerText('#shortcuts'),/Alt\+Space to show · Alt\+Shift\+S to stop/)

  // OS conflict rollback preserves prior working bindings & reverts inputs
  await page.evaluate(()=>{window.__mockShortcuts.rejectNext='Shortcut already in use.'})
  await page.fill('#shortcutShow','Alt+F9')
  await page.fill('#shortcutStop','Control+Alt+K')
  await saveBtn.click()

  await page.waitForFunction(()=>window.shortcutCalls.length===1)
  assert.equal(await page.locator('#shortcutError').isVisible(),true)
  assert.match(await page.innerText('#shortcutError'),/already in use/i)
  assert.equal(await page.inputValue('#shortcutShow'),'Alt+Space')
  assert.equal(await page.inputValue('#shortcutStop'),'Alt+Shift+S')
  assert.match(await page.innerText('#shortcuts'),/Alt\+Space to show · Alt\+Shift\+S to stop/)

  // Reset restores defaults
  await resetBtn.click()
  await page.waitForFunction(()=>window.resetShortcutCalls===1)
  assert.equal(await page.inputValue('#shortcutShow'),'Control+Space')
  assert.equal(await page.inputValue('#shortcutStop'),'Control+Shift+Space')
  assert.match(await page.innerText('#shortcuts'),/Ctrl\+Space to show · Ctrl\+Shift\+Space to stop/)

  assert.deepEqual(errors,[],'Page errors: '+errors.join('; '))
  assert.deepEqual(consoleErrors,[],'Console errors: '+consoleErrors.join('; '))
  await context.close()
 }finally{
  await browser.close()
  await new Promise(r=>server.close(r))
 }
})

test('createLiveFramePump serializes force=true captures and epoch-guards stale pre-action frames',async()=>{
 const {createLiveFramePump}=require('./main.cjs')
 let resolveFirstCapture
 let captureCalls=0
 const sentVideos=[]
 const pump=createLiveFramePump({
  hasScreen:true,
  isActive:()=>true,
  isToolRunning:()=>false,
  isDesktopBusy:()=>false,
  captureLiveFrame:()=>{
   captureCalls++
   if(captureCalls===1){
    return new Promise(r=>{resolveFirstCapture=r})
   }
   return Promise.resolve({
    jpegBase64:'POST_ACTION_JPEG',
    signature:'sig-post',
    reference:{capturedAt:2000,label:'post'}
   })
  },
  sendVideo:(b64,mime)=>{sentVideos.push({b64,mime});return true},
  now:()=>2000
 })

 // Start background non-forced capture that hangs in flight
 const bgPromise=pump.pump(false)
 assert.equal(captureCalls,1)
 assert.equal(pump.isCapturing(),true)

 // Concurrent non-forced pump skips immediately while in flight
 assert.equal(await pump.pump(false),false)
 assert.equal(captureCalls,1)

 // Screen action mutates state, invalidates epoch, and awaits forced post-action capture
 pump.invalidate({clearReference:true})
 const forcedPromise=pump.pump(true)

 // Stale pre-action capture finishes; must NOT sendVideo or overwrite sentReference/lastLiveSig
 resolveFirstCapture({
  jpegBase64:'STALE_PRE_ACTION_JPEG',
  signature:'sig-pre',
  reference:{capturedAt:1000,label:'pre'}
 })
 assert.equal(await bgPromise,false)
 assert.equal(await forcedPromise,true)
 assert.equal(captureCalls,2)
 assert.deepEqual(sentVideos,[{b64:'POST_ACTION_JPEG',mime:'image/jpeg'}])
 assert.equal(pump.getLastSignature(),'sig-post')
 assert.deepEqual(pump.getSentReference(),{capturedAt:2000,label:'post'})
})

test('createLiveToolCoordinator defers turnActions/mutated past skipped and canceled/expired reviews and delivers post-action frame before tool results',async()=>{
 const {createLiveFramePump,createLiveToolCoordinator,isApprovedReviewOutcome}=require('./main.cjs')
 const {createReviewGate}=require('./review-gate.cjs')
 const controller=new AbortController()
 const events=[]
 let frameSeq=0
 const sentVideos=[]
 const sentResponses=[]
 let toolCoordinator

 const livePump=createLiveFramePump({
  hasScreen:true,
  isActive:()=>true,
  isToolRunning:()=>Boolean(toolCoordinator?.isRunning()),
  isDesktopBusy:()=>false,
  captureLiveFrame:async()=>{
   frameSeq++
   const tag=`frame-${frameSeq}`
   events.push(`capture:${tag}`)
   return {
    jpegBase64:`JPEG_${tag}`,
    signature:`sig-${tag}`,
    reference:{capturedAt:Date.now(),tag}
   }
  },
  sendVideo:(b64)=>{
   events.push(`sendVideo:${b64}`)
   sentVideos.push(b64)
   return true
  }
 })
 await livePump.pump(true)
 const initialRef=livePump.getSentReference()
 assert.equal(initialRef.tag,'frame-1')

 let pendingReview=true
 let activeGate=null
 let staging=false
 let autoAct=false
 const desktop={
  hasPending:()=>pendingReview,
  clear:()=>{},
  stageReview:async()=>({review:true,action:'click',text:'Target'}),
  executeNow:async(_src,plan)=>{
   events.push(`execute:${plan.action}`)
   return {text:'Clicked.',observed:true,verified:true}
  }
 }

 toolCoordinator=createLiveToolCoordinator({
  source:'screen:1:0',
  hasScreen:true,
  getAutoAct:()=>autoAct,
  signal:controller.signal,
  desktop,
  livePump,
  sendToolResults:res=>{
   events.push(`sendToolResults:${res[0]?.response?.result}`)
   sentResponses.push(res)
  },
  getReviewGate:()=>activeGate,
  setReviewGate:g=>{activeGate=g},
  isStagingReview:()=>staging,
  setStagingReview:v=>{staging=v},
  createReviewGateFn:(sig,opts)=>createReviewGate(sig,opts)
 })

 // 1. Skipped due to desktop.hasPending() must NOT increment turnActions or trigger forced pump
 for(let i=0;i<14;i++){
  await toolCoordinator.enqueueToolCall({
   functionCalls:[{id:`skip-${i}`,name:'click_on_screen',args:{x:100+i,y:200,description:'skip'}}]
  })
 }
 assert.equal(toolCoordinator.getTurnActions(),0)
 assert.equal(sentVideos.length,1)
 assert.equal(livePump.getSentReference(),initialRef)
 assert.match(sentResponses.at(-1)[0].response.result,/Skipped/)

 // 2. Canceled and expired review gates must NOT increment turnActions or trigger forced pump
 pendingReview=false
 const nonApprovedOutcomes=[
  'Review canceled. No action sent.',
  'Preview expired. No action sent.',
  'Approval timed out. Inspect the screen before retrying.'
 ]
 for(let i=0;i<nonApprovedOutcomes.length;i++){
  const p=toolCoordinator.enqueueToolCall({
   functionCalls:[{id:`cancel-${i}`,name:'click_on_screen',args:{x:300+i,y:200,description:'cancel'}}]
  })
  while(!activeGate)await flushMicrotasks()
  activeGate.finish(nonApprovedOutcomes[i])
  await p
 }
 assert.equal(toolCoordinator.getTurnActions(),0)
 assert.equal(sentVideos.length,1)
 assert.equal(livePump.getSentReference(),initialRef)
 assert.equal(isApprovedReviewOutcome('Clicked.',{approved:false}),false)

 // 3. Approved review increments turnActions, marks mutated, captures fresh post-action frame BEFORE sendToolResults
 events.length=0
 const approvedBatch=toolCoordinator.enqueueToolCall({
  functionCalls:[{id:'approve-1',name:'click_on_screen',args:{x:400,y:250,description:'apply'}}]
 })
 while(!activeGate)await flushMicrotasks()
 activeGate.approved=true
 activeGate.finish('Clicked. (Verified: Title changed)')
 await approvedBatch
 assert.equal(toolCoordinator.getTurnActions(),1)
 assert.equal(livePump.getSentReference().tag,'frame-2')
 assert.deepEqual(events,[
  'capture:frame-2',
  'sendVideo:JPEG_frame-2',
  'sendToolResults:Clicked. (Verified: Title changed)'
 ])

 // 4. Reaching 12 actually dispatched actions blocks the 13th
 autoAct=true
 for(let i=1;i<12;i++){
  await toolCoordinator.enqueueToolCall({
   functionCalls:[{id:`auto-${i}`,name:'click_on_screen',args:{x:500+i,y:300,description:`auto-${i}`}}]
  })
 }
 assert.equal(toolCoordinator.getTurnActions(),12)
 await toolCoordinator.enqueueToolCall({
  functionCalls:[{id:'auto-13',name:'click_on_screen',args:{x:600,y:300,description:'over limit'}}]
 })
 assert.match(sentResponses.at(-1)[0].response.result,/Action limit reached for this turn/)
 assert.equal(toolCoordinator.getTurnActions(),12)
})

test('live stale-target rejection requires a new observation and bounds failed attempts',async()=>{
 const {createLiveToolCoordinator}=require('./main.cjs')
 let seq=1,reference={tag:seq},inputs=0,pumps=0,results=[]
 const coordinator=createLiveToolCoordinator({source:'screen:1:0',hasScreen:true,getAutoAct:()=>true,signal:new AbortController().signal,
  desktop:{executeNow:async()=>{inputs++;throw Object.assign(Error('Wrong target'),{code:'STALE_FRAME'})}},
  livePump:{getSentReference:()=>reference,invalidate:opts=>{if(opts?.clearReference)reference=null},pump:async()=>{pumps++;reference={tag:++seq};return true}},
  sendToolResults:r=>results.push(r)
 })
 const call=i=>({id:`ground-${i}`,name:'click_on_screen',args:{x:100,y:200,description:'Save'}})
 for(let i=0;i<12;i++)await coordinator.enqueueToolCall({functionCalls:[call(i)]})
 assert.equal(inputs,12);assert.equal(pumps,12);assert.equal(coordinator.getTurnActions(),0)
 await coordinator.enqueueToolCall({functionCalls:[call(12)]})
 assert.equal(inputs,12);assert.match(results.at(-1)[0].response.result,/Failed attempt limit/)
 await coordinator.onTurnComplete()
 await coordinator.enqueueToolCall({functionCalls:[call(13)]})
 assert.equal(inputs,13);assert.equal(pumps,13)
})

test('resolveOpenUrlVerifyQuery and open_url handle ms-settings: and skip polling for hostless URIs',async()=>{
 const {resolveOpenUrlVerifyQuery,createLiveFramePump,createLiveToolCoordinator}=require('./main.cjs')
 assert.equal(resolveOpenUrlVerifyQuery('ms-settings:display'),'Settings')
 assert.equal(resolveOpenUrlVerifyQuery('MS-SETTINGS:bluetooth'),'Settings')
 assert.equal(resolveOpenUrlVerifyQuery('ms-settings:'),'Settings')
 assert.equal(resolveOpenUrlVerifyQuery('mailto:user@example.com'),'')
 assert.equal(resolveOpenUrlVerifyQuery('file:///C:/Users/me/report.pdf'),'')
 assert.equal(resolveOpenUrlVerifyQuery('https://www.github.com/openai'),'github')
 assert.equal(resolveOpenUrlVerifyQuery('http://localhost:3000/app'),'localhost')
 assert.equal(resolveOpenUrlVerifyQuery('javascript:alert(1)'),'')

 const verifyCalls=[]
 const sentResponses=[]
 const controller=new AbortController()
 const livePump=createLiveFramePump({
  hasScreen:true,
  isActive:()=>true,
  captureLiveFrame:async()=>({jpegBase64:'J',signature:'s',reference:{capturedAt:Date.now()}}),
  sendVideo:()=>true
 })
 const desktop={
  verifyState:async(_src,query)=>{
   verifyCalls.push(query)
   return {verified:true,reason:`Active window matched "${query}"`}
  }
 }
 const coordinator=createLiveToolCoordinator({
  source:'screen:1:0',
  hasScreen:true,
  signal:controller.signal,
  desktop,
  livePump,
  sendToolResults:res=>sentResponses.push(res),
  openUrl:async raw=>`Opened ${raw}.`
 })

 await coordinator.enqueueToolCall({
  functionCalls:[{id:'url-settings',name:'open_url',args:{url:'ms-settings:display'}}]
 })
 assert.deepEqual(verifyCalls,['Settings'])
 assert.match(sentResponses.at(-1)[0].response.result,/Matching active title/)

 const t0=Date.now()
 await coordinator.enqueueToolCall({
  functionCalls:[{id:'url-mailto',name:'open_url',args:{url:'mailto:user@example.com'}}]
 })
 await coordinator.enqueueToolCall({
  functionCalls:[{id:'url-file',name:'open_url',args:{url:'file:///C:/Users/me/report.pdf'}}]
 })
 const elapsed=Date.now()-t0
 assert.deepEqual(verifyCalls,['Settings'])
 assert(elapsed<800,`Expected hostless URIs to skip polling delay, took ${elapsed}ms`)
 assert.equal(sentResponses.at(-2)[0].response.result,'Opened mailto:user@example.com.')
 assert.equal(sentResponses.at(-1)[0].response.result,'Opened file:///C:/Users/me/report.pdf.')
})

test('canceling or interrupting a pending review does not pollute turnAttempts and allows retrying on the same frame',async()=>{
 const {createLiveToolCoordinator}=require('./main.cjs')
 const {createReviewGate}=require('./review-gate.cjs')
 const controller=new AbortController()
 const sameFrameRef={capturedAt:Date.now(),tag:'same-frame'}
 let activeGate=null
 let staging=false
 let reqController=null
 const sentResponses=[]
 const coordinator=createLiveToolCoordinator({
  source:'screen:1:0',
  hasScreen:true,
  getAutoAct:()=>false,
  signal:controller.signal,
  desktop:{
   hasPending:()=>false,
   clear:()=>{},
   stageReview:async()=>({review:true,action:'review',text:'Retryable'})
  },
  livePump:{
   getSentReference:()=>sameFrameRef,
   invalidate:()=>{},
   pump:async()=>true
  },
  sendToolResults:res=>sentResponses.push(res),
  abortRequest:()=>reqController?.abort(),
  createRequestController:()=>reqController=new AbortController(),
  getReviewGate:()=>activeGate,
  setReviewGate:g=>{activeGate=g},
  isStagingReview:()=>staging,
  setStagingReview:v=>{staging=v},
  createReviewGateFn:(sig,opts)=>createReviewGate(sig,opts)
 })

 // 1. Cancel a pending press_key review, then retry the identical key on the same frame and approve
 const p1=coordinator.enqueueToolCall({
  functionCalls:[{id:'key-cancel',name:'press_key',args:{key:'Enter',description:'Submit'}}]
 })
 while(!activeGate)await flushMicrotasks()
 activeGate.finish('Review canceled. No action sent.')
 await p1
 assert.equal(coordinator.getTurnActions(),0)

 const p2=coordinator.enqueueToolCall({
  functionCalls:[{id:'key-retry',name:'press_key',args:{key:'Enter',description:'Submit'}}]
 })
 while(!activeGate)await flushMicrotasks()
 activeGate.approved=true
 activeGate.finish('Pressed Enter.')
 await p2
 assert.equal(sentResponses.at(-1)[0].response.result,'Pressed Enter.')
 assert.equal(coordinator.getTurnActions(),1)

 // 2. Interrupt a pending click_on_screen review via onInterruptOrCancel(), then retry on the same frame
 const p3=coordinator.enqueueToolCall({
  functionCalls:[{id:'click-interrupt',name:'click_on_screen',args:{x:250,y:350,description:'OK'}}]
 })
 while(!activeGate)await flushMicrotasks()
 coordinator.onInterruptOrCancel()
 await p3
 assert.equal(coordinator.getTurnActions(),0)

 const p4=coordinator.enqueueToolCall({
  functionCalls:[{id:'click-retry',name:'click_on_screen',args:{x:250,y:350,description:'OK'}}]
 })
 while(!activeGate)await flushMicrotasks()
 activeGate.approved=true
 activeGate.finish('Clicked.')
 await p4
 assert.equal(sentResponses.at(-1)[0].response.result,'Clicked.')
 assert.equal(coordinator.getTurnActions(),1)
})

test('onInterruptOrCancel aborts open_url verification polling promptly',async()=>{
 const {createLiveToolCoordinator}=require('./main.cjs')
 const controller=new AbortController()
 let reqController=null
 let verifyCalls=0
 const sentResponses=[]
 const coordinator=createLiveToolCoordinator({
  source:'screen:1:0',
  hasScreen:true,
  signal:controller.signal,
  desktop:{
   verifyState:async()=>{
    verifyCalls++
    return {verified:false,reason:'Still opening'}
   }
  },
  livePump:{
   getSentReference:()=>({capturedAt:Date.now()}),
   invalidate:()=>{},
   pump:async()=>true
  },
  sendToolResults:res=>sentResponses.push(res),
  abortRequest:()=>reqController?.abort(),
  createRequestController:()=>reqController=new AbortController(),
  openUrl:async raw=>`Opened ${raw}.`
 })

 const t0=Date.now()
 const batchPromise=coordinator.enqueueToolCall({
  functionCalls:[{id:'url-abort',name:'open_url',args:{url:'https://example.com'}}]
 })
 await new Promise(r=>setTimeout(r,40))
 coordinator.onInterruptOrCancel()
 await batchPromise
 const elapsed=Date.now()-t0

 assert(elapsed<500,`Expected verification polling to abort promptly, took ${elapsed}ms`)
 assert.equal(verifyCalls,0)
 assert.match(sentResponses.at(-1)[0].response.result,/Interrupted by user/)
})
