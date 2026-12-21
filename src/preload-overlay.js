'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => {
  const handler = (_e, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('overlay', {
  action: (act, id) => ipcRenderer.invoke('overlay-action', { act, id }),
  toggle: () => ipcRenderer.invoke('toggle-overlay'),
  getState: () => ipcRenderer.invoke('overlay-state'),
  onOpen: on('overlay-open'),
  onClose: on('overlay-close'),
  onPad: on('overlay-pad'),
  // (barra dentro del juego) la barra abierta ya está pintada
  rendered: () => ipcRenderer.send('overlay-rendered')
});
