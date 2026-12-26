const {test}=require('node:test')
const assert=require('node:assert/strict')
const {selectAccessibleTarget,exactAccessibleIdentity}=require('./accessibility.cjs')
const {groundingCrop,cropPointToScreen,ask}=require('./agent.cjs')

const bounds={x:-1920,y:-100,width:1920,height:1080}
const context={label:'Save',pid:42,point:{x:-1000,y:400},frameBounds:bounds,windowBounds:bounds}
const save={kind:'ControlType.Button',name:'Save',enabled:true,pid:42,identity:'1.2.3',rect:{x:-950,y:390,width:100,height:40},point:{x:-900,y:410}}

test('incorrect visual click is recovered to a unique nearby UIA clickable point on a negative-origin monitor',()=>{
 const result=selectAccessibleTarget([save],context)
 assert.equal(result.status,'found')
 assert.deepEqual(result.candidate.point,{x:-900,y:410})
 assert.equal(exactAccessibleIdentity([save],'Save',42,save.identity),true)
})
test('grounding never substitutes similarly named, disabled, wrong-process or offscreen controls',()=>{
 for(const candidate of [{...save,name:'Save As'},{...save,enabled:false},{...save,pid:999},{...save,point:{x:20,y:410}},{...save,point:{x:-970,y:410}},{...save,kind:'ControlType.Text'}]){
  assert.equal(selectAccessibleTarget([candidate],context).status,'missing')
 }
})
test('duplicate labels or a far-away match are rejected instead of guessing',()=>{
 const second={...save,identity:'different',rect:{x:-1040,y:390,width:30,height:30},point:{x:-1025,y:405}}
 assert.equal(selectAccessibleTarget([save,second],context).status,'ambiguous')
 assert.equal(selectAccessibleTarget([save],{...context,point:{x:-1800,y:400}}).status,'distant')
 assert.equal(selectAccessibleTarget([save,save],context).status,'found')
 assert.equal(selectAccessibleTarget(null,context).status,'unavailable')
})
test('a corrected target must still be exactly the same enabled control immediately before input',()=>{
 assert.equal(exactAccessibleIdentity([{...save,identity:'replacement'}],'Save',42,save.identity),false)
 assert.equal(exactAccessibleIdentity([{...save,enabled:false}],'Save',42,save.identity),false)
 assert.equal(exactAccessibleIdentity(null,'Save',42,save.identity),false)
 assert.equal(exactAccessibleIdentity([{...save,name:'Delete'},save],'Save',42,save.identity),false)
})
test('crop grounding maps crop corners onto physical monitor coordinates at mixed scales',()=>{
 const size={width:1500,height:844}
 const left=groundingCrop(size,{x:0,y:0}),right=groundingCrop(size,{x:999,y:999})
 assert.equal(left.x,0);assert.equal(left.y,0)
 assert.equal(right.x+right.width,size.width);assert.equal(right.y+right.height,size.height)
 assert.deepEqual(cropPointToScreen(left,size,bounds,{x:0,y:0}),{x:-1920,y:-100})
 assert.deepEqual(cropPointToScreen(right,size,bounds,{x:999,y:999}),{x:-1,y:979})
 const center=groundingCrop(size,{x:500,y:500})
 const pt=cropPointToScreen(center,size,bounds,{x:500,y:500})
 assert.ok(Math.abs(pt.x+959)<=2&&Math.abs(pt.y-440)<=2)
})
test('close-up model receives a read-only target locator prompt and returns crop-relative point',async()=>{
 const expected={action:'point',reply:'Save button',x:430,y:550}
 const result=await ask({key:'fake',text:'Exact visible label: Save',image:'fake-jpeg',taskMode:'ground',timeoutMs:1000,fetcher:async(_url,opts)=>{
  const body=JSON.parse(opts.body)
  assert.match(body.systemInstruction.parts[0].text,/CROP-relative/)
  assert.match(body.systemInstruction.parts[0].text,/Never guess/)
  return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:JSON.stringify(expected)}]}}]})}
 }})
 assert.deepEqual(result,expected)
})

test('desktop execution passes the corrected physical point to the executor and blocks replaced or ambiguous targets',async()=>{
 const Module=require('node:module'),original=Module._load,screenPath=require.resolve('./screen.cjs'),cached=require.cache[screenPath]
 let dispatched=[],mode='unique',correctedReads=0
 const image={isEmpty:()=>false,getSize:()=>({width:1920,height:1080}),toJPEG:()=>Buffer.from('jpeg'),resize:({width,height})=>({getSize:()=>({width,height}),toBitmap:()=>Buffer.alloc(width*height*4)})}
 const display={id:1,bounds,scaleFactor:1}
 const electron={desktopCapturer:{getSources:async({types})=>types[0]==='screen'?[{id:'screen:1:0',name:'Entire screen',display_id:'1',thumbnail:image}]:[]},screen:{getAllDisplays:()=>[display],dipToScreenRect:(_w,r)=>r,screenToDipPoint:p=>p,getDisplayNearestPoint:()=>display}}
 const winBounds={...bounds,pid:42}
 const control={...require('./control.cjs'),native:()=>({active:()=>10,bounds:()=>winBounds,hit:()=>10,title:()=> 'Test Window',isShell:()=>false}),perform:async(_io,item,_signal,hooks)=>{await hooks.beforeDispatch?.();dispatched.push(item.targetPoint)}}
 const uia={...require('./accessibility.cjs'),inspectAccessiblePoint:async p=>p.x===save.point.x?[{...save,identity:mode==='replaced'&&++correctedReads>1?'replacement':save.identity}]:[{...save,name:'Delete'}],findAccessibleTargets:async()=>mode==='ambiguous'?[save,{...save,identity:'other'}]:[save]}
 const bar={isDestroyed:()=>false,isVisible:()=>false,on(){}},pointer={isDestroyed:()=>false,isVisible:()=>false,hide(){}}
 try{
  delete require.cache[screenPath]
  Module._load=function(req,parent){if(parent?.filename===screenPath){if(req==='electron')return electron;if(req==='./control.cjs')return control;if(req==='./accessibility.cjs')return uia}return original.apply(this,arguments)}
  const {session}=require('./screen.cjs'),desk=session(bar,pointer),signal=new AbortController().signal
  const source='screen:1:0',plan={action:'click',targetLabel:'Save',x:479,y:463,reply:'Click Save'}
  const run=async()=>desk.executeNow(source,plan,signal,{verify:false,reference:(await desk.captureLiveFrame(source,signal)).reference})
  await run();assert.deepEqual(dispatched,[save.point])
  mode='ambiguous';await assert.rejects(run(),{code:'STALE_FRAME'});assert.equal(dispatched.length,1)
  mode='replaced';await assert.rejects(run(),{code:'STALE_FRAME'});assert.equal(dispatched.length,1)
  desk.clear()
 }finally{Module._load=original;if(cached)require.cache[screenPath]=cached;else delete require.cache[screenPath]}
})
