function place(area,w,h){
 const width=Math.min(area.width,w), height=Math.min(area.height,h)
 return {width,height,x:area.x+Math.floor((area.width-width)/2),y:area.y+Math.min(12,area.height-height)}
}
function intent(input){
 const text=input.trim().toLowerCase().replace(/[.!?]+$/,'')
 if(text==='demo cursor') return 'demo'
 const match=/^(?:please )?(?:open|launch) (?:google |microsoft )?(chrome|paint|sheets)$/.exec(text)
 return match?.[1] || 'ask'
}
module.exports={place,intent}
