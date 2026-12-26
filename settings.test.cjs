const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')

const {
 SETTINGS_DEFAULTS,
 getSettingsPath,
 sanitizeSettings,
 loadSettings,
 saveSettings,
 updateSettings
}=require('./settings.cjs')

const {
 DEFAULT_WAKE_PHRASE,
 sanitizeWakePhrase,
 matchesWakePhrase,
 createWakeListener
}=require('./wake.cjs')

const {
 DEFAULT_SHORTCUT_SHOW,
 DEFAULT_SHORTCUT_STOP,
 validateAccelerator,
 formatAcceleratorLabel,
 validateShortcutPair,
 createShortcutManager
}=require('./shortcuts.cjs')

function makeTempDir(prefix){
 return fs.mkdtempSync(path.join(os.tmpdir(),prefix))
}

test('settings defaults, atomic round-trip persistence, fallback on missing/corrupt JSON, and validation',()=>{
 assert.equal(SETTINGS_DEFAULTS.autoAct,true)
 assert.equal(SETTINGS_DEFAULTS.autoScreen,true)
 assert.equal(SETTINGS_DEFAULTS.duplex,true)
 assert.equal(SETTINGS_DEFAULTS.wakeWordEnabled,true)
 assert.equal(SETTINGS_DEFAULTS.wakePhrase,'SkyDesk')
 assert.equal(SETTINGS_DEFAULTS.shortcutShow,'Control+Space')
 assert.equal(SETTINGS_DEFAULTS.shortcutStop,'Control+Shift+Space')
 assert.equal(SETTINGS_DEFAULTS.stay,false)
 assert.equal(SETTINGS_DEFAULTS.automatic,false)
 assert.equal(SETTINGS_DEFAULTS.conversation,false)
 assert.equal(SETTINGS_DEFAULTS.web,false)

 const dir=makeTempDir('skydesk-settings-')
 try{
  const filePath=getSettingsPath(dir)
  assert.equal(path.dirname(filePath),dir)

  // Missing file falls back cleanly to defaults
  const initial=loadSettings(dir)
  assert.deepEqual(initial,{...SETTINGS_DEFAULTS})

  // Corrupt JSON falls back cleanly to defaults without throwing
  fs.writeFileSync(filePath,'{not valid json','utf8')
  assert.deepEqual(loadSettings(dir),{...SETTINGS_DEFAULTS})

  // Atomic save + round-trip load
  const saved=saveSettings(dir,{
   ...SETTINGS_DEFAULTS,
   autoAct:false,
   autoScreen:false,
   duplex:false,
   wakeWordEnabled:false,
   wakePhrase:'Hey Nova',
   shortcutShow:'Alt+Space',
   shortcutStop:'Alt+Shift+S'
  })
  assert.equal(saved.autoAct,false)
  assert.equal(saved.autoScreen,false)
  assert.equal(saved.wakePhrase,'Hey Nova')
  assert.equal(saved.shortcutShow,'Alt+Space')
  assert.equal(saved.shortcutStop,'Alt+Shift+S')
  assert.deepEqual(loadSettings(dir),saved)
  assert.deepEqual(fs.readdirSync(dir).filter(n=>n.endsWith('.tmp')),[])

  // Validation & rejection of invalid wakePhrase or shortcuts on updateSettings
  const badPhrase=updateSettings(dir,{wakePhrase:'   !'})
  assert.equal(badPhrase.ok,false)
  assert.match(badPhrase.error||'',/wake/i)
  assert.equal(loadSettings(dir).wakePhrase,'Hey Nova')

  const badShortcut=updateSettings(dir,{shortcutShow:'NotAKey'})
  assert.equal(badShortcut.ok,false)
  assert.equal(loadSettings(dir).shortcutShow,'Alt+Space')

  const samePair=updateSettings(dir,{shortcutShow:'Alt+Shift+S',shortcutStop:'Alt+Shift+S'})
  assert.equal(samePair.ok,false)
  assert.equal(loadSettings(dir).shortcutShow,'Alt+Space')

  // sanitizeSettings drops invalid fields to safe defaults
  const sanitized=sanitizeSettings({
   autoAct:'nope',
   wakePhrase:'!',
   shortcutShow:'Control+Alt+Delete',
   shortcutStop:'bad'
  })
  assert.equal(sanitized.autoAct,true)
  assert.equal(sanitized.wakePhrase,'SkyDesk')
  assert.equal(sanitized.shortcutShow,'Control+Space')
  assert.equal(sanitized.shortcutStop,'Control+Shift+Space')
 }finally{
  fs.rmSync(dir,{recursive:true,force:true})
 }
})

