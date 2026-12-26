const {execFile}=require('node:child_process')
const {promisify}=require('node:util')
const run=promisify(execFile)

// Read-only UI Automation point lookup. No UIA Invoke or coordinate guessing.
async function inspectAccessiblePoint(point,signal){
 if(process.platform!=='win32'||!Number.isSafeInteger(point?.x)||!Number.isSafeInteger(point?.y))return null
 signal?.throwIfAborted()
 const script=`
 $ErrorActionPreference='Stop'
 Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
 $e=[System.Windows.Automation.AutomationElement]::FromPoint([System.Windows.Point]::new(${point.x},${point.y}))
 $walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
 $items=@()
 for($i=0;$i -lt 4 -and $null -ne $e;$i++){
  $c=$e.Current
  $item=@{name=$c.Name;kind=$c.ControlType.ProgrammaticName;enabled=$c.IsEnabled;pid=$c.ProcessId}
  try { $item.identity=($e.GetRuntimeId() -join '.') } catch {}
  try { $p=$e.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern); $item.toggle=$p.Current.ToggleState.ToString().ToLowerInvariant() } catch {}
  try { $p=$e.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern); $item.selected=$p.Current.IsSelected } catch {}
  try { $p=$e.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern); $item.expanded=$p.Current.ExpandCollapseState.ToString().ToLowerInvariant() } catch {}
  $items+=$item
  $e=$walker.GetParent($e)
 }
 ConvertTo-Json -InputObject $items -Compress
 `
 try{
  const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{timeout:2500,windowsHide:true,maxBuffer:16384,signal})
  const items=JSON.parse(stdout)
  return Array.isArray(items)?items:null
 }catch(err){signal?.throwIfAborted();return null}
}
const actionable=/^ControlType\.(Button|Edit|MenuItem|ListItem|TabItem|CheckBox|RadioButton|Hyperlink|ComboBox|TreeItem|SplitButton)$/
const clean=s=>String(s||'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')
const expectedStates=new Set(['checked','unchecked','selected','unselected','expanded','collapsed'])
function normalizeExpectedState(value){return typeof value==='string'&&expectedStates.has(value.trim().toLowerCase())?value.trim().toLowerCase():null}
function namedControl(items,label,pid){
 if(!clean(label)||!Array.isArray(items))return null
 return items.find(e=>e&&actionable.test(e.kind)&&Number(e.pid)===pid&&clean(e.name)===clean(label))||null
}
function matchesState(control,state){
 if(!control)return false
 switch(state){
  case 'checked':return control.toggle==='on'
  case 'unchecked':return control.toggle==='off'
  case 'selected':return control.selected===true
  case 'unselected':return control.selected===false
  case 'expanded':return control.expanded==='expanded'
  case 'collapsed':return control.expanded==='collapsed'
  default:return false
 }
}
function verifyAccessibleTransition(before,after,label,pid,expected){
 const state=normalizeExpectedState(expected)
 if(!state)return null
 const a=namedControl(before,label,pid),b=namedControl(after,label,pid)
 if(!a||!b||!a.identity||a.identity!==b.identity||!matchesState(b,state)||matchesState(a,state))return null
 // Require a known previous state (not a provider that simply started returning a value).
 const known=state==='checked'||state==='unchecked'?['on','off','indeterminate'].includes(a.toggle):state==='selected'||state==='unselected'?typeof a.selected==='boolean':['expanded','collapsed','partiallyexpanded'].includes(a.expanded)
 if(!known)return null
 return {verified:true,observed:true,reason:`Accessible control changed to ${state}.`}
}
function assessAccessiblePoint(items,label,pid){
 if(!clean(label)||!Array.isArray(items))return 'unknown'
 const control=items.find(e=>actionable.test(e.kind)&&Number(e.pid)===pid)
 if(!control)return 'unknown'
 if(control.enabled===false)return 'disabled'
 if(!clean(control.name))return 'unknown'
 return clean(control.name)===clean(label)?'match':'mismatch'
}
// Search only the hit window, never the entire desktop. Encode the label as data,
// not as executable PowerShell. UIA returns physical screen coordinates.
async function findAccessibleTargets(hwnd,label,signal){
 if(process.platform!=='win32'||!Number.isSafeInteger(hwnd)||hwnd<=0||!clean(label))return null
 signal?.throwIfAborted()
 const encoded=Buffer.from(label,'utf8').toString('base64')
 const script=`
 $ErrorActionPreference='Stop'
 Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
 $name=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))
 $root=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new(${hwnd}))
 $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$name,[System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
 $found=$root.FindAll([System.Windows.Automation.TreeScope]::Subtree,$condition)
 if($found.Count -gt 80){ 'null'; exit }
 $items=@()
 foreach($e in $found){
  try{
   $c=$e.Current; $r=$c.BoundingRectangle
   if($c.IsOffscreen -or $r.IsEmpty){continue}
   $p=[System.Windows.Point]::new(0,0)
   if(-not $e.TryGetClickablePoint([ref]$p)){continue}
   $items+=@{name=$c.Name;kind=$c.ControlType.ProgrammaticName;enabled=$c.IsEnabled;pid=$c.ProcessId;identity=($e.GetRuntimeId() -join '.');rect=@{x=$r.X;y=$r.Y;width=$r.Width;height=$r.Height};point=@{x=[Math]::Round($p.X);y=[Math]::Round($p.Y)}}
  }catch{}
 }
 ConvertTo-Json -InputObject $items -Depth 4 -Compress
 `
 try{
  const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{timeout:3500,windowsHide:true,maxBuffer:65536,signal})
  const items=JSON.parse(stdout)
  return Array.isArray(items)?items:null
 }catch{signal?.throwIfAborted();return null}
}
function inRect(p,r){return p&&r&&Number.isFinite(r.x)&&Number.isFinite(r.y)&&r.width>0&&r.height>0&&p.x>=r.x&&p.y>=r.y&&p.x<r.x+r.width&&p.y<r.y+r.height}
function selectAccessibleTarget(items,{label,pid,point,frameBounds,windowBounds}){
 if(!Array.isArray(items))return {status:'unavailable'}
 const candidates=items.filter(e=>e&&e.enabled===true&&e.identity&&actionable.test(e.kind)&&Number(e.pid)===pid&&clean(e.name)===clean(label)&&Number.isSafeInteger(e.point?.x)&&Number.isSafeInteger(e.point?.y)&&inRect(e.point,e.rect)&&inRect(e.point,frameBounds)&&inRect(e.point,windowBounds))
 // Do not guess between repeated labels, even when one is closer.
 const unique=[...new Map(candidates.map(e=>[e.identity,e])).values()]
 if(unique.length>1)return {status:'ambiguous'}
 if(!unique.length)return {status:'missing'}
 const candidate=unique[0]
 const radius=Math.min(360,Math.max(48,Math.hypot(frameBounds.width,frameBounds.height)*.18))
 if(Math.hypot(candidate.point.x-point.x,candidate.point.y-point.y)>radius)return {status:'distant'}
 return {status:'found',candidate}
}
function exactAccessibleIdentity(items,label,pid,identity){
 const control=namedControl(items,label,pid)
 return Boolean(control&&control.enabled===true&&control.identity===identity&&assessAccessiblePoint(items,label,pid)==='match')
}
module.exports={inspectAccessiblePoint,assessAccessiblePoint,normalizeExpectedState,verifyAccessibleTransition,findAccessibleTargets,selectAccessibleTarget,exactAccessibleIdentity,namedControl}
