const $=id=>document.getElementById(id)
const form=document.querySelector('form'), note=document.querySelector('output')
const log=[]
let source='',reviewTimer,lastTrigger=null,conversation=false,speaking=false
let idle,version=0,busy=false,rec,limit
let liveActive=false,liveState=null,userTranscript='',modelTranscript='',liveSources=[],liveWarning='',lastLiveChunk=''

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
let wakePausedSent=false
function syncWakePause(){
 const wantPaused=Boolean(rec||speaking)
 if(wantPaused===wakePausedSent)return
 wakePausedSent=wantPaused
 desk.setWakePaused?.(wantPaused)
}
function sanitizeWakePhraseClient(raw){
 if(typeof raw!=='string')return {valid:false,error:'Wake phrase must be text.'}
 if(/[\u0000-\u001F\u007F]/.test(raw))return {valid:false,error:'Wake phrase contains invalid characters.'}
 const phrase=raw.trim().replace(/\s+/g,' ')
 if(phrase.length<2||phrase.length>48)return {valid:false,error:'Wake phrase must be 2 to 48 characters.'}
 if(!/[\p{L}\p{N}]/u.test(phrase))return {valid:false,error:'Wake phrase must include a letter or number.'}
 return {valid:true,phrase}
}
function setWakeStatus(text,isError=false){
 const el=$('wakeStatus')
 if(!el)return
 el.textContent=text||''
 if(isError)el.setAttribute('data-state','error')
 else el.removeAttribute('data-state')
 if($('wakePhrase'))$('wakePhrase').setAttribute('aria-invalid',isError?'true':'false')
}
const SHORTCUT_MOD_ORDER=['Control','Alt','Shift','Super']
const SHORTCUT_MOD_ALIASES=new Map([
 ['ctrl','Control'],['control','Control'],['cmdorctrl','Control'],['commandorcontrol','Control'],
 ['alt','Alt'],['option','Alt'],
 ['shift','Shift'],
 ['win','Super'],['windows','Super'],['meta','Super'],['super','Super'],['cmd','Super'],['command','Super']
])
const SHORTCUT_KEY_ALIASES=new Map([
 ['enter','Enter'],['return','Enter'],['esc','Escape'],['escape','Escape'],
 ['tab','Tab'],['backspace','Backspace'],['del','Delete'],['delete','Delete'],
 ['ins','Insert'],['insert','Insert'],['space','Space'],['spacebar','Space'],
 ['up','Up'],['arrowup','Up'],['down','Down'],['arrowdown','Down'],
 ['left','Left'],['arrowleft','Left'],['right','Right'],['arrowright','Right'],
 ['home','Home'],['end','End'],['pgup','PageUp'],['pageup','PageUp'],
 ['pgdn','PageDown'],['pagedown','PageDown'],['prtsc','PrintScreen'],
 ['printsc','PrintScreen'],['printscreen','PrintScreen'],['pause','Pause'],
 ['capslock','CapsLock'],['plus','Plus'],['+','Plus'],['=','Equal'],
 ['equal','Equal'],['-','Minus'],['minus','Minus'],
 ['[','['],[']',']'],['\\','\\'],[';',';'],["'","'"],[',',','],['.','.'],['/','/'],['`','`']
])
function formatShortcutDisplay(accel){
 if(typeof accel!=='string'||!accel.trim())return ''
 return accel.split('+').map(part=>{
  const p=part.trim()
  if(/^(control|ctrl|cmdorctrl|commandorcontrol)$/i.test(p))return 'Ctrl'
  if(/^(super|win|windows|meta|cmd|command)$/i.test(p))return 'Win'
  if(/^plus$/i.test(p))return '+'
  if(/^equal$/i.test(p))return '='
  if(/^minus$/i.test(p))return '-'
  return p
 }).join('+')
}
function splitShortcutTokens(raw){
 let str=String(raw||'').trim()
 if(!str)return null
 let trailingPlus=false
 if(str==='+')return ['+']
 if(/\+\s*\+$/.test(str)){trailingPlus=true;str=str.replace(/\+\s*\+$/,'')}
 const parts=str.split('+').map(t=>t.trim())
 if(parts.some(p=>!p.length))return null
 if(trailingPlus)parts.push('+')
 return parts
}
function validateShortcutInput(raw){
 if(typeof raw!=='string'||!raw.trim())return {valid:false,error:'Shortcut is required.'}
 if(/[\u0000-\u001F\u007F]/.test(raw))return {valid:false,error:'Shortcut contains invalid characters.'}
 const tokens=splitShortcutTokens(raw)
 if(!tokens||!tokens.length)return {valid:false,error:'Invalid shortcut syntax.'}
 const mods=new Set()
 let primary=''
 for(const tok of tokens){
  const mod=SHORTCUT_MOD_ALIASES.get(tok.toLowerCase())
  if(mod){
   if(mods.has(mod))return {valid:false,error:`Duplicate modifier "${mod}" in shortcut.`}
   mods.add(mod)
   continue
  }
  const lower=tok.toLowerCase()
  let key=SHORTCUT_KEY_ALIASES.get(lower)||''
  if(!key&&/^[a-z]$/i.test(tok))key=tok.toUpperCase()
  else if(!key&&/^[0-9]$/.test(tok))key=tok
  else if(!key){
   const fn=/^f([1-9]|1[0-9]|2[0-4])$/i.exec(tok)
   if(fn)key=`F${fn[1]}`
  }
  if(!key)return {valid:false,error:`Unsupported key "${tok}" in shortcut.`}
  if(primary)return {valid:false,error:'Shortcut can only have one primary key.'}
  primary=key
 }
 if(!primary)return {valid:false,error:'Shortcut must include a primary key (e.g. Control+Space).'}
 const isFn=/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(primary)
 if(mods.size===0&&!isFn)return {valid:false,error:'Shortcut must include a modifier key (Ctrl, Alt, Shift, Win) or function key.'}
 const accelerator=[...SHORTCUT_MOD_ORDER.filter(m=>mods.has(m)),primary].join('+')
 if(accelerator==='Control+Alt+Delete')return {valid:false,error:'Control+Alt+Delete is reserved by Windows.'}
 return {valid:true,accelerator,label:formatShortcutDisplay(accelerator)}
}
function validateShortcutPairClient(showRaw,stopRaw){
 const s1=validateShortcutInput(showRaw)
 if(!s1.valid)return {valid:false,error:`Open shortcut invalid: ${s1.error}`}
 const s2=validateShortcutInput(stopRaw)
 if(!s2.valid)return {valid:false,error:`Stop shortcut invalid: ${s2.error}`}
 if(s1.accelerator===s2.accelerator)return {valid:false,error:'Open and Stop shortcuts must be different.'}
 return {valid:true,show:s1.accelerator,stop:s2.accelerator,showKey:s1.label,stopKey:s2.label}
}
const activeShortcuts={
 show:true,
 stop:true,
 showAccelerator:localStorage.getItem('shortcutShow')||'Control+Space',
 stopAccelerator:localStorage.getItem('shortcutStop')||'Control+Shift+Space',
 showKey:localStorage.getItem('shortcutShowKey')||'',
 stopKey:localStorage.getItem('shortcutStopKey')||''
}
function applyShortcutsPayload(keys,persist=false){
 if(!keys||typeof keys!=='object')return
 if(typeof keys.showAccelerator==='string'&&keys.showAccelerator)activeShortcuts.showAccelerator=keys.showAccelerator
 if(typeof keys.stopAccelerator==='string'&&keys.stopAccelerator)activeShortcuts.stopAccelerator=keys.stopAccelerator
 if(typeof keys.showKey==='string'&&keys.showKey)activeShortcuts.showKey=keys.showKey
 else activeShortcuts.showKey=formatShortcutDisplay(activeShortcuts.showAccelerator)
 if(typeof keys.stopKey==='string'&&keys.stopKey)activeShortcuts.stopKey=keys.stopKey
 else activeShortcuts.stopKey=formatShortcutDisplay(activeShortcuts.stopAccelerator)
 if(typeof keys.show==='boolean')activeShortcuts.show=keys.show
 if(typeof keys.stop==='boolean')activeShortcuts.stop=keys.stop
 const showLabel=activeShortcuts.showKey||formatShortcutDisplay(activeShortcuts.showAccelerator)||'Ctrl+Space'
 const stopLabel=activeShortcuts.stopKey||formatShortcutDisplay(activeShortcuts.stopAccelerator)||'Ctrl+Shift+Space'
 $('shortcuts').textContent=(activeShortcuts.show?`${showLabel} to show`:'Show shortcut unavailable')+' · '+(activeShortcuts.stop?`${stopLabel} to stop`:'Stop shortcut unavailable. Use the square button.')
 if($('shortcutShow')&&activeShortcuts.showAccelerator&&document.activeElement!==$('shortcutShow'))$('shortcutShow').value=activeShortcuts.showAccelerator
 if($('shortcutStop')&&activeShortcuts.stopAccelerator&&document.activeElement!==$('shortcutStop'))$('shortcutStop').value=activeShortcuts.stopAccelerator
 if(persist){
  localStorage.setItem('shortcutShow',activeShortcuts.showAccelerator)
  localStorage.setItem('shortcutStop',activeShortcuts.stopAccelerator)
  localStorage.setItem('shortcutShowKey',showLabel)
  localStorage.setItem('shortcutStopKey',stopLabel)
 }
}
function showShortcutFeedback({error='',msg=''}={}){
 const errEl=$('shortcutError')
 const msgEl=$('shortcutMsg')
 if(errEl){
  errEl.textContent=error
  errEl.hidden=!error
 }
 if(msgEl){
  msgEl.textContent=error?'':msg
  msgEl.hidden=Boolean(error)||!msg
 }
 if($('shortcutShow'))$('shortcutShow').setAttribute('aria-invalid',error?'true':'false')
 if($('shortcutStop'))$('shortcutStop').setAttribute('aria-invalid',error?'true':'false')
}
async function saveShortcuts(){
 const pair=validateShortcutPairClient($('shortcutShow')?.value,$('shortcutStop')?.value)
 if(!pair.valid){
  applyShortcutsPayload(activeShortcuts,false)
  showShortcutFeedback({error:pair.error})
  return
 }
 if(typeof desk.setShortcuts==='function'){
  try{
   const res=await desk.setShortcuts({show:pair.show,stop:pair.stop})
   if(res&&res.ok===false){
    applyShortcutsPayload({
     show:typeof res.show==='boolean'?res.show:activeShortcuts.show,
     stop:typeof res.stop==='boolean'?res.stop:activeShortcuts.stop,
     showAccelerator:res.showAccelerator||activeShortcuts.showAccelerator,
     stopAccelerator:res.stopAccelerator||activeShortcuts.stopAccelerator,
     showKey:res.showKey,
     stopKey:res.stopKey
    },false)
    showShortcutFeedback({error:res.error||'Could not update shortcuts.'})
    return
   }
   applyShortcutsPayload(res||{show:true,stop:true,showAccelerator:pair.show,stopAccelerator:pair.stop,showKey:pair.showKey,stopKey:pair.stopKey},true)
   showShortcutFeedback({msg:'Shortcuts updated.'})
   return
  }catch{
   applyShortcutsPayload(activeShortcuts,false)
   showShortcutFeedback({error:'Could not update shortcuts.'})
   return
  }
 }
 applyShortcutsPayload({show:true,stop:true,showAccelerator:pair.show,stopAccelerator:pair.stop,showKey:pair.showKey,stopKey:pair.stopKey},true)
 showShortcutFeedback({msg:'Shortcuts updated.'})
}
async function resetShortcuts(){
 if(typeof desk.resetShortcuts==='function'){
  try{
   const res=await desk.resetShortcuts()
   if(res&&res.ok===false){
    applyShortcutsPayload({
     show:typeof res.show==='boolean'?res.show:activeShortcuts.show,
     stop:typeof res.stop==='boolean'?res.stop:activeShortcuts.stop,
     showAccelerator:res.showAccelerator||activeShortcuts.showAccelerator,
     stopAccelerator:res.stopAccelerator||activeShortcuts.stopAccelerator,
     showKey:res.showKey,
     stopKey:res.stopKey
    },false)
    showShortcutFeedback({error:res.error||'Could not reset shortcuts.'})
    return
   }
   applyShortcutsPayload(res||{show:true,stop:true,showAccelerator:'Control+Space',stopAccelerator:'Control+Shift+Space',showKey:'Ctrl+Space',stopKey:'Ctrl+Shift+Space'},true)
   showShortcutFeedback({msg:'Shortcuts reset to defaults.'})
   return
  }catch{
   showShortcutFeedback({error:'Could not reset shortcuts.'})
   return
  }
 }
 applyShortcutsPayload({show:true,stop:true,showAccelerator:'Control+Space',stopAccelerator:'Control+Shift+Space',showKey:'Ctrl+Space',stopKey:'Ctrl+Shift+Space'},true)
 showShortcutFeedback({msg:'Shortcuts reset to defaults.'})
}
function applySettingsSync(s){
 if(!s||typeof s!=='object')return
 const boolMap=[
  ['pin','stay'],
  ['duplex','duplex'],
  ['autoScreen','autoScreen'],
  ['autoAct','autoAct'],
  ['automatic','automatic'],
  ['conversation','conversation'],
  ['web','web'],
  ['wakeWord','wakeWordEnabled']
 ]
 for(const [elId,keyName] of boolMap){
  if(typeof s[keyName]==='boolean'){
   if($(elId))$(elId).checked=s[keyName]
   localStorage.setItem(keyName,String(s[keyName]))
  }
 }
 if(typeof s.wakePhrase==='string'&&s.wakePhrase.trim()){
  if($('wakePhrase')&&document.activeElement!==$('wakePhrase'))$('wakePhrase').value=s.wakePhrase
  localStorage.setItem('wakePhrase',s.wakePhrase)
  setWakeStatus('')
 }
 if(typeof s.shortcutShow==='string'||typeof s.shortcutStop==='string'){
  applyShortcutsPayload({
   showAccelerator:typeof s.shortcutShow==='string'?s.shortcutShow:activeShortcuts.showAccelerator,
   stopAccelerator:typeof s.shortcutStop==='string'?s.shortcutStop:activeShortcuts.stopAccelerator
  },true)
 }
 resetIdle()
}

