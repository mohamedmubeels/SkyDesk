const {test}=require('node:test')
const assert=require('node:assert/strict')
const {ask,parsePlan,target,MAX_TEXT,MAX_AUDIO_BASE64}=require('./agent.cjs')
const {perform,same}=require('./control.cjs')
const bounds={x:-1000,y:0,width:1000,height:1000,pid:9}
const plan={action:'click',x:250,y:500,reply:'Select'}

test('reject malformed plans and out-of-window coordinates, allow fenced JSON',()=>{
 for(const change of [{action:'shell'},{x:-1},{y:1000},{x:'1'},{action:'type',text:'a\nb'},{action:'drag'}])
  assert.throws(()=>parsePlan(JSON.stringify({...plan,...change})))
 assert.deepEqual(parsePlan('```json\n'+JSON.stringify(plan)+'\n```'),plan)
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
  move:p=>position=p,pos:()=>position,button:b=>events.push(b),type:t=>events.push(t)}
}

test('reviewed click and Unicode typing restore mouse position',async()=>{
 const io=fixture()
 await perform(io,{id:1,bounds,plan:{...plan,action:'type',text:'Hello മലയാളം'}},new AbortController().signal)
 assert.deepEqual(io.events,[true,false,'Hello മലയാളം'])
 assert.deepEqual(io.pos(),{x:0,y:0})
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
