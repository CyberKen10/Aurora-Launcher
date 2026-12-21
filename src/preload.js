'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => {
  const handler = (_e, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('aurora', {
  getState: () => ipcRenderer.invoke('get-state'),
  getGames: () => ipcRenderer.invoke('get-games'),
  addFolder: () => ipcRenderer.invoke('add-folder'),
  removeFolder: (folder) => ipcRenderer.invoke('remove-folder', folder),
  getIcon: (id) => ipcRenderer.invoke('get-icon', id),
  pickImage: (id, kind) => ipcRenderer.invoke('pick-image', { id, kind }),
  renameGame: (id, name) => ipcRenderer.invoke('rename-game', { id, name }),
  setHidden: (id, hidden) => ipcRenderer.invoke('set-hidden', { id, hidden }),
  setSetting: (key, value) => ipcRenderer.invoke('set-setting', { key, value }),
  launch: (id) => ipcRenderer.invoke('launch', id),
  openFolder: (id) => ipcRenderer.invoke('open-folder', id),
  getAudio: () => ipcRenderer.invoke('get-audio'),
  getMeta: (id, opts = {}) => ipcRenderer.invoke('get-meta', { id, ...opts }),
  rateGame: (id, rating) => ipcRenderer.invoke('rate-game', { id, rating }),
  dbStats: () => ipcRenderer.invoke('db-stats'),
  refetchMeta: (all) => ipcRenderer.invoke('refetch-meta', { all }),
  openMetaLog: () => ipcRenderer.invoke('open-meta-log'),
  ingameInfo: (id) => ipcRenderer.invoke('ingame-info', id),
  setInGame: (id, on) => ipcRenderer.invoke('set-ingame', id, on),
  openInGameLog: () => ipcRenderer.invoke('open-ingame-log'),
  setBarFocus: (id, on) => ipcRenderer.invoke('set-bar-focus', id, on),
  setAntiCheatCheck: (on) => ipcRenderer.invoke('set-anticheat-check', on),
  gameStarted: (id) => ipcRenderer.invoke('game-started', id),
  waitGameWindow: (id) => ipcRenderer.invoke('wait-game-window', id),
  cancelWait: (id) => ipcRenderer.invoke('cancel-wait', id),
  onLaunchProgress: on('launch-progress'),
  listExes: (id) => ipcRenderer.invoke('list-exes', id),
  setExe: (id, exe) => ipcRenderer.invoke('set-exe', { id, exe }),
  pickExe: (id) => ipcRenderer.invoke('pick-exe', id),
  getTheme: (id, opts) => ipcRenderer.invoke('get-theme', id, opts),
  pickTheme: (id) => ipcRenderer.invoke('pick-theme', id),
  clearTheme: (id, mode) => ipcRenderer.invoke('clear-theme', id, mode),
  setGameThemes: (on) => ipcRenderer.invoke('set-game-themes', on),
  onMetaProgress: on('meta-progress'),
  onMetaUpdated: on('meta-updated'),
  onMetaStep: on('meta-step'),
  pickMusic: (kind) => ipcRenderer.invoke('pick-music', kind),
  openSoundsFolder: () => ipcRenderer.invoke('open-sounds-folder'),
  minimize: () => ipcRenderer.invoke('minimize'),
  quit: () => ipcRenderer.invoke('quit'),
  onGameExited: on('game-exited'),
  onWindowRestored: on('window-restored'),
  onWindowFocused: on('window-focused'),
  toggleOverlay: () => ipcRenderer.invoke('toggle-overlay'),
  playStats: () => ipcRenderer.invoke('play-stats'),
  onOverlayVisible: on('overlay-visible'),
  onLaunchRequest: on('launch-request'),
  onClosingGame: on('closing-game'),
  closingScreenReady: () => ipcRenderer.send('closing-screen-ready')
});