$('monitor').onclick=()=>desk.monitor()
$('pin').checked=localStorage.getItem('stay')==='true'
$('pin').onchange=()=>{
 const v=Boolean($('pin').checked)
 localStorage.setItem('stay',String(v))
 resetIdle()
 desk.updateSettings?.({stay:v})
}
$('duplex').checked=localStorage.getItem('duplex')!=='false'
$('duplex').onchange=()=>{
 const v=Boolean($('duplex').checked)
 localStorage.setItem('duplex',String(v))
 desk.updateSettings?.({duplex:v})
}
if($('autoScreen')){
 $('autoScreen').checked=localStorage.getItem('autoScreen')!=='false'
 $('autoScreen').onchange=()=>{
  const v=Boolean($('autoScreen').checked)
  localStorage.setItem('autoScreen',String(v))
  desk.updateSettings?.({autoScreen:v})
 }
}
if($('autoAct')){
 $('autoAct').checked=localStorage.getItem('autoAct')!=='false'
 $('autoAct').onchange=()=>{
  const enabled=Boolean($('autoAct').checked)
  localStorage.setItem('autoAct',String(enabled))
  desk.setAutoAct?.(enabled)
  desk.updateSettings?.({autoAct:enabled})
 }
}
$('automatic').checked=localStorage.getItem('automatic')==='true'
$('automatic').onchange=()=>{
 const v=Boolean($('automatic').checked)
 localStorage.setItem('automatic',String(v))
 desk.updateSettings?.({automatic:v})
}
$('conversation').checked=localStorage.getItem('conversation')==='true'
$('conversation').onchange=()=>{
 const v=Boolean($('conversation').checked)
 localStorage.setItem('conversation',String(v))
 desk.updateSettings?.({conversation:v})
}
$('web').checked=localStorage.getItem('web')==='true'
$('web').onchange=()=>{
 const v=Boolean($('web').checked)
 localStorage.setItem('web',String(v))
 desk.updateSettings?.({web:v})
}
if($('wakeWord')){
 $('wakeWord').checked=localStorage.getItem('wakeWordEnabled')!=='false'
 $('wakeWord').onchange=()=>{
  const v=Boolean($('wakeWord').checked)
  localStorage.setItem('wakeWordEnabled',String(v))
  setWakeStatus(v?'':'Wake word off')
  desk.updateSettings?.({wakeWordEnabled:v})
 }
}
async function saveWakePhrase(){
 const el=$('wakePhrase')
 if(!el)return
 const check=sanitizeWakePhraseClient(el.value)
 if(!check.valid){
  setWakeStatus(check.error,true)
  return
 }
 el.value=check.phrase
 localStorage.setItem('wakePhrase',check.phrase)
 setWakeStatus(`Wake phrase: "${check.phrase}"`)
 if(typeof desk.updateSettings==='function'){
  try{
   const res=await desk.updateSettings({wakePhrase:check.phrase})
   if(res&&res.ok===false)setWakeStatus(res.error||'Could not update wake phrase.',true)
  }catch{
   setWakeStatus('Could not update wake phrase.',true)
  }
 }
}
if($('wakePhrase')){
 $('wakePhrase').value=localStorage.getItem('wakePhrase')||'SkyDesk'
 $('wakePhrase').setAttribute('aria-invalid','false')
 $('wakePhrase').oninput=()=>{if($('wakePhrase').getAttribute('aria-invalid')==='true')setWakeStatus('')}
 $('wakePhrase').onchange=saveWakePhrase
 $('wakePhrase').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();saveWakePhrase()}}
}
function eventToShortcutAccelerator(e){
 if(!e||e.key==='Tab'||e.key==='Enter'||e.key==='Escape'||e.key==='Backspace'||e.key==='Delete')return ''
 if(['Control','Shift','Alt','Meta','OS','CapsLock'].includes(e.key))return ''
 const mods=[]
 if(e.ctrlKey)mods.push('Control')
 if(e.altKey)mods.push('Alt')
 if(e.shiftKey)mods.push('Shift')
 if(e.metaKey)mods.push('Super')
 let key=''
 if(e.code==='Space'||e.key===' ')key='Space'
 else if(/^Key([A-Z])$/.test(e.code||''))key=e.code.slice(3)
 else if(/^Digit([0-9])$/.test(e.code||''))key=e.code.slice(5)
 else if(/^F([1-9]|1[0-9]|2[0-4])$/.test(e.key||''))key=e.key
 else if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key))key=e.key.replace('Arrow','')
 else if(['Home','End','PageUp','PageDown','Insert','PrintScreen','Pause'].includes(e.key))key=e.key
 else if(typeof e.key==='string'&&e.key.length===1)key=e.key.toUpperCase()
 if(!key)return ''
 const isFn=/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(key)
 if(!mods.length&&!isFn)return ''
 const accel=[...mods,key].join('+')
 return validateShortcutInput(accel).valid?validateShortcutInput(accel).accelerator:''
}
if($('shortcutSave'))$('shortcutSave').onclick=saveShortcuts
if($('shortcutReset'))$('shortcutReset').onclick=resetShortcuts
for(const id of ['shortcutShow','shortcutStop']){
 $(id)?.addEventListener('focus',e=>{
  e.target.select?.()
 })
 $(id)?.addEventListener('input',()=>showShortcutFeedback({}))
 $(id)?.addEventListener('keydown',e=>{
  if(e.key==='Enter'){e.preventDefault();saveShortcuts();return}
  if(e.key==='Escape'){
   e.preventDefault()
   e.stopPropagation()
   applyShortcutsPayload(activeShortcuts,false)
   showShortcutFeedback({msg:'Edit cancelled.'})
   e.target.blur()
   return
  }
  const captured=eventToShortcutAccelerator(e)
  if(captured){
   e.preventDefault()
   e.stopPropagation()
   $(id).value=captured
   showShortcutFeedback({msg:`Captured ${formatShortcutDisplay(captured)} — click Save shortcuts (or press Enter).`})
  }
 })
}
applyShortcutsPayload(activeShortcuts,false)
for(const id of ['prompt','secret','wakePhrase','shortcutShow','shortcutStop','gear','settings']){
 $(id)?.addEventListener('pointerdown',()=>{
  desk.focusBar?.()
 })
}
for(const id of ['prompt','secret','wakePhrase','shortcutShow','shortcutStop']){
 $(id)?.addEventListener('focus',()=>{
  desk.focusBar?.()
 })
}
desk.on('settings-sync',applySettingsSync)
desk.on('shortcuts',keys=>{
 applyShortcutsPayload(keys,Boolean(keys&&(typeof keys.showAccelerator==='string'||typeof keys.stopAccelerator==='string')))
})
desk.on('wake-status',st=>{
 if(!st||typeof st!=='object')return
 if(st.state==='listening')setWakeStatus(`Listening for "${st.phrase||$('wakePhrase')?.value||'SkyDesk'}"`)
 else if(st.state==='paused')setWakeStatus('Wake listener paused while voice is active')
 else if(st.state==='disabled')setWakeStatus('Wake word off')
 else if(st.state==='unavailable')setWakeStatus(st.reason||'Wake listener unavailable.',true)
 else if(st.state==='starting')setWakeStatus('Starting wake listener…')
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
 lastLiveChunk=''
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
 lastLiveChunk=''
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
 syncWakePause()
}
let reconnectTimer=null
function cancel(){
 clearTimeout(reconnectTimer)
 reconnectTimer=null
 version++
 conversation=speaking=false
 clearTimeout(reviewTimer)
 $('review').hidden=$('picker').hidden=true
 syncPanelsAria()
 teardownLive(true)
 release(true)
 working(false)
 speechSynthesis.cancel()
 syncWakePause()
 message('')
}
desk.on('stop',cancel)
desk.on('task-progress',state=>{
 if(liveActive||!state)return
 if(state.phase==='executing')message('Executing '+String(state.action||'action').replaceAll('_',' ')+' (step '+(state.actions+1)+').')
 else if(state.phase==='observing')message('Inspecting screen'+(state.actions?' after '+state.actions+' action(s)':'')+'.')
})
desk.on('expand',()=>{compact(false);$('prompt').focus()})
desk.on('live-event',ev=>{
 if(!liveActive||!ev)return
 if(ev.type==='audio'){playLivePcm24k(ev.data);return}
 if(ev.type==='interrupted'){clearPlaybackQueue();return}
 if(ev.type==='input-transcript'){if(ev.text){userTranscript+=ev.text;renderLiveOutput()}return}
 if(ev.type==='output-transcript'){
  if(ev.text){
   if(lastLiveChunk==='status'&&modelTranscript&&!/\s$/.test(modelTranscript))modelTranscript+='\n\n'
   modelTranscript+=ev.text
   lastLiveChunk='transcript'
   renderLiveOutput()
  }
  return
 }
 if(ev.type==='status'){
  if(ev.text){
   modelTranscript=modelTranscript?modelTranscript+'\n\n'+ev.text:ev.text
   lastLiveChunk='status'
   renderLiveOutput()
  }
  return
 }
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
  if(liveState)liveState.goAway=true
  liveWarning='Live session ending soon'+(ev.timeLeft?' ('+ev.timeLeft+')':'')+' — tap mic to reconnect.'
  renderLiveOutput()
  return
 }
 if(ev.type==='error'||ev.type==='closed'){
  commitLiveTurn()
  const msg=ev.message||(ev.type==='error'?'Live voice connection failed.':'Live voice ended.')
  const reconnect=(ev.type==='error'||liveState?.goAway)&&!liveState?.reconnectAttempt&&$('review').hidden&&!/key|quota|permission|unauthoriz|403|401/i.test(msg)
  const reconnectSource=source
  const reconnectMode=Boolean(liveState?.autoAct)
  teardownLive(false)
  working(false)
  message(reconnect?msg+' Reconnecting once; previous actions will not be replayed.':msg)
  if(reconnect){
   const guard=version
   clearTimeout(reconnectTimer)
   reconnectTimer=setTimeout(()=>{
    reconnectTimer=null
    if(guard!==version||liveActive||source!==reconnectSource)return
    startDuplexLive({autoAct:reconnectMode,reconnectAttempt:true})
   },1000)
  }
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
   syncWakePause()
   setActionRunning(true)
   reply.onend=reply.onerror=e=>{
    if(id!==version)return
    speaking=false
    syncWakePause()
    working(false)
    if(e.type==='end'&&conversation&&!answer.startsWith('Gemini returned')&&!answer.includes('Settings')&&!answer.startsWith('Could not')&&!answer.startsWith('Screen request stopped'))$('voice').click()
   }
   try{speechSynthesis.speak(reply)}
   catch{speaking=false;syncWakePause();working(false)}
  }
 }catch{if(id===version)message('Request failed.')}
 finally{if(id===version&&$('review').hidden){working(false);syncWakePause()}}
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
async function startDuplexLive({autoScreen=false,autoAct=false,forceScreen=false,reconnectAttempt=false}={}){
 clearTimeout(reconnectTimer)
 reconnectTimer=null
 const id=++version
 speaking=false
 speechSynthesis.cancel()
 syncWakePause()
 working(true)
 $('settings').hidden=$('past').hidden=$('picker').hidden=true
 syncPanelsAria()
 message(source||forceScreen?'Connecting live voice + screen…':'Connecting live voice…')
 let stream,captureCtx,playCtx
 try{
  playCtx=new AudioContext({sampleRate:24000})
  await playCtx.resume().catch(()=>{})
  stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true}})
  if(id!==version){stream.getTracks().forEach(t=>t.stop());try{playCtx.close()}catch{};return false}
  let autoAttached=false
  if((forceScreen||(!source&&autoScreen))&&typeof desk.windows==='function'){
   try{
    const list=await desk.windows()
    if(id!==version){stream.getTracks().forEach(t=>t.stop());try{playCtx.close()}catch{};return false}
    const primary=(list||[]).find(item=>item.type==='screen'||String(item.id||'').startsWith('screen:'))
    if(primary){
     source=primary.id
     autoAttached=true
     $('sharing').textContent='Sharing · '+primary.name+'  ×'
     $('sharing').hidden=false
    }
   }catch{}
  }
  const res=await desk.liveStart({search:$('web').checked,source,autoAct:Boolean(autoAct)})
  if(id!==version){stream.getTracks().forEach(t=>t.stop());try{playCtx.close()}catch{};if(res?.ok)desk.liveStop?.();return false}
  if(!res?.ok){
   if(autoAttached&&!forceScreen){source='';$('sharing').hidden=true}
   stream.getTracks().forEach(t=>t.stop())
   try{playCtx.close()}catch{}
   working(false)
   message(res?.error||'Could not start live voice.')
   if(forceScreen){wakePausedSent=false;desk.setWakePaused?.(false)}
   return false
  }
  captureCtx=new AudioContext({sampleRate:16000})
  await captureCtx.resume().catch(()=>{})
  if(id!==version){stream.getTracks().forEach(t=>t.stop());try{captureCtx.close()}catch{};try{playCtx.close()}catch{};desk.liveStop?.();return false}
  const srcNode=captureCtx.createMediaStreamSource(stream)
  const silentGain=captureCtx.createGain()
  silentGain.gain.value=0
  silentGain.connect(captureCtx.destination)
  liveState={reconnectAttempt,autoAct,captureCtx,stream,workletNode:null,processorNode:null,silentGain,playCtx,nextPlayTime:0,activeSources:new Set()}
  liveActive=true
  working(true)
  userTranscript=''
  modelTranscript=''
  liveSources=[]
  liveWarning=''
  const canWorklet=Boolean(captureCtx.audioWorklet)&&(window.location.protocol!=='file:'||navigator.userAgent.includes('Electron'))
  if(canWorklet){
   await captureCtx.audioWorklet.addModule('audio-worklet.js')
   if(id!==version||!liveActive){teardownLive(true);working(false);return false}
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
  return true
 }catch(err){
  stream?.getTracks().forEach(t=>t.stop())
  try{captureCtx?.close()}catch{}
  try{playCtx?.close()}catch{}
  if(id===version){
   teardownLive(true)
   working(false)
   const msg=err?.name==='NotAllowedError'?'Microphone permission denied.':err?.name==='NotFoundError'?'No microphone detected.':'Could not start live voice.'
   message(msg)
   if(forceScreen){wakePausedSent=false;desk.setWakePaused?.(false)}
  }
  return false
 }
}
desk.on('wake-triggered',async()=>{
 if(liveActive)return
 clearTimeout(reviewTimer)
 reviewTimer=0
 if(!$('review').hidden){
  $('review').hidden=true
  desk.clearReview?.()
 }
 if(rec)release(true)
 if(speaking){
  speaking=false
  speechSynthesis.cancel()
 }
 syncWakePause()
 compact(false)
 clearTimeout(idle)
 $('prompt')?.focus()
 await startDuplexLive({forceScreen:true,autoAct:true})
})
$('voice').onclick=async()=>{
 if(liveActive){cancel();return}
 if(rec){if(rec.media.state==='recording')rec.media.stop();return}
 if(busy)return
 const useDuplex=Boolean($('duplex')?.checked)&&typeof desk.liveStart==='function'
 if(useDuplex){
  await startDuplexLive({autoScreen:Boolean($('autoScreen')?.checked),autoAct:Boolean($('autoAct')?.checked)})
  return
 }
 conversation=$('conversation').checked
 speaking=false
 const id=++version
 working(true)
 speechSynthesis.cancel()
 let stream
 try{
  desk.setWakePaused?.(true)
  wakePausedSent=true
  stream=await navigator.mediaDevices.getUserMedia({audio:true})
  if(id!==version){stream.getTracks().forEach(t=>t.stop());syncWakePause();return}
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
 }finally{
  if(!rec&&!speaking){wakePausedSent=false;desk.setWakePaused?.(false)}
 }
}
renderLog()
resetIdle()
