const {test}=require('node:test')
const assert=require('node:assert/strict')
const {ask,parsePlan,target,MAX_TEXT,MAX_AUDIO_BASE64}=require('./agent.cjs')
const {perform,same,normalizeKey,isGlobalKey}=require('./control.cjs')
const {formatScreenName,pointInRect}=require('./screen.cjs')
const bounds={x:-1000,y:0,width:1000,height:1000,pid:9}
const plan={action:'click',x:250,y:500,reply:'Select'}

test('reject malformed plans and out-of-window coordinates, allow fenced JSON and safe cursor/key plans',()=>{
 for(const change of [
  {action:'shell'},{x:-1},{y:1000},{x:'1'},{action:'type',text:'a\nb'},{action:'drag'},
  {action:'key',key:'Win+R'},{action:'key',key:'Alt+F4'},{action:'key',key:'Ctrl+Shift+Space'},
  {action:'scroll',deltaY:0},{action:'scroll',deltaY:2500},{action:'type_text',text:'bad\nline'}
 ])
  assert.throws(()=>parsePlan(JSON.stringify({...plan,...change})))
 assert.deepEqual(parsePlan('```json\n'+JSON.stringify(plan)+'\n```'),plan)
 assert.deepEqual(parsePlan(JSON.stringify({action:'double_click',x:10,y:20,reply:'Open'})),{action:'double_click',x:10,y:20,reply:'Open'})
 assert.deepEqual(parsePlan(JSON.stringify({action:'right_click',x:10,y:20,reply:'Menu'})),{action:'right_click',x:10,y:20,reply:'Menu'})
 assert.deepEqual(parsePlan(JSON.stringify({action:'scroll',x:10,y:20,deltaY:-360,reply:'Down'})),{action:'scroll',x:10,y:20,deltaY:-360,reply:'Down'})
 assert.deepEqual(parsePlan(JSON.stringify({action:'key',key:'win + down',reply:'Minimize'})),{action:'key',key:'win+down',reply:'Minimize'})
 assert.deepEqual(parsePlan(JSON.stringify({action:'type_text',text:'Spotify',submit:true,reply:'Search'})),{action:'type_text',text:'Spotify',submit:true,reply:'Search'})
 assert.equal(normalizeKey('win + down'),'Win+Down')
 assert.equal(isGlobalKey('Win'),true)
 assert.equal(isGlobalKey('Win+Down'),false)
 assert.equal(formatScreenName('Entire screen'),'Entire screen')
 assert.equal(formatScreenName('Display 1'),'Entire screen · Display 1')
 assert.equal(pointInRect({x:50,y:50},{x:10,y:10,width:100,height:100}),true)
 assert.equal(pointInRect({x:200,y:50},{x:10,y:10,width:100,height:100}),false)
 assert.deepEqual(target(bounds,0,999),{x:-1000,y:999})
 assert.equal(same(null,bounds),false)
})

test('image and voice request, thought filtering, size guards, quota handling, cancellation',async()=>{
 const stop=new AbortController()
 const data={signal:stop.signal,key:'fake',audio:'wav',image:'image'}
 const fetcher=async(url,options)=>{
  const parts=JSON.parse(options.body).contents[0].parts
  assert.deepEqual(parts.map(p=>p.inlineData.mimeType),['image/jpeg','audio/wav'])
  return {ok:true,json:async()=>({candidates:[{content:{parts:[{thought:true,text:'internal'},{text:JSON.stringify(plan)}]}}]})}}
 assert.deepEqual(await ask({...data,fetcher}),plan)
 await assert.rejects(ask({signal:stop.signal,key:'fake',text:'   ',fetcher}),/Empty prompt/)
 await assert.rejects(ask({signal:stop.signal,key:'fake',text:'a'.repeat(MAX_TEXT+1),fetcher}),/too long/)
 await assert.rejects(ask({signal:stop.signal,key:'fake',audio:'a'.repeat(MAX_AUDIO_BASE64+1),fetcher}),/too large/)
 await assert.rejects(ask({...data,fetcher:async()=>({ok:false,status:429})}),/429/)
 stop.abort()
 await assert.rejects(ask({...data,fetcher}),/abort/i)
})

