const { contextBridge, ipcRenderer } = require('electron');

// The talk bar gets only these fixed operations.
const KINDS = new Set(['listen', 'live', 'release', 'quiet']);
contextBridge.exposeInMainWorld('xuenessTalk', {
  subscribe: callback => {
    if (typeof callback !== 'function') return () => {};
    const receive = (_event, message) => { if (message && KINDS.has(message.kind)) callback({ kind: message.kind, locale: message.locale === 'en' ? 'en' : 'zh' }); };
    ipcRenderer.on('xueness:talk', receive);
    return () => ipcRenderer.removeListener('xueness:talk', receive);
  },
  ready: () => ipcRenderer.send('xueness:talk-ready'),
  size: (width, height) => { if (Number.isInteger(width) && Number.isInteger(height)) ipcRenderer.send('xueness:talk-size', width, height); },
  listening: on => ipcRenderer.send('xueness:talk-listening', on === true),
  /** The bar takes the keyboard only while something is written into it. */
  typing: on => ipcRenderer.send('xueness:talk-typing', on === true),
  hide: () => ipcRenderer.send('xueness:talk-hide'),
  /** Opens Xueness, at the settings of live voice when that is what is missing. */
  page: where => ipcRenderer.send('xueness:talk-page', where === 'voice' ? 'voice' : 'geodesic'),
  unusable: () => ipcRenderer.send('xueness:talk-unusable'),
});
