const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, ...args) => {
    callback(...args);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld('electronAPI', {
  openXmlFile: () => ipcRenderer.invoke('dialog:openXml'),
  saveToPath: (filePath, content) => ipcRenderer.invoke('file:save', { filePath, content }),
  saveXmlAsDialog: (defaultName) => ipcRenderer.invoke('dialog:saveXmlAs', { defaultName }),
  onFileOpened: (callback) => subscribe('file-opened', callback),
  onMenuSave: (callback) => subscribe('menu-save', callback),
  onMenuSaveAs: (callback) => subscribe('menu-save-as', callback),
  onMenuNewFile: (callback) => subscribe('menu-new-file', callback),
});

contextBridge.exposeInMainWorld('appInfo', {
  name: 'XML Viewer',
  version: process.versions.electron,
});
