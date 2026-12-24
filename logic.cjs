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
module.exports={place,clampBounds,intent}
