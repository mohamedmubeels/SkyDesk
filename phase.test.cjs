const test=require('node:test'),assert=require('node:assert/strict')
const {intent,place,clampBounds}=require('./logic.cjs')
const {pathToFileURL}=require('node:url')
const http=require('node:http')
const fs=require('node:fs')
const path=require('node:path')

test('windows and commands',()=>{
 assert.deepEqual(place({x:-900,y:0,width:900,height:600},490,98),{x:-695,y:12,width:490,height:98})
 assert.deepEqual(place({x:0,y:0,width:400,height:8},490,98),{x:0,y:0,width:400,height:8})
 assert.deepEqual(clampBounds({x:0,y:0,width:1280,height:720},1200,700,490,98),{x:790,y:622,width:490,height:98})
 assert.deepEqual(clampBounds({x:-1000,y:0,width:1000,height:720},-1400,-30,82,82),{x:-1000,y:0,width:82,height:82})
 for(const [q,a] of [
  ['open google chrome','chrome'],
  ['open   Paint','paint'],
  ['launch Google Sheets','sheets'],
  ['open notepad','notepad'],
  ['open calculator','calculator'],
  ['open file explorer','explorer'],
  ['open task manager','task-manager'],
  ['open settings','settings'],
  ['open display settings','display-settings'],
  ['open sound settings','sound-settings'],
  ['open wi-fi settings','wifi-settings'],
  ['open bluetooth settings','bluetooth-settings'],
  ['open dark mode settings','theme-settings'],
  ['open powershell','ask'],
  ['delete all files','ask'],
  ['please demo the cursor','demo'],
  ['demo cursor','demo'],
  ['open google paint','ask'],
  ['open microsoft sheets','ask'],
  ['do not open Paint','ask'],
  ['open chrome & close tabs','ask'],
  [null,'ask'],
  [undefined,'ask']
 ])assert.equal(intent(q),a,`intent(${JSON.stringify(q)})`)
 assert(fs.existsSync(require('electron')))
})

