function place(area,w,h){
 const width=Math.max(1,Math.min(area.width,w))
 const height=Math.max(1,Math.min(area.height,h))
 return {width,height,x:area.x+Math.floor((area.width-width)/2),y:area.y+Math.min(12,area.height-height)}
}
function clampBounds(area,x,y,w,h){
 const width=Math.max(1,Math.min(area.width,w))
 const height=Math.max(1,Math.min(area.height,h))
 const cx=Math.max(area.x,Math.min(area.x+area.width-width,Math.round(x)))
 const cy=Math.max(area.y,Math.min(area.y+area.height-height,Math.round(y)))
 return {width,height,x:cx,y:cy}
}
function intent(input){
 if(typeof input!=='string') return 'ask'
 const text=input.trim().toLowerCase().replace(/\s+/g,' ').replace(/[.!?]+$/,'')
 if(/^(?:please )?demo(?: the)? cursor$/.test(text)) return 'demo'
 if(/^(?:please )?(?:open|launch) (?:google )?chrome$/.test(text)) return 'chrome'
 if(/^(?:please )?(?:open|launch) (?:microsoft )?paint$/.test(text)) return 'paint'
 if(/^(?:please )?(?:open|launch) (?:google )?sheets$/.test(text)) return 'sheets'
 if(/^(?:please )?(?:open|launch) notepad$/.test(text)) return 'notepad'
 if(/^(?:please )?(?:open|launch) (?:windows )?calculator$/.test(text)) return 'calculator'
 if(/^(?:please )?(?:open|launch) (?:file )?explorer$/.test(text)) return 'explorer'
 if(/^(?:please )?(?:open|launch) (?:windows )?task manager$/.test(text)) return 'task-manager'
 if(/^(?:please )?(?:open|launch) (?:windows |computer |system )?settings$/.test(text)) return 'settings'
 if(/^(?:please )?(?:open|launch) display settings$/.test(text)) return 'display-settings'
 if(/^(?:please )?(?:open|launch) sound settings$/.test(text)) return 'sound-settings'
 if(/^(?:please )?(?:open|launch) (?:wi-?fi|network) settings$/.test(text)) return 'wifi-settings'
 if(/^(?:please )?(?:open|launch) bluetooth settings$/.test(text)) return 'bluetooth-settings'
 if(/^(?:please )?(?:open|launch) (?:dark mode|theme|personalization) settings$/.test(text)) return 'theme-settings'
 return 'ask'
}

const DEFAULT_BLOCKED_ACCELERATORS=['Control+Shift+Space']

const MOD_ORDER=['ctrl','alt','shift','win']
const MOD_DISPLAY={ctrl:'Ctrl',alt:'Alt',shift:'Shift',win:'Win'}
const MOD_VKS={
 ctrl:{vk:0x11,extended:false},
 alt:{vk:0x12,extended:false},
 shift:{vk:0x10,extended:false},
 win:{vk:0x5B,extended:true}
}
const MOD_ALIASES=new Map([
 ['ctrl','ctrl'],
 ['control','ctrl'],
 ['cmdorctrl','ctrl'],
 ['commandorcontrol','ctrl'],
 ['alt','alt'],
 ['option','alt'],
 ['shift','shift'],
 ['win','win'],
 ['windows','win'],
 ['meta','win'],
 ['super','win'],
 ['cmd','win'],
 ['command','win'],
 ['lwin','win']
])

