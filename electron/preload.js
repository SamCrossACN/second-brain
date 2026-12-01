const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('sbDesktop', {
  chooseFolder: (startAt) => ipcRenderer.invoke('choose-folder', startAt),
  micAccess: () => ipcRenderer.invoke('mic-access'),
  reveal: (p) => ipcRenderer.invoke('reveal', p),
});