async function launchBrowser(args=[]){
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

test('isolated UI, synthetic microphone, cursor, reduced motion and merged site',async()=>{
 const browser=await launchBrowser(['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'])
 try{
  const context=await browser.newContext({reducedMotion:'no-preference'})
  const page=await context.newPage(),errors=[],consoleErrors=[]
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')consoleErrors.push(m.text())})
  await page.route(/^https?:/,r=>r.abort())
  await page.addInitScript(()=>{
   window.events={}
   window.desk={
    on:(k,f)=>{events[k]=f;return()=>{delete events[k]}},
    size:()=>{},quit:()=>{},monitor:()=>{},
    dragStart:()=>{window.dragLog=(window.dragLog||[]).concat('start')},
    dragMove:(dx,dy)=>{window.dragLog=(window.dragLog||[]).concat([[dx,dy]])},
    dragEnd:()=>{window.dragLog=(window.dragLog||[]).concat('end')},
    key:k=>{window.savedKey=k;events['key-status']?.({source:k.trim()?'session':'none'})},
    setAutoAct:v=>{window.autoActUpdates=(window.autoActUpdates||[]).concat(v)},
    updateSettings:async patch=>({ok:true,settings:patch}),
    setWakePaused:()=>{},
    clearReview:()=>{window.reviewCleared=(window.reviewCleared||0)+1},
    stop:()=>events.stop?.(),
    ask:async data=>{window.last=data;return 'Simulated **reply**'}
   }
   speechSynthesis.speak=u=>{window.spoke=u.text;setTimeout(()=>u.onend({type:'end'}),350)}
  })
  const open=f=>page.goto(pathToFileURL(path.resolve(f)).href)

  await open('bar.html')
  await page.waitForFunction(()=>!!window.events.stop)
  await page.click('#orb')
  assert.equal(await page.getAttribute('#orb','aria-expanded'),'false')
  assert(await page.locator('#prompt').isHidden())
  await page.click('#orb')
  assert.equal(await page.getAttribute('#orb','aria-expanded'),'true')

  // Double-click bar background collapses/expands once (and orb dblclick doesn't triple-toggle)
  await page.locator('#command-form').dblclick({position:{x:120,y:4}})
  assert.equal(await page.getAttribute('#orb','aria-expanded'),'false')
  await page.locator('#command-form').dblclick({position:{x:26,y:4}})
  assert.equal(await page.getAttribute('#orb','aria-expanded'),'true')

  // Dragging #orb moves the bar without triggering accidental collapse
  const orbBox=await page.locator('#orb').boundingBox()
  await page.mouse.move(orbBox.x+orbBox.width/2,orbBox.y+orbBox.height/2)
  await page.mouse.down()
  await page.mouse.move(orbBox.x+orbBox.width/2+60,orbBox.y+orbBox.height/2+40,{steps:4})
  await page.mouse.up()
  assert.equal(await page.getAttribute('#orb','aria-expanded'),'true')
  const dragLog=await page.evaluate(()=>window.dragLog||[])
  assert.equal(dragLog[0],'start')
  assert.equal(dragLog.at(-1),'end')
  assert(dragLog.length>=3)

  // Settings key status + Enter-to-save
  await page.click('#gear')
  assert.equal(await page.getAttribute('#gear','aria-expanded'),'true')
  await page.check('#pin')
  assert.equal(await page.evaluate(()=>localStorage.getItem('stay')),'true')
  await page.check('#conversation')
  await page.fill('#secret','fake-session-token')
  await page.press('#secret','Enter')
  assert.equal(await page.inputValue('#secret'),'')
  assert.equal(await page.evaluate(()=>window.savedKey),'fake-session-token')
  await page.click('#gear')
  assert.equal(await page.innerText('#key-status'),'Key: Session (in memory)')
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(()=>document.activeElement.id),'gear')

  // Typed command + history log + clear
  await page.fill('#prompt','demo cursor')
  await page.press('#prompt','Enter')
  await page.waitForFunction(()=>window.last?.text==='demo cursor')
  await page.click('#history')
  assert(await page.locator('#past .log-item').count()>=1)
  await page.click('#clear-past')
  assert.equal(await page.locator('#past .log-empty').count(),1)

  // Voice recording -> AudioContext stays open until decode -> TTS keeps Stop icon active -> conversation loop
  await page.click('#voice')
  await page.waitForSelector('#voice.live')
  assert.equal(await page.getAttribute('#voice','aria-pressed'),'true')
  await page.waitForTimeout(550)
  await page.click('#voice')
  await page.waitForFunction(()=>window.last?.audio)
  assert.equal(await page.evaluate(()=>window.spoke),'Simulated reply')
  assert(await page.locator('#action.is-running').isVisible())
  await page.waitForSelector('#voice.live')
  await page.click('#action')
  await page.waitForSelector('#voice.live',{state:'hidden'})
  const wav=Buffer.from(await page.evaluate(()=>last.audio),'base64')
  assert.equal(wav.toString('ascii',36,40),'data')
  assert.equal(wav.readUInt32LE(40),wav.length-44)

  // Window picker + #autoAct default true (no #review) + toggle off -> preview/reject/accept + sharing stop
  await page.evaluate(()=>{
   desk.windows=async()=>[{id:'window:1:0',name:'Sample window'}]
   desk.ask=async data=>{
    window.lastAsk=data
    if(!data.source)return 'No window'
    return data.autoAct?'Auto-executed click.':{review:true,window:'Sample window',action:'click',reply:'Preview'}
   }
   desk.approve=async()=>{window.applied=true;return 'Simulated action'}
  })
  await page.click('#gear')
  assert.equal(await page.isChecked('#autoAct'),true)
  assert.equal(await page.isChecked('#autoScreen'),true)
  await page.click('#gear')
  await page.click('#screen')
  await page.click('#share')
  await page.fill('#prompt','Click now')
  await page.press('#prompt','Enter')
  await page.waitForFunction(()=>window.lastAsk?.autoAct===true)
  assert(await page.locator('#review').isHidden())
  assert.equal(await page.innerText('output'),'Auto-executed click.')

  await page.click('#gear')
  await page.uncheck('#autoAct')
  assert.equal(await page.evaluate(()=>localStorage.getItem('autoAct')),'false')
  await page.click('#gear')
  await page.fill('#prompt','Click')
  await page.press('#prompt','Enter')
  await page.waitForSelector('#review')
  assert.equal(await page.evaluate(()=>window.lastAsk?.autoAct),false)
  await page.click('#reject')
  assert(!await page.evaluate(()=>window.applied))
  await page.fill('#prompt','Click')
  await page.press('#prompt','Enter')
  await page.click('#accept')
  await page.waitForFunction(()=>window.applied)
  await page.click('#gear')
  await page.check('#autoAct')
  assert.equal(await page.evaluate(()=>localStorage.getItem('autoAct')),'true')
  await page.click('#gear')
  assert.deepEqual(await page.evaluate(()=>window.autoActUpdates),[false,true])
  await page.click('#sharing')
  assert(await page.locator('#sharing').isHidden())

  // Pointer transform animation, ripple ring, drag line preview, immediate/hideArrow & restoration
  await open('pointer.html')
  await page.evaluate(()=>{events.move();events.move()})
  assert.equal(await page.evaluate(()=>document.getElementById('arrow').getAnimations().length),1)
  await page.evaluate(()=>events.move({x:120,y:140,pulse:true,double:true,to:{x:280,y:220}}))
  assert(await page.locator('#drag-line').isVisible())
  assert.equal(await page.evaluate(()=>document.getElementById('ripple').getAnimations().length),1)
  await page.evaluate(()=>events.move({x:140.4,y:180.8,immediate:true,pulse:true,hideArrow:true}))
  assert.equal(await page.evaluate(()=>document.getElementById('arrow').hidden),true)
  assert.equal(await page.evaluate(()=>document.getElementById('arrow').getAnimations().length),0)
  assert.equal(await page.evaluate(()=>document.getElementById('ripple').getAnimations().length),1)
  await page.evaluate(()=>events.move({x:220.2,y:160.6,pulse:true}))
  assert.equal(await page.evaluate(()=>document.getElementById('arrow').hidden),false)

  // Subpixel 1.25 DPR pointer alignment
  const dprCtx=await browser.newContext({reducedMotion:'no-preference',deviceScaleFactor:1.25,viewport:{width:1536,height:864}})
  const dp=await dprCtx.newPage()
  await dp.addInitScript(()=>{window.events={};window.desk={on:(k,f)=>events[k]=f}})
  await dp.goto(pathToFileURL(path.resolve('pointer.html')).href)
  await dp.evaluate(()=>events.move({x:1535.2,y:863.2,immediate:true,pulse:true}))
  assert.match(await dp.evaluate(()=>document.getElementById('arrow').style.transform),/translate3d\(1532\.20?px,\s*860\.20?px,\s*0(?:px)?\)/)
  assert.equal(await dp.evaluate(()=>document.getElementById('ripple').getAnimations().length),1)
  await dprCtx.close()

  // Reduced motion pointer snap
  const rm=await browser.newContext({reducedMotion:'reduce',viewport:{width:800,height:600}})
  const rp=await rm.newPage()
  await rp.addInitScript(()=>{window.events={};window.desk={on:(k,f)=>events[k]=f}})
  await rp.goto(pathToFileURL(path.resolve('pointer.html')).href)
  await rp.evaluate(()=>events.move({x:200,y:180}))
  assert.equal(await rp.evaluate(()=>document.getElementById('arrow').getAnimations().length),0)
  await rm.close()

  // Merged website smoke across narrow, tablet, desktop, ultrawide
  await open('website/index.html')
  for(const width of [360,768,1280,1920]){
   await page.setViewportSize({width,height:760})
   await page.click('[data-scenario="cursor"]')
   await page.waitForSelector('#target-notes.is-targeted')
   await page.keyboard.press('Escape')
   assert.equal(await page.getAttribute('#caption-strip','data-state'),'stopped')
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`overflow at ${width}px`)
  }
  assert.deepEqual(errors,[],'Page errors: '+errors.join('; '))
  assert.deepEqual(consoleErrors,[],'Console errors: '+consoleErrors.join('; '))
  await context.close()
 }finally{await browser.close()}
})