const NAMED_PRIMARY_KEYS=new Map([
 ['enter',{canonical:'enter',display:'Enter',vk:0x0D,extended:false}],
 ['return',{canonical:'enter',display:'Enter',vk:0x0D,extended:false}],
 ['esc',{canonical:'escape',display:'Escape',vk:0x1B,extended:false}],
 ['escape',{canonical:'escape',display:'Escape',vk:0x1B,extended:false}],
 ['tab',{canonical:'tab',display:'Tab',vk:0x09,extended:false}],
 ['backspace',{canonical:'backspace',display:'Backspace',vk:0x08,extended:false}],
 ['del',{canonical:'delete',display:'Delete',vk:0x2E,extended:true}],
 ['delete',{canonical:'delete',display:'Delete',vk:0x2E,extended:true}],
 ['ins',{canonical:'insert',display:'Insert',vk:0x2D,extended:true}],
 ['insert',{canonical:'insert',display:'Insert',vk:0x2D,extended:true}],
 ['space',{canonical:'space',display:'Space',vk:0x20,extended:false}],
 ['spacebar',{canonical:'space',display:'Space',vk:0x20,extended:false}],
 ['up',{canonical:'arrowup',display:'ArrowUp',modDisplay:'Up',vk:0x26,extended:true}],
 ['arrowup',{canonical:'arrowup',display:'ArrowUp',vk:0x26,extended:true}],
 ['down',{canonical:'arrowdown',display:'ArrowDown',modDisplay:'Down',vk:0x28,extended:true}],
 ['arrowdown',{canonical:'arrowdown',display:'ArrowDown',vk:0x28,extended:true}],
 ['left',{canonical:'arrowleft',display:'ArrowLeft',modDisplay:'Left',vk:0x25,extended:true}],
 ['arrowleft',{canonical:'arrowleft',display:'ArrowLeft',vk:0x25,extended:true}],
 ['right',{canonical:'arrowright',display:'ArrowRight',modDisplay:'Right',vk:0x27,extended:true}],
 ['arrowright',{canonical:'arrowright',display:'ArrowRight',vk:0x27,extended:true}],
 ['home',{canonical:'home',display:'Home',vk:0x24,extended:true}],
 ['end',{canonical:'end',display:'End',vk:0x23,extended:true}],
 ['pgup',{canonical:'pageup',display:'PageUp',vk:0x21,extended:true}],
 ['pageup',{canonical:'pageup',display:'PageUp',vk:0x21,extended:true}],
 ['pgdn',{canonical:'pagedown',display:'PageDown',vk:0x22,extended:true}],
 ['pagedown',{canonical:'pagedown',display:'PageDown',vk:0x22,extended:true}],
 ['prtsc',{canonical:'printscreen',display:'PrintScreen',vk:0x2C,extended:true}],
 ['printsc',{canonical:'printscreen',display:'PrintScreen',vk:0x2C,extended:true}],
 ['printscreen',{canonical:'printscreen',display:'PrintScreen',vk:0x2C,extended:true}],
 ['pause',{canonical:'pause',display:'Pause',vk:0x13,extended:false}],
 ['break',{canonical:'pause',display:'Pause',vk:0x13,extended:false}],
 ['capslock',{canonical:'capslock',display:'CapsLock',vk:0x14,extended:false}],
 ['apps',{canonical:'apps',display:'Apps',vk:0x5D,extended:true}],
 ['contextmenu',{canonical:'apps',display:'Apps',vk:0x5D,extended:true}],
 ['-',{canonical:'-',display:'-',vk:0xBD,extended:false}],
 ['minus',{canonical:'-',display:'-',vk:0xBD,extended:false}],
 ['=',{canonical:'=',display:'=',vk:0xBB,extended:false}],
 ['equal',{canonical:'=',display:'=',vk:0xBB,extended:false}],
 ['plus',{canonical:'=',display:'=',vk:0xBB,extended:false}],
 ['+',{canonical:'=',display:'=',vk:0xBB,extended:false}],
 ['[',{canonical:'[',display:'[',vk:0xDB,extended:false}],
 ['bracketleft',{canonical:'[',display:'[',vk:0xDB,extended:false}],
 [']',{canonical:']',display:']',vk:0xDD,extended:false}],
 ['bracketright',{canonical:']',display:']',vk:0xDD,extended:false}],
 ['\\',{canonical:'\\',display:'\\',vk:0xDC,extended:false}],
 ['backslash',{canonical:'\\',display:'\\',vk:0xDC,extended:false}],
 [';',{canonical:';',display:';',vk:0xBA,extended:false}],
 ['semicolon',{canonical:';',display:';',vk:0xBA,extended:false}],
 ["'",{canonical:"'",display:"'",vk:0xDE,extended:false}],
 ['quote',{canonical:"'",display:"'",vk:0xDE,extended:false}],
 [',',{canonical:',',display:',',vk:0xBC,extended:false}],
 ['comma',{canonical:',',display:',',vk:0xBC,extended:false}],
 ['.',{canonical:'.',display:'.',vk:0xBE,extended:false}],
 ['period',{canonical:'.',display:'.',vk:0xBE,extended:false}],
 ['/',{canonical:'/',display:'/',vk:0xBF,extended:false}],
 ['slash',{canonical:'/',display:'/',vk:0xBF,extended:false}],
 ['`',{canonical:'`',display:'`',vk:0xC0,extended:false}],
 ['backquote',{canonical:'`',display:'`',vk:0xC0,extended:false}],
 ['tilde',{canonical:'`',display:'`',vk:0xC0,extended:false}]
])

