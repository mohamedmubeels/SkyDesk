const test=require('node:test'),assert=require('node:assert/strict')
const {intent,place}=require('./logic.cjs')
const {pathToFileURL}=require('node:url')
test('windows and commands',()=>{
 assert.deepEqual(place({x:-900,y:0,width:900,height:600},580,100),{x:-740,y:12,width:580,height:100})
 for(const [q,a] of [['open google chrome','chrome'],['open paint','paint'],['launch Google Sheets','sheets'],['demo cursor','demo'],['do not open Paint','ask'],['open chrome & close tabs','ask']])assert.equal(intent(q),a)
 assert(require('fs').existsSync(require('electron')))
})
test('isolated UI, synthetic microphone, cursor and site',async()=>{
 const browser=await require('playwright-core').chromium.launch({channel:'chrome',headless:true,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']})
 try{
 const page=await browser.newPage(),errors=[]
 page.setDefaultTimeout(12000)
 page.on('pageerror',e=>errors.push(e.message))
 await page.route(/^https?:/,r=>r.abort())
 await page.addInitScript(()=>{
  window.events={}
  window.desk={on:(k,f)=>events[k]=f,size:()=>{},quit:()=>{},key:()=>{},stop:()=>events.stop(),ask:async data=>{
   window.last=data
   return 'Simulated'
  }}
  speechSynthesis.speak=u=>setTimeout(()=>u.onend({type:'end'}),10)
 })
 const open=f=>page.goto(pathToFileURL(require('path').resolve(f)).href)
 await open('bar.html')
 await page.waitForFunction(()=>!!window.events.stop)
 await page.click('#orb')
 assert(await page.locator('#prompt').isHidden())
 await page.click('#orb')
 await page.click('#gear')
 await page.check('#pin')
 assert.equal(await page.evaluate(()=>localStorage.getItem('stay')),'true')
 await page.check('#conversation')
 await page.fill('#secret','fake')
 await page.click('#save')
 assert.equal(await page.inputValue('#secret'),'')
 await page.fill('#prompt','demo cursor')
 await page.press('#prompt','Enter')
 await page.waitForFunction(()=>window.last?.text==='demo cursor')
 await page.click('#voice')
 await page.waitForSelector('.live')
 await page.waitForTimeout(500)
 await page.click('#voice')
 await page.waitForFunction(()=>window.last?.audio)
 await page.waitForSelector('.live')
 await page.click('#action')
 await page.waitForSelector('.live',{state:'hidden'})
 const wav=Buffer.from(await page.evaluate(()=>last.audio),'base64')
 assert.equal(wav.toString('ascii',36,40),'data')
 assert.equal(wav.readUInt32LE(40),wav.length-44)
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
 await open('pointer.html')
 await page.evaluate(()=>{events.move();events.move()})
 assert.equal(await page.evaluate(()=>document.getAnimations().length),1)
 await open('website/index.html')
 for(const width of [360,1280]){
  await page.setViewportSize({width,height:760})
  await page.click('button')
  assert.equal(await page.innerText('span'),'Demo cursor')
  await page.keyboard.press('Escape')
  assert.equal(await page.innerText('span'),'Talk or type')
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 }
 assert.deepEqual(errors,[])
 }finally{await browser.close()}
})
