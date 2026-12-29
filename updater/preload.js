'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (cfg) => ipcRenderer.invoke('save-config', cfg),
  sync: () => ipcRenderer.invoke('sync'),
  openModsFolder: () => ipcRenderer.invoke('open-mods-folder'),
  launchMinecraft: () => ipcRenderer.invoke('launch-minecraft'),
  installAppUpdate: () => ipcRenderer.invoke('install-app-update'),
  listOptional: () => ipcRenderer.invoke('list-optional'),
  installOptional: (minecraft, name) => ipcRenderer.invoke('install-optional', { minecraft, name }),
  removeOptional: (minecraft, name) => ipcRenderer.invoke('remove-optional', { minecraft, name }),
  openOptionalPage: () => ipcRenderer.invoke('open-optional-page'),
  onAppUpdate: (cb) => ipcRenderer.on('app-update', (_e, p) => cb(p)),
  onStatus: (cb) => ipcRenderer.on('sync-status', (_e, p) => cb(p)),
  onProgress: (cb) => ipcRenderer.on('sync-progress', (_e, p) => cb(p))
});
