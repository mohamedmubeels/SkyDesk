const {contextBridge,ipcRenderer:ipc}=require('electron')
const events=new Set(['expand','stop','move','shortcuts','key-status'])
contextBridge.exposeInMainWorld('desk',{
 monitor:()=>ipc.send('monitor'),
 windows:()=>ipc.invoke('windows'),
 approve:()=>ipc.invoke('approve'),
 size:h=>ipc.send('size',h),
 quit:()=>ipc.send('quit'),
 stop:()=>ipc.send('stop'),
 key:k=>ipc.send('key',k),
 ask:data=>ipc.invoke('ask',data),
 on:(event,fn)=>{
  if(!events.has(event)||typeof fn!=='function')return ()=>{}
  const listener=(_,payload)=>fn(payload)
  ipc.on(event,listener)
  return ()=>ipc.removeListener(event,listener)
 }
})
