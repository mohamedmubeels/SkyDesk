function place(area,w,h){
 const width=Math.max(1,Math.min(area.width,w))
 const height=Math.max(1,Math.min(area.height,h))
 return {width,height,x:area.x+Math.floor((area.width-width)/2),y:area.y+Math.min(12,area.height-height)}
}
function intent(input){
 if(typeof input!=='string') return 'ask'
 const text=input.trim().toLowerCase().replace(/\s+/g,' ').replace(/[.!?]+$/,'')
 if(/^(?:please )?demo(?: the)? cursor$/.test(text)) return 'demo'
 if(/^(?:please )?(?:open|launch) (?:google )?chrome$/.test(text)) return 'chrome'
 if(/^(?:please )?(?:open|launch) (?:microsoft )?paint$/.test(text)) return 'paint'
 if(/^(?:please )?(?:open|launch) (?:google )?sheets$/.test(text)) return 'sheets'
 return 'ask'
}
module.exports={place,intent}
