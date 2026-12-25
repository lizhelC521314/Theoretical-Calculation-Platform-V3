const { contextBridge, ipcRenderer } = require('electron');

// 通过预加载脚本暴露受控接口，渲染进程不直接接触 Node API
contextBridge.exposeInMainWorld('beste', {
  data: {
    get: () => ipcRenderer.invoke('data:get'),
    set: (data) => ipcRenderer.invoke('data:set', data),
  },
  export: {
    xlsx: (payload) => ipcRenderer.invoke('export:xlsx', payload),
    pdf: (payload) => ipcRenderer.invoke('export:pdf', payload),
  },
  app: {
    logoDataUrl: () => ipcRenderer.invoke('app:logo'),
    info: () => ipcRenderer.invoke('app:info'),
  },
});
