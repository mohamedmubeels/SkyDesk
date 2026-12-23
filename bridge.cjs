const {contextBridge,ipcRenderer:ipc}=require('electron')
contextBridge.exposeInMainWorld('desk',{
 size:h=>ipc.send('size',h),quit:()=>ipc.send('quit'),stop:()=>ipc.send('stop'),
 key:k=>ipc.send('key',k),ask:data=>ipc.invoke('ask',data),
 on:(event,fn)=>{if(['expand','stop','move'].includes(event))ipc.on(event,()=>fn())}
})