function fixture(){
 const events=[]
 let position={x:0,y:0}
 return {events,bounds:()=>bounds,focus(){},active:()=>1,hit:()=>1,clear:()=>true,
  move:p=>position=p,pos:()=>position,
  button:b=>events.push(b),
  rightButton:b=>events.push(b?'rdown':'rup'),
  wheel:d=>events.push(['wheel',d]),
  key:vks=>events.push(['key',vks.map(k=>k.vk)]),
  type:t=>events.push(t)}
}

test('reviewed click and Unicode typing restore mouse position',async()=>{
 const io=fixture()
 await perform(io,{id:1,bounds,plan:{...plan,action:'type',text:'Hello മലയാളം'}},new AbortController().signal)
 assert.deepEqual(io.events,[true,false,'Hello മലയാളം'])
 assert.deepEqual(io.pos(),{x:0,y:0})
})

test('double click, right click, scroll, type_text, global Win key, DPI jitter tolerance, and polled focus',async()=>{
 const io=fixture()
 await perform(io,{id:1,bounds,plan:{...plan,action:'double_click'}},new AbortController().signal)
 assert.deepEqual(io.events,[true,false,true,false])

 const io2=fixture()
 await perform(io2,{id:1,bounds,plan:{...plan,action:'right_click'}},new AbortController().signal)
 assert.deepEqual(io2.events,['rdown','rup'])

 const io3=fixture()
 await perform(io3,{id:1,bounds,plan:{...plan,action:'scroll',deltaY:-360}},new AbortController().signal)
 assert.deepEqual(io3.events,[['wheel',-360]])

 const io4=fixture()
 io4.active=()=>999 // global Win key still works even if another window is active
 await perform(io4,{id:0,bounds:null,plan:{action:'key',key:'Win',reply:'Start'}},new AbortController().signal)
 assert.deepEqual(io4.events,[['key',[0x5B]]])

 const io5=fixture()
 await perform(io5,{id:1,bounds,plan:{action:'type_text',text:'Spotify',submit:true,reply:'Search'}},new AbortController().signal)
 assert.deepEqual(io5.events,['Spotify',['key',[0x0D]]])

 // Polled focus waits until active window catches up
 const io6=fixture()
 let checks=0
 io6.active=()=>++checks>=3?1:2
 await perform(io6,{id:1,bounds,plan},new AbortController().signal)
 assert.deepEqual(io6.events,[true,false])

 // Small <=4px DPI jitter succeeds; >4px physical move aborts
 const io7=fixture()
 let jittered=false
 const origMove=io7.move
 io7.move=p=>{origMove(p);if(!jittered){jittered=true;origMove({x:p.x+2,y:p.y-2})}}
 await perform(io7,{id:1,bounds,plan},new AbortController().signal)
 assert.deepEqual(io7.events,[true,false])

 const io8=fixture()
 let jumped=false
 const origMove8=io8.move
 io8.move=p=>{origMove8(p);if(!jumped){jumped=true;origMove8({x:p.x+10,y:p.y})}}
 await assert.rejects(perform(io8,{id:1,bounds,plan},new AbortController().signal),/User moved mouse/)
})

test('focus loss prevents delivery',async()=>{
 const io=fixture()
 io.active=()=>2
 await assert.rejects(perform(io,{id:1,bounds,plan},new AbortController().signal))
 assert.deepEqual(io.events,[])
})

test('interrupted drag releases button even if cursor restore throws',async()=>{
 const io=fixture(),stop=new AbortController()
 let buttonCalls=0
 io.button=b=>{io.events.push(b);buttonCalls++;if(b)stop.abort()}
 const origPos=io.pos
 io.pos=()=>buttonCalls>=2?(()=>{throw Error('Cursor gone')})():origPos()
 await assert.rejects(perform(io,{id:1,bounds,plan:{...plan,action:'drag',toX:1,toY:2}},stop.signal),/abort/i)
 assert.deepEqual(io.events,[true,false])
})

test('search separates web from chat, requires sources and ignores non-HTTPS links',async()=>{
 const request=async urls=>ask({signal:new AbortController().signal,key:'fake',search:true,text:'weather',
  history:[{role:'user',text:'private'}],fetcher:async(url,options)=>{
   const body=JSON.parse(options.body)
   assert.deepEqual(body.tools,[{google_search:{}}])
   assert.equal(body.contents.length,1)
   return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:'Result'}]},groundingMetadata:{groundingChunks:urls.map(uri=>({web:{uri}}))}}]})}
  }})
 assert.match(await request([]),/could not verify/)
 assert.equal(await request(['file:///ignore','https://example.org']),'Result\n\nSources\nhttps://example.org')
})