test('wake phrase sanitization and matching handles default, spaced, punctuated, and custom phrases',()=>{
 assert.equal(DEFAULT_WAKE_PHRASE,'SkyDesk')

 for(const [raw,expectedValid,expectedPhrase] of [
  ['SkyDesk',true,'SkyDesk'],
  ['  hey   nova  ',true,'hey nova'],
  ['A1',true,'A1'],
  ['',false,''],
  ['a',false,''],
  ['!!!',false,''],
  ['x'.repeat(49),false,'']
 ]){
  const res=sanitizeWakePhrase(raw)
  assert.equal(res.valid,expectedValid,`sanitizeWakePhrase(${JSON.stringify(raw)})`)
  if(expectedValid)assert.equal(res.phrase,expectedPhrase)
  else assert(typeof res.error==='string'&&res.error.length>0)
 }

 for(const [transcript,phrase,expected] of [
  ['SkyDesk',undefined,true],
  ['Hey SkyDesk, open Chrome!',undefined,true],
  ['ok sky desk please help',undefined,true],
  ['SKy-DeSk?',undefined,true],
  ['desktop sky',undefined,false],
  ['sky is blue desk is brown',undefined,false],
  ['',undefined,false],
  ['Hey Jarvis check calendar','Jarvis',true],
  ['computer wake up','computer wake',true],
  ['wake computer up','computer wake',false]
 ]){
  assert.equal(matchesWakePhrase(transcript,phrase),expected,`matchesWakePhrase(${JSON.stringify(transcript)}, ${JSON.stringify(phrase)})`)
 }
})

test('createWakeListener supports testTranscript, cooldownMs re-entry guard, pause/resume, and setConfig without mic',()=>{
 const triggers=[]
 const statuses=[]
 let now=10000
 const listener=createWakeListener({
  enabled:true,
  wakePhrase:'SkyDesk',
  cooldownMs:2500,
  now:()=>now,
  spawnImpl:null,
  onTrigger:ev=>triggers.push(ev),
  onStatus:st=>statuses.push(st)
 })
 try{
  // Non-matching transcript ignored
  assert.equal(listener.testTranscript('open notepad'),false)
  assert.equal(triggers.length,0)

  // Matching transcript triggers
  assert.equal(listener.testTranscript('Hey SkyDesk open Chrome'),true)
  assert.equal(triggers.length,1)
  assert.equal(triggers[0].phrase,'SkyDesk')
  assert.match(triggers[0].transcript,/SkyDesk/)

  // Cooldown re-entry guard blocks rapid duplicate trigger
  now+=500
  assert.equal(listener.testTranscript('SkyDesk'),false)
  assert.equal(triggers.length,1)

  // After cooldown elapses, trigger succeeds again
  now+=2100
  assert.equal(listener.testTranscript('sky desk'),true)
  assert.equal(triggers.length,2)

  // pause() suppresses triggers; resume() restores after cooldown
  listener.pause()
  now+=3000
  assert.equal(listener.testTranscript('SkyDesk'),false)
  assert.equal(triggers.length,2)

  listener.resume()
  now+=3000
  assert.equal(listener.testTranscript('SkyDesk'),true)
  assert.equal(triggers.length,3)

  // setConfig updates phrase and enabled flag
  listener.setConfig({wakePhrase:'Atlas',enabled:true})
  now+=3000
  assert.equal(listener.testTranscript('SkyDesk'),false)
  assert.equal(listener.testTranscript('Hey Atlas'),true)
  assert.equal(triggers.length,4)

  listener.setConfig({enabled:false})
  now+=3000
  assert.equal(listener.testTranscript('Atlas'),false)
  assert.equal(triggers.length,4)
 }finally{
  listener.stop()
 }
})

