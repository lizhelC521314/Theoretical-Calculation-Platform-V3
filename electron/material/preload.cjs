const { contextBridge, ipcRenderer } = require('electron');

const bridge = {
  auth: {
    remembered: () => ipcRenderer.invoke('auth:remembered'),
    register: (p) => ipcRenderer.invoke('auth:register', p),
    login: (p) => ipcRenderer.invoke('auth:login', p),
  },
  db: {
    list: (p) => ipcRenderer.invoke('db:list', p),
    readText: (p) => ipcRenderer.invoke('db:readText', p),
    remove: (p) => ipcRenderer.invoke('db:delete', p),
    ping: () => ipcRenderer.invoke('db:ping'),
  },
  material: {
    write: (p) => ipcRenderer.invoke('material:write', p),
  },
  file: {
    save: (payload) => ipcRenderer.invoke('export:save', payload),
  },
  feedback: {
    list: (p) => ipcRenderer.invoke('feedback:list', p),
    get: (id) => ipcRenderer.invoke('feedback:get', { id }),
    create: (p) => ipcRenderer.invoke('feedback:create', p),
    update: (p) => ipcRenderer.invoke('feedback:update', p),
    previewAttachment: (p) => ipcRenderer.invoke('feedback:previewAttachment', p),
  },
  app: {
    openPath: (filePath) => ipcRenderer.invoke('app:openPath', filePath),
    onCloseRequest: (cb) => {
      ipcRenderer.on('app:closeRequest', () => cb());
      return () => ipcRenderer.removeAllListeners('app:closeRequest');
    },
    replyClose: (action) => ipcRenderer.invoke('app:closeReply', action),
  },
};

contextBridge.exposeInMainWorld('ctr', bridge);