function splitKeyTokens(raw){
 let str=String(raw).trim()
 if(!str)return null
 let trailingPlus=false
 if(str==='+')return ['+']
 if(/\+\s*\+$/.test(str)){
  trailingPlus=true
  str=str.replace(/\+\s*\+$/,'')
 }
 const parts=str.split('+').map(t=>t.trim())
 if(parts.some(p=>p.length===0))return null
 if(trailingPlus)parts.push('+')
 return parts
}

function resolvePrimaryKey(token){
 const lower=token.toLowerCase()
 if(NAMED_PRIMARY_KEYS.has(lower))return NAMED_PRIMARY_KEYS.get(lower)
 if(/^[a-z]$/i.test(token)){
  const upper=token.toUpperCase()
  return {canonical:lower,display:upper,vk:upper.charCodeAt(0),extended:false}
 }
 if(/^[0-9]$/.test(token)){
  return {canonical:token,display:token,vk:token.charCodeAt(0),extended:false}
 }
 const fn=/^f([1-9]|1[0-9]|2[0-4])$/i.exec(token)
 if(fn){
  const num=Number(fn[1])
  return {canonical:`f${num}`,display:`F${num}`,vk:0x6F+num,extended:false}
 }
 return null
}

function parseChordInternal(raw){
 if(typeof raw!=='string')return null
 const trimmed=raw.trim()
 if(!trimmed||/[\u0000-\u001F\u007F]/.test(trimmed))return null
 const tokens=splitKeyTokens(trimmed)
 if(!tokens||!tokens.length)return null

 const mods=new Set()
 let primary=null
 for(const tok of tokens){
  const mod=MOD_ALIASES.get(tok.toLowerCase())
  if(mod){
   if(mods.has(mod))return null
   mods.add(mod)
   continue
  }
  const keyInfo=resolvePrimaryKey(tok)
  if(!keyInfo||primary)return null
  primary=keyInfo
 }

 // Allow standalone Win key
 if(!primary){
  if(mods.size===1&&mods.has('win')){
   return {
    canonical:'win',
    key:'Win',
    modifiers:['win'],
    primaryCanonical:'win',
    vks:[MOD_VKS.win],
    global:true
   }
  }
  return null
 }

 const orderedMods=MOD_ORDER.filter(m=>mods.has(m))
 const canonical=[...orderedMods,primary.canonical].join('+')
 const primaryDisplay=orderedMods.length&&primary.modDisplay?primary.modDisplay:primary.display
 const display=[...orderedMods.map(m=>MOD_DISPLAY[m]),primaryDisplay].join('+')
 const vks=[...orderedMods.map(m=>MOD_VKS[m]),{vk:primary.vk,extended:primary.extended}]
 const global=
  orderedMods.includes('win')||
  canonical==='alt+tab'||
  canonical==='alt+escape'||
  canonical==='ctrl+shift+escape'||
  canonical==='printscreen'

 return {
  canonical,
  key:display,
  modifiers:orderedMods,
  primaryCanonical:primary.canonical,
  vks,
  global
 }
}

function canonicalizeChord(raw){
 const parsed=parseChordInternal(raw)
 return parsed?parsed.canonical:''
}

