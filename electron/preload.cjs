// Preload seguro con contextIsolation activado
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('desktopPlatform', {
  isElectron: true,
  platform: process.platform,
});
