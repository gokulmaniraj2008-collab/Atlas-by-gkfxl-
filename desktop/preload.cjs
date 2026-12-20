const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('atlasDesktop', Object.freeze({
  isDesktop: true,
  platform: process.platform,
  electronVersion: process.versions.electron,
}));