function startLoopbackStaticServer(){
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

test('continuous duplex voice AudioWorklet pipeline, playback, barge-in, transcripts, and fallback routing',async()=>{
 const {server,url}=await startLoopbackStaticServer()
 const browser=await launchBrowser(['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'])
 try{
  const context=await browser.newContext({reducedMotion:'no-preference'})
  const page=await context.newPage(),errors=[],consoleErrors=[]
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')consoleErrors.push(m.text())})
  await page.route(/^https?:/,r=>r.request().url().startsWith(url)?r.continue():r.abort())
  await page.addInitScript(()=>{
   window.events={}
   window.liveAudioChunks=[]
   window.liveTexts=[]
   window.liveStartCalls=[]
   window.liveAudioEnds=0
   window.liveStopCount=0
   window.askCalls=[]
   window.autoActUpdates=[]
   window.audioPlayStarts=[]
   window.audioPlayStops=0
   window.workletRegistered=false
   window.__reviewTimers=[]
   const origSetTimeout=window.setTimeout.bind(window)
   const origClearTimeout=window.clearTimeout.bind(window)
   window.setTimeout=(fn,ms,...rest)=>{
    if(ms===20000&&typeof fn==='function'){
     const entry={fn:()=>fn(...rest),id:null,cleared:false}
     entry.id=origSetTimeout(entry.fn,600000)
     window.__reviewTimers.push(entry)
     return entry.id
    }
    return origSetTimeout(fn,ms,...rest)
   }
   window.clearTimeout=id=>{
    const entry=window.__reviewTimers.find(e=>e.id===id)
    if(entry)entry.cleared=true
    return origClearTimeout(id)
   }

   const origAddModule=AudioWorklet.prototype.addModule
   AudioWorklet.prototype.addModule=async function(...args){
    window.workletRegistered=true
    return origAddModule.apply(this,args)
   }
   const origStart=AudioBufferSourceNode.prototype.start
   AudioBufferSourceNode.prototype.start=function(...args){
    window.audioPlayStarts.push({
     sampleRate:this.buffer?.sampleRate,
     length:this.buffer?.length
    })
    return origStart.apply(this,args)
   }
   const origStop=AudioBufferSourceNode.prototype.stop
   AudioBufferSourceNode.prototype.stop=function(...args){
    window.audioPlayStops++
    return origStop.apply(this,args)
   }

   window.desk={
    on:(k,f)=>{events[k]=f;return()=>{delete events[k]}},
    size:()=>{},quit:()=>{},monitor:()=>{},key:()=>{},
    windows:async()=>[{id:'screen:1:0',name:'Entire screen',type:'screen'},{id:'window:9:0',name:'Notes',type:'window'}],
    approve:async()=>'Applied',
    clearReview:()=>{window.reviewCleared=(window.reviewCleared||0)+1},
    stop:()=>events.stop?.(),
    ask:async data=>{window.askCalls.push(data);return 'Turn reply'},
    liveStart:async opts=>{window.liveStartCalls.push(opts);return {ok:true}},
    liveAudio:b64=>{window.liveAudioChunks.push(b64)},
    liveAudioEnd:()=>{window.liveAudioEnds++},
    liveText:t=>{window.liveTexts.push(t)},
    liveStop:()=>{window.liveStopCount++},
    setAutoAct:v=>{window.autoActUpdates.push(v)},
    updateSettings:async patch=>({ok:true,settings:patch}),
    setWakePaused:()=>{}
   }
   speechSynthesis.speak=u=>setTimeout(()=>u.onend?.({type:'end'}),20)
  })

  await page.goto(`${url}/bar.html`)
  await page.waitForFunction(()=>!!window.events['live-event'])

  // 1. #duplex defaults to checked and persists in localStorage.duplex across reload
  await page.click('#gear')
  assert.equal(await page.isChecked('#duplex'),true)
  await page.uncheck('#duplex')
  assert.equal(await page.evaluate(()=>localStorage.getItem('duplex')),'false')
  await page.reload()
  await page.waitForFunction(()=>!!window.events['live-event'])
  await page.click('#gear')
  assert.equal(await page.isChecked('#duplex'),false)
  await page.check('#duplex')
  await page.check('#pin')
  assert.equal(await page.evaluate(()=>localStorage.getItem('duplex')),'true')
  await page.click('#gear')

  // 2. Shared-screen/window with #duplex ON streams live voice + screen, preserves live session on reviewTimer expiry & accept
  await page.click('#screen')
  await page.click('#share')
  await page.waitForSelector('#sharing')
  await page.click('#voice')
  await page.waitForSelector('#voice.live')
  assert.equal(await page.evaluate(()=>window.liveStartCalls.length),1)
  assert.equal(await page.evaluate(()=>window.liveStartCalls[0].source),'screen:1:0')
  assert.equal(await page.evaluate(()=>window.liveStartCalls[0].autoAct),true)
  await page.evaluate(()=>events['live-event']({type:'review',action:'click',window:'Entire screen',reply:'Proposed live click'}))
  await page.waitForSelector('#review')
  assert.match(await page.innerText('#proposal'),/CLICK · Entire screen/)
  await page.click('#reject')
  await page.waitForSelector('#review',{state:'hidden'})
  assert.equal(await page.evaluate(()=>window.reviewCleared),1)
  assert.equal(await page.evaluate(()=>window.liveStopCount),0)
  assert(await page.locator('#voice.live').isVisible())

  // 20s reviewTimer expiry dismisses review card without stopping active Live session
  await page.evaluate(()=>events['live-event']({type:'review',action:'click',window:'Entire screen',reply:'Expiring click'}))
  await page.waitForSelector('#review')
  await page.evaluate(()=>window.__reviewTimers.at(-1).fn())
  await page.waitForSelector('#review',{state:'hidden'})
  assert.equal(await page.evaluate(()=>window.reviewCleared),2)
  assert.equal(await page.evaluate(()=>window.liveStopCount),0)
  assert(await page.locator('#voice.live').isVisible())

  // #accept during active Live session preserves liveActive / working state
  await page.evaluate(()=>events['live-event']({type:'review',action:'click',window:'Entire screen',reply:'Accept live click'}))
  await page.waitForSelector('#review')
  await page.click('#accept')
  await page.waitForSelector('#review',{state:'hidden'})
  await page.waitForFunction(()=>document.querySelector('output')?.textContent?.includes('Applied'))
  assert.equal(await page.evaluate(()=>window.liveStopCount),0)
  assert(await page.locator('#voice.live').isVisible())
  assert(await page.locator('#action.is-running').isVisible())

  await page.click('#sharing')
  await page.waitForSelector('#sharing',{state:'hidden'})
  await page.waitForSelector('#voice.live',{state:'hidden'})
  await page.evaluate(()=>{window.liveStartCalls.length=0;window.liveStopCount=0;window.audioPlayStarts.length=0;window.audioPlayStops=0})

  // 2a. #autoScreen and #autoAct default true; auto-attach primary screen and pass autoAct=true, and disabling persists
  await page.click('#gear')
  assert.equal(await page.isChecked('#autoScreen'),true)
  assert.equal(await page.isChecked('#autoAct'),true)
  await page.click('#gear')
  await page.click('#voice')
  await page.waitForSelector('#voice.live')
  assert.equal(await page.evaluate(()=>window.liveStartCalls.length),1)
  assert.equal(await page.evaluate(()=>window.liveStartCalls[0].source),'screen:1:0')
  assert.equal(await page.evaluate(()=>window.liveStartCalls[0].autoAct),true)
  await page.waitForSelector('#sharing')
  await page.click('#sharing')
  await page.waitForSelector('#voice.live',{state:'hidden'})
  await page.click('#gear')
  await page.uncheck('#autoScreen')
  await page.uncheck('#autoAct')
  assert.equal(await page.evaluate(()=>localStorage.getItem('autoScreen')),'false')
  assert.equal(await page.evaluate(()=>localStorage.getItem('autoAct')),'false')
  await page.click('#gear')
  assert.deepEqual(await page.evaluate(()=>window.autoActUpdates),[false])
  await page.evaluate(()=>{window.liveStartCalls.length=0;window.liveStopCount=0;window.audioPlayStarts.length=0;window.audioPlayStops=0})

  // 2b. Unchecked #duplex falls back to turn-based desk.ask
  await page.click('#gear')
  await page.uncheck('#duplex')
  await page.click('#gear')
  await page.click('#voice')
  await page.waitForSelector('#voice.live')
  await page.waitForTimeout(550)
  await page.click('#voice')
  await page.waitForFunction(()=>window.askCalls.length===1)
  assert(await page.evaluate(()=>Boolean(window.askCalls[0].audio)))
  assert.equal(await page.evaluate(()=>window.liveStartCalls.length),0)
  await page.click('#gear')
  await page.check('#duplex')
  await page.click('#gear')

  // 3. Duplex live start -> AudioWorklet 16kHz PCM16 capture emits liveAudio chunks
  await page.click('#voice')
  await page.waitForSelector('#voice.live')
  assert.equal(await page.getAttribute('#voice','aria-pressed'),'true')
  assert.equal(await page.evaluate(()=>window.workletRegistered),true)
  assert.equal(await page.evaluate(()=>window.liveStartCalls.length),1)
  assert.equal(await page.evaluate(()=>window.liveStartCalls[0].source),'')
  await page.waitForFunction(()=>window.liveAudioChunks.length>=1)
  const firstChunk=Buffer.from(await page.evaluate(()=>window.liveAudioChunks[0]),'base64')
  assert(firstChunk.length>0&&firstChunk.length%2===0,'Expected even-byte PCM16 chunk')
  assert.equal(firstChunk.length,3200)

  // 4. !liveActive guard prevents #orb from collapsing; #gear remains enabled for #autoAct while unsafe settings stay disabled
  await page.click('#orb')
  assert.equal(await page.getAttribute('#orb','aria-expanded'),'true')
  assert.equal(await page.evaluate(()=>document.body.classList.contains('mini')),false)
  assert.equal(await page.isDisabled('#gear'),false)
  await page.click('#gear')
  assert.equal(await page.isDisabled('#autoAct'),false)
  for(const lockedId of ['#secret','#save','#autoScreen','#duplex']){
   assert.equal(await page.isDisabled(lockedId),true,`Expected ${lockedId} disabled during live session`)
  }
  await page.check('#autoAct')
  assert.equal(await page.evaluate(()=>localStorage.getItem('autoAct')),'true')
  assert.equal(await page.evaluate(()=>window.autoActUpdates.at(-1)),true)
  await page.uncheck('#autoAct')
  assert.equal(await page.evaluate(()=>window.autoActUpdates.at(-1)),false)
  await page.click('#gear')

  // 5. Inbound 24kHz PCM16 audio (including odd-byte-length payload) schedules playback without throwing
  const longPcm=Buffer.alloc(48000) // 1.0s at 24kHz PCM16
  const oddPcm=Buffer.from([1,0,2,0,99]) // 5 bytes -> 2 samples after odd-byte guard
  await page.evaluate(({a,b})=>{
   events['live-event']({type:'audio',data:a})
   events['live-event']({type:'audio',data:b})
  },{a:longPcm.toString('base64'),b:oddPcm.toString('base64')})
  await page.waitForFunction(()=>window.audioPlayStarts.length===2)
  assert.deepEqual(await page.evaluate(()=>window.audioPlayStarts),[
   {sampleRate:24000,length:24000},
   {sampleRate:24000,length:2}
  ])

  // 6. interrupted clears active playback queue
  await page.evaluate(()=>events['live-event']({type:'interrupted'}))
  assert.equal(await page.evaluate(()=>window.audioPlayStops),2)

  // 7. go-away displays non-destructive warning without stopping active audio
  await page.evaluate(({a})=>{
   events['live-event']({type:'audio',data:a})
   events['live-event']({type:'go-away',timeLeft:'20s'})
  },{a:longPcm.toString('base64')})
  await page.waitForFunction(()=>window.audioPlayStarts.length===3)
  assert.equal(await page.getAttribute('output','data-state'),'warning')
  assert.match(await page.innerText('output'),/ending soon \(20s\)/i)
  assert.equal(await page.evaluate(()=>window.audioPlayStops),2)
  assert(await page.locator('#voice.live').isVisible())

  // 8. input-transcript, output-transcript, sources, and turn-complete update output & session log
  await page.evaluate(()=>{
   events['live-event']({type:'input-transcript',text:'Check weather'})
   events['live-event']({type:'output-transcript',text:'Sunny today.'})
   events['live-event']({type:'sources',urls:['https://example.com/weather']})
  })
  const outText=await page.innerText('output')
  assert.match(outText,/You: Check weather/)
  assert.match(outText,/Sunny today\./)
  assert.match(outText,/https:\/\/example\.com\/weather/)
  await page.evaluate(()=>events['live-event']({type:'turn-complete'}))

  // 9. form.onsubmit sends liveText when #prompt non-empty, vs stop() when empty
  await page.fill('#prompt','Follow up question')
  await page.press('#prompt','Enter')
  assert.equal(await page.inputValue('#prompt'),'')
  assert.deepEqual(await page.evaluate(()=>window.liveTexts),['Follow up question'])
  assert(await page.locator('#voice.live').isVisible())

  await page.click('#action')
  await page.waitForSelector('#voice.live',{state:'hidden'})
  assert.equal(await page.getAttribute('#voice','aria-pressed'),'false')
  assert.equal(await page.evaluate(()=>window.liveStopCount),1)
  assert.equal(await page.evaluate(()=>window.audioPlayStops),3)

  // Session log contains committed live turn once session stops
  await page.click('#history')
  assert.equal(await page.locator('#past .log-item').count(),2)
  const latestLog=page.locator('#past .log-item').first()
  assert.match(await latestLog.locator('.log-q').innerText(),/Check weather/)
  assert.match(await latestLog.locator('.log-a').innerText(),/Sunny today\./)
  assert.match(await latestLog.locator('.log-a').innerText(),/https:\/\/example\.com\/weather/)
  await page.click('#history')

  // 10. Escape also tears down active live session cleanly
  await page.click('#voice')
  await page.waitForSelector('#voice.live')
  await page.keyboard.press('Escape')
  await page.waitForSelector('#voice.live',{state:'hidden'})
  assert.equal(await page.evaluate(()=>window.liveStopCount),2)

  // 11. live-event error/closed while #review is open hides #review, clears reviewTimer, re-enables settings, and preserves message
  for(const [ev,expectedText] of [
   [{type:'error',message:'Live socket dropped'},'Live socket dropped'],
   [{type:'closed',message:'Session closed.'},'Session closed.']
  ]){
   await page.click('#voice')
   await page.waitForSelector('#voice.live')
   await page.evaluate(()=>events['live-event']({type:'review',action:'click',window:'Entire screen',reply:'Pending before disconnect'}))
   await page.waitForSelector('#review')
   await page.evaluate(payload=>events['live-event'](payload),ev)
   await page.waitForSelector('#review',{state:'hidden'})
   await page.waitForSelector('#voice.live',{state:'hidden'})
   assert.equal(await page.evaluate(()=>window.__reviewTimers.at(-1).cleared),true)
   assert.equal(await page.innerText('output'),expectedText)
   assert.equal(await page.isDisabled('#secret'),false)
   assert.equal(await page.isDisabled('#duplex'),false)
  }
  assert.equal(await page.evaluate(()=>window.liveStopCount),2)

  assert.deepEqual(errors,[],'Page errors: '+errors.join('; '))
  assert.deepEqual(consoleErrors,[],'Console errors: '+consoleErrors.join('; '))
  await context.close()
 }finally{
  await browser.close()
  await new Promise(r=>server.close(r))
 }
})

test('package.json build.files includes all runtime modules and renderer assets',()=>{
 const pkg=JSON.parse(fs.readFileSync(path.join(__dirname,'package.json'),'utf8'))
 const files=pkg.build?.files||[]
 const fileSet=new Set(files)
 const required=[
  'main.cjs','bridge.cjs','agent.cjs','live.cjs','control.cjs','files.cjs','screen.cjs','logic.cjs',
  'settings.cjs','shortcuts.cjs','wake.cjs',
  'ui.js','audio-worklet.js','ui.css','bar.html','pointer.html','pointer.css','pointer.js','orb.svg'
 ]
 for(const item of required){
  assert(fileSet.has(item),`package.json build.files missing ${item}`)
  assert(fs.existsSync(path.join(__dirname,item)),`Missing runtime file on disk: ${item}`)
 }
 for(const item of files){
  if(!item.endsWith('.cjs'))continue
  const src=fs.readFileSync(path.join(__dirname,item),'utf8')
  for(const m of src.matchAll(/require\s*\(\s*['"](\.\/[^'"]+)['"]\s*\)/g)){
   const dep=m[1].replace(/^\.\//,'')
   assert(fileSet.has(dep),`${item} requires ${dep}, which is missing from package.json build.files`)
  }
 }
})