test('validateAccelerator and validateShortcutPair normalize aliases, enforce modifiers/Fn keys, and reject unsafe combos',()=>{
 assert.equal(DEFAULT_SHORTCUT_SHOW,'Control+Space')
 assert.equal(DEFAULT_SHORTCUT_STOP,'Control+Shift+Space')

 for(const [raw,expected] of [
  ['ctrl+space','Control+Space'],
  ['CmdOrCtrl + Shift + Space','Control+Shift+Space'],
  ['win+alt+k','Alt+Super+K'],
  ['meta + esc','Super+Escape'],
  ['ctrl+del','Control+Delete'],
  ['shift+arrowup','Shift+Up'],
  ['f9','F9'],
  ['Ctrl+F12','Control+F12']
 ]){
  const res=validateAccelerator(raw)
  assert.equal(res.valid,true,`Expected valid for ${raw}`)
  assert.equal(res.accelerator,expected)
 }

 assert.equal(formatAcceleratorLabel('Control+Shift+Space'),'Ctrl+Shift+Space')
 assert.equal(formatAcceleratorLabel('Alt+Super+K'),'Alt+Win+K')

 for(const bad of [
  '',
  '   ',
  null,
  'K',
  'Space',
  'Control',
  'Control+Alt+Delete',
  'Ctrl+Alt+Del',
  'Ctrl+InvalidKeyName'
 ]){
  const res=validateAccelerator(bad)
  assert.equal(res.valid,false,`Expected invalid for ${JSON.stringify(bad)}`)
 }

 assert.equal(validateShortcutPair('Ctrl+Space','Control+Space').valid,false)
 assert.equal(validateShortcutPair('Control+Space','Control+Shift+Space').valid,true)
})

function makeMockGlobalShortcut({reject=new Set(),throwOn=new Set()}={}){
 const registered=new Map()
 return {
  registered,
  register(acc,cb){
   if(throwOn.has(acc))throw Error(`OS rejected ${acc}`)
   if(reject.has(acc)||registered.has(acc))return false
   registered.set(acc,cb)
   return true
  },
  unregister(acc){
   registered.delete(acc)
  },
  isRegistered(acc){
   return registered.has(acc)
  }
 }
}

