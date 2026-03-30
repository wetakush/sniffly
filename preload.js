const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sniffly', {
  // proxy control
  startProxy: (port) => ipcRenderer.invoke('proxy:start', port),
  stopProxy: () => ipcRenderer.invoke('proxy:stop'),
  setIntercept: (enabled) => ipcRenderer.invoke('proxy:set-intercept', enabled),
  forwardRequest: (id, modifiedRaw) => ipcRenderer.invoke('proxy:forward', id, modifiedRaw),
  dropRequest: (id) => ipcRenderer.invoke('proxy:drop', id),
  sendRequest: (rawRequest) => ipcRenderer.invoke('proxy:send-request', rawRequest),
  getCaPath: () => ipcRenderer.invoke('proxy:get-ca-path'),
  exportCa: () => ipcRenderer.invoke('proxy:export-ca'),

  // browser
  launchBrowser: (port) => ipcRenderer.invoke('browser:launch', port),
  closeBrowser: () => ipcRenderer.invoke('browser:close'),

  // events from proxy
  onRequest: (callback) => {
    ipcRenderer.on('proxy:request', (_, data) => callback(data));
  },
  onResponse: (callback) => {
    ipcRenderer.on('proxy:response', (_, data) => callback(data));
  },
  onIntercept: (callback) => {
    ipcRenderer.on('proxy:intercept', (_, data) => callback(data));
  },
  onError: (callback) => {
    ipcRenderer.on('proxy:error', (_, msg) => callback(msg));
  },
  onBrowserClosed: (callback) => {
    ipcRenderer.on('browser:closed', () => callback());
  },
  onBrowserError: (callback) => {
    ipcRenderer.on('browser:error', (_, msg) => callback(msg));
  },

  // window controls
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url)
});
