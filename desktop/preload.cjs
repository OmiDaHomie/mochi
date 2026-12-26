const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mochiDesktop', {
  isDesktop: true,
  getDisplays: () => ipcRenderer.invoke('mochi:get-displays'),
  getWindowPrefs: () => ipcRenderer.invoke('mochi:get-window-prefs'),
  setWindowPrefs: (patch) => ipcRenderer.invoke('mochi:set-window-prefs', patch),
  moveMainToDisplay: (index) => ipcRenderer.invoke('mochi:move-main-display', index),
  moveLiveBarToDisplay: (index) => ipcRenderer.invoke('mochi:move-livebar-display', index),
  getPid: () => ipcRenderer.invoke('mochi:get-pid'),
  quitForUpdate: () => ipcRenderer.invoke('mochi:quit-for-update'),
  toggleLiveBar: () => ipcRenderer.invoke('mochi:toggle-livebar'),
});
