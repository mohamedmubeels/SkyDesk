const test=require('node:test'),assert=require('node:assert/strict')
const {intent,place}=require('./logic.cjs')
const {pathToFileURL}=require('node:url')
const fs=require('node:fs')
const path=require('node:path')

test('windows and commands',()=>{
 assert.deepEqual(place({x:-900,y:0,width:900,height:600},580,100),{x:-740,y:12,width:580,height:100})
 assert.deepEqual(place({x:0,y:0,width:400,height:8},580,100),{x:0,y:0,width:400,height:8})
 for(const [q,a] of [
  ['open google chrome','chrome'],
  ['open   Paint','paint'],
  ['launch Google Sheets','sheets'],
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

test('isolated UI, synthetic microphone, cursor, reduced motion and merged site',async()=>{
 const browser=await require('playwright-core').chromium.launch({
  channel:'chrome',headless:true,
  args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']
 })
 try{
  const page=await browser.newPage(),errors=[],consoleErrors=[]
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')consoleErrors.push(m.text())})
  await page.route(/^https?:/,r=>r.abort())
  await page.addInitScript(()=>{
   window.events={}
   window.desk={
    on:(k,f)=>{events[k]=f;return()=>{delete events[k]}},
    size:()=>{},quit:()=>{},monitor:()=>{},
    key:k=>{window.savedKey=k;events['key-status']?.({source:k.trim()?'session':'none'})},
    stop:()=>events.stop?.(),
    ask:async data=>{window.last=data;return 'Simulated **reply**'}
   }
   speechSynthesis.speak=u=>{window.spoke=u.text;setTimeout(()=>u.onend({type:'end'}),120)}
  })
  const open=f=>page.goto(pathToFileURL(path.resolve(f)).href)

  await open('bar.html')
  await page.waitForFunction(()=>!!window.events.stop)
  await page.click('#orb')
  assert.equal(await page.getAttribute('#orb','aria-expanded'),'false')
  assert(await page.locator('#prompt').isHidden())
  await page.click('#orb')
  assert.equal(await page.getAttribute('#orb','aria-expanded'),'true')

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
  await page.waitForTimeout(500)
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

  // Window picker + action preview + reject/accept + sharing stop
  await page.evaluate(()=>{
   desk.windows=async()=>[{id:'window:1:0',name:'Sample window'}]
   desk.ask=async data=>data.source?{review:true,window:'Sample window',action:'click',reply:'Preview'}:'No window'
   desk.approve=async()=>{window.applied=true;return 'Simulated action'}
  })
  await page.click('#screen')
  await page.click('#share')
  await page.fill('#prompt','Click')
  await page.press('#prompt','Enter')
  await page.waitForSelector('#review')
  await page.click('#reject')
  assert(!await page.evaluate(()=>window.applied))
  await page.fill('#prompt','Click')
  await page.press('#prompt','Enter')
  await page.click('#accept')
  await page.waitForFunction(()=>window.applied)
  await page.click('#sharing')
  assert(await page.locator('#sharing').isHidden())

  // Pointer transform animation + drag line preview
  await open('pointer.html')
  await page.evaluate(()=>{events.move();events.move()})
  assert.equal(await page.evaluate(()=>document.getElementById('arrow').getAnimations().length),1)
  await page.evaluate(()=>events.move({x:120,y:140,to:{x:280,y:220}}))
  assert(await page.locator('#drag-line').isVisible())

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
 }finally{await browser.close()}
})