function parseKeySpec(raw,{blockedAccelerators}={}){
 const parsed=parseChordInternal(raw)
 if(!parsed)return null
 if(parsed.canonical==='ctrl+alt+delete'){
  throw Error('Invalid key: Ctrl+Alt+Delete is reserved by Windows')
 }

 const blockList=blockedAccelerators===undefined
  ?DEFAULT_BLOCKED_ACCELERATORS
  :Array.isArray(blockedAccelerators)?blockedAccelerators:[]
 const blockedSet=new Set(blockList.map(canonicalizeChord).filter(Boolean))
 if(blockedSet.has(parsed.canonical)){
  throw Error('Invalid key: shortcut is reserved for emergency stop')
 }

 return {
  key:parsed.key,
  canonical:parsed.canonical,
  vks:parsed.vks.map(v=>({vk:v.vk,extended:v.extended})),
  global:parsed.global
 }
}

function normalizeKey(raw,opts){
 try{
  const spec=parseKeySpec(raw,opts)
  return spec?spec.key:''
 }catch{
  return ''
 }
}

function isGlobalKey(raw){
 const parsed=parseChordInternal(raw)
 return Boolean(parsed&&parsed.global)
}

function normCoord(value){
 if(value===undefined||value===null||value==='')return NaN
 if(typeof value==='boolean')return NaN
 const n=Number(value)
 if(!Number.isFinite(n))return NaN
 // Reject pixel-space values (> 1000) instead of silently clamping them onto the right/bottom edge.
 if(n<0||n>1000)return NaN
 return Math.max(0,Math.min(999,Math.round(n)))
}

function normScrollDelta(value){
 if(value===undefined||value===null||value==='')return NaN
 if(typeof value==='boolean')return NaN
 const n=Number(value)
 if(!Number.isFinite(n))return NaN
 const r=Math.round(n)
 if(r===0)return n>0?1:n<0?-1:0
 return Math.max(-1200,Math.min(1200,r))
}

function normalizeLiveToolPlan(action,args){
 const a=args&&typeof args==='object'?args:{}
 const raw={
  action,
  reply:String(a.description||('Proposed '+action)).slice(0,500)
 }
 if(typeof a.targetLabel==='string'&&a.targetLabel.trim())raw.targetLabel=a.targetLabel.trim().slice(0,120)
 if(typeof a.expectedState==='string')raw.expectedState=a.expectedState.slice(0,32)
 if(['click','double_click','right_click','scroll','type','drag'].includes(action)){
  let rx=a.x??a.startX??a.fromX??a.x1
  let ry=a.y??a.startY??a.fromY??a.y1
  const nx=Number(rx),ny=Number(ry)
  // If model returned 0..1 fractional coordinates instead of 0..999, scale them properly instead of clicking (0,1).
  if(Number.isFinite(nx)&&Number.isFinite(ny)&&nx>=0&&nx<=1&&ny>=0&&ny<=1&&(!Number.isInteger(nx)||!Number.isInteger(ny))){
   rx=nx*999
   ry=ny*999
  }
  raw.x=normCoord(rx)
  raw.y=normCoord(ry)
 }
 if(action==='drag'){
  let rtx=a.toX??a.endX??a.x2
  let rty=a.toY??a.endY??a.y2
  const ntx=Number(rtx),nty=Number(rty)
  if(Number.isFinite(ntx)&&Number.isFinite(nty)&&ntx>=0&&ntx<=1&&nty>=0&&nty<=1&&(!Number.isInteger(ntx)||!Number.isInteger(nty))){
   rtx=ntx*999
   rty=nty*999
  }
  raw.toX=normCoord(rtx)
  raw.toY=normCoord(rty)
 }
 if(action==='scroll'){
  raw.deltaY=normScrollDelta(a.deltaY??a.delta??a.amount)
 }
 if(action==='key'){
  raw.key=String(a.key||'')
 }
 if(action==='type'||action==='type_text'){
  raw.text=String(a.text||'')
  raw.submit=a.submit===true
 }
 return raw
}

module.exports={
 place,
 clampBounds,
 intent,
 DEFAULT_BLOCKED_ACCELERATORS,
 canonicalizeChord,
 parseKeySpec,
 normalizeKey,
 isGlobalKey,
 normCoord,
 normScrollDelta,
 normalizeLiveToolPlan
}
