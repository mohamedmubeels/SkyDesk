const {contextBridge,ipcRenderer:ipc}=require('electron')
const events=new Set([
 'expand',
 'stop',
 'move',
 'shortcuts',
 'key-status',
 'live-event',
 'task-progress',
 'settings-sync',
 'wake-status',
 'wake-triggered'
])
contextBridge.exposeInMainWorld('desk',{
 monitor:()=>ipc.send('monitor'),
 windows:()=>ipc.invoke('windows'),
 approve:()=>ipc.invoke('approve'),
 clearReview:()=>ipc.send('clear-review'),
 setAutoAct:enabled=>ipc.send('auto-act',Boolean(enabled)),
 focusBar:()=>ipc.send('focus-bar'),
 size:h=>ipc.send('size',h),
 dragStart:()=>ipc.send('drag-start'),
 dragMove:(dx,dy)=>ipc.send('drag-move',dx,dy),
 dragEnd:()=>ipc.send('drag-end'),
 quit:()=>ipc.send('quit'),
 stop:()=>ipc.send('stop'),
 key:k=>ipc.send('key',k),
 ask:data=>ipc.invoke('ask',data),
 liveStart:opts=>ipc.invoke('live-start',opts),
 liveAudio:base64=>ipc.send('live-audio',base64),
 liveAudioEnd:()=>ipc.send('live-audio-end'),
 liveText:text=>ipc.send('live-text',text),
 liveStop:()=>ipc.send('live-stop'),
 getSettings:()=>ipc.invoke('get-settings'),
 updateSettings:patch=>ipc.invoke('update-settings',patch),
 setWakePaused:paused=>ipc.send('wake-paused',Boolean(paused)),
 setShortcuts:shortcuts=>ipc.invoke('set-shortcuts',shortcuts),
 resetShortcuts:()=>ipc.invoke('reset-shortcuts'),
 triggerWakeTest:transcript=>ipc.invoke('wake-test',transcript),
 on:(event,fn)=>{
  if(!events.has(event)||typeof fn!=='function')return ()=>{}
  const listener=(_,payload)=>fn(payload)
  ipc.on(event,listener)
  return ()=>ipc.removeListener(event,listener)
 }
})