test('ShortcutManager handles happy path, show<->stop swap, OS conflict rollback on apply & reset, and blockedAccelerators',()=>{
 const dir=makeTempDir('skydesk-shortcuts-')
 try{
  const reject=new Set()
  const mockGs=makeMockGlobalShortcut({reject})
  let showHits=0,stopHits=0
  const mgr=createShortcutManager({
   userDataDir:dir,
   globalShortcut:mockGs,
   onShow:()=>{showHits++},
   onStop:()=>{stopHits++}
  })

  // Initial init registers defaults
  const initRes=mgr.init()
  assert.equal(initRes.show,true)
  assert.equal(initRes.stop,true)
  assert.equal(mockGs.isRegistered('Control+Space'),true)
  assert.equal(mockGs.isRegistered('Control+Shift+Space'),true)
  assert.deepEqual(mgr.getBlockedAccelerators(),['Control+Shift+Space'])

  // Trigger callbacks verify active handlers
  mockGs.registered.get('Control+Space')()
  mockGs.registered.get('Control+Shift+Space')()
  assert.equal(showHits,1)
  assert.equal(stopHits,1)

  // Happy path change & persistence
  const changed=mgr.apply({show:'Alt+Space',stop:'Alt+Shift+S'})
  assert.equal(changed.ok,true)
  assert.equal(changed.showAccelerator,'Alt+Space')
  assert.equal(changed.stopAccelerator,'Alt+Shift+S')
  assert.equal(mockGs.isRegistered('Alt+Space'),true)
  assert.equal(mockGs.isRegistered('Alt+Shift+S'),true)
  assert.equal(mockGs.isRegistered('Control+Space'),false)
  assert.equal(loadSettings(dir).shortcutShow,'Alt+Space')
  assert.equal(loadSettings(dir).shortcutStop,'Alt+Shift+S')
  assert.deepEqual(mgr.getBlockedAccelerators(),['Alt+Shift+S'])

  // Swap show <-> stop without self-collision
  const swapped=mgr.apply({show:'Alt+Shift+S',stop:'Alt+Space'})
  assert.equal(swapped.ok,true)
  assert.equal(mockGs.isRegistered('Alt+Shift+S'),true)
  assert.equal(mockGs.isRegistered('Alt+Space'),true)
  assert.deepEqual(mgr.getBlockedAccelerators(),['Alt+Space'])

  // OS conflict on stop rolls back so prior working bindings remain active and settings are NOT overwritten
  reject.add('Control+Alt+K')
  const conflict=mgr.apply({show:'Alt+F9',stop:'Control+Alt+K'})
  assert.equal(conflict.ok,false)
  assert.equal(conflict.reverted,true)
  assert.equal(mockGs.isRegistered('Alt+F9'),false)
  assert.equal(mockGs.isRegistered('Alt+Shift+S'),true)
  assert.equal(mockGs.isRegistered('Alt+Space'),true)
  assert.equal(loadSettings(dir).shortcutShow,'Alt+Shift+S')
  assert.equal(loadSettings(dir).shortcutStop,'Alt+Space')
  assert.deepEqual(mgr.getBlockedAccelerators(),['Alt+Space'])

  // OS conflict during reset() also rolls back cleanly without losing working bindings
  reject.add('Control+Space')
  const conflictReset=mgr.reset()
  assert.equal(conflictReset.ok,false)
  assert.equal(conflictReset.reverted,true)
  assert.equal(mockGs.isRegistered('Alt+Shift+S'),true)
  assert.equal(mockGs.isRegistered('Alt+Space'),true)
  assert.equal(loadSettings(dir).shortcutShow,'Alt+Shift+S')

  // Clear conflict and reset succeeds
  reject.clear()
  const okReset=mgr.reset()
  assert.equal(okReset.ok,true)
  assert.equal(mockGs.isRegistered('Control+Space'),true)
  assert.equal(mockGs.isRegistered('Control+Shift+Space'),true)
  assert.deepEqual(mgr.getBlockedAccelerators(),['Control+Shift+Space'])
 }finally{
  fs.rmSync(dir,{recursive:true,force:true})
 }
})

test('updateSettings({}, patch) and saveSettings({}, patch) never swap args when Electron userData is used',()=>{
 const Module=require('node:module')
 const origLoad=Module._load
 const settingsPath=require.resolve('./settings.cjs')
 const origCached=require.cache[settingsPath]
 const dir=makeTempDir('skydesk-empty-opts-')
 try{
  delete require.cache[settingsPath]
  Module._load=function(req){
   if(req==='electron')return {app:{getPath:name=>name==='userData'?dir:dir}}
   return origLoad.apply(this,arguments)
  }
  const s=require('./settings.cjs')
  const r1=s.updateSettings({},{stay:true,autoAct:false})
  assert.equal(r1.ok,true)
  assert.equal(r1.settings.stay,true)
  assert.equal(r1.settings.autoAct,false)
  assert.equal(s.loadSettings({}).stay,true)
  assert.equal(s.loadSettings({}).autoAct,false)

  const r2=s.saveSettings({},{wakePhrase:'Jarvis',shortcutShow:'Control+Alt+K'})
  assert.equal(r2.wakePhrase,'Jarvis')
  assert.equal(r2.shortcutShow,'Control+Alt+K')
  assert.equal(s.loadSettings({}).wakePhrase,'Jarvis')
  assert.equal(s.loadSettings({}).shortcutShow,'Control+Alt+K')

  const r3=s.updateSettings({stay:false},{})
  assert.equal(r3.ok,true)
  assert.equal(r3.settings.stay,false)
 }finally{
  Module._load=origLoad
  if(origCached)require.cache[settingsPath]=origCached
  else delete require.cache[settingsPath]
  fs.rmSync(dir,{recursive:true,force:true})
 }
})
