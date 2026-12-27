/**
 * The right mouse button on text. A browser brings a menu of its own, this window has none: without it nothing could be
 * copied or pasted with the mouse. The page draws its menu and asks here for the editing itself; where the page draws none
 * (a frame of a connector, a PDF, a field of a plugin), the system's menu is shown.
 */
const COMMANDS = new Set(['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete', 'selectAll']);
const WORDS = {
  zh: { undo: '撤销', redo: '重做', cut: '剪切', copy: '复制', paste: '粘贴', selectAll: '全选', copyLink: '复制链接', copyImage: '复制图片' },
  en: { undo: 'Undo', redo: 'Redo', cut: 'Cut', copy: 'Copy', paste: 'Paste', selectAll: 'Select all', copyLink: 'Copy link', copyImage: 'Copy image' },
};

/** The entries for what lies under the mouse; none means no menu. */
function textMenu(params, locale, { copyText, copyImage }) {
  const words = WORDS[locale === 'en' ? 'en' : 'zh'], can = params.editFlags ?? {}, items = [];
  if (params.isEditable) {
    items.push({ label: words.undo, role: 'undo', enabled: can.canUndo === true }, { label: words.redo, role: 'redo', enabled: can.canRedo === true }, { type: 'separator' },
      { label: words.cut, role: 'cut', enabled: can.canCut === true }, { label: words.copy, role: 'copy', enabled: can.canCopy === true }, { label: words.paste, role: 'paste', enabled: can.canPaste !== false }, { type: 'separator' },
      { label: words.selectAll, role: 'selectAll' });
    return items;
  }
  if (typeof params.selectionText === 'string' && params.selectionText.trim()) items.push({ label: words.copy, role: 'copy' });
  if (/^https?:/iu.test(params.linkURL ?? '')) items.push({ label: words.copyLink, click: () => copyText(params.linkURL) });
  if (params.mediaType === 'image' && params.hasImageContents !== false) items.push({ label: words.copyImage, click: () => copyImage(params.x, params.y) });
  return items;
}

function installTextMenu({ ipcMain, getWindow, getOrigin, getLocale, Menu, clipboard, isOwnedUrl }) {
  ipcMain.handle('xueness:edit', (event, command) => {
    const window = getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
      || !isOwnedUrl(event.senderFrame?.url, getOrigin()) || !COMMANDS.has(command)) return false;
    event.sender[command]();
    return true;
  });
  /** `contextmenu` that the page answered itself never gets here. */
  return function attach(window) {
    window.webContents.on('context-menu', (_event, params) => {
      const items = textMenu(params, getLocale(), { copyText: text => clipboard.writeText(text), copyImage: (x, y) => window.webContents.copyImageAt(x, y) });
      if (items.length && !window.isDestroyed()) Menu.buildFromTemplate(items).popup({ window });
    });
  };
}

module.exports = { installTextMenu, textMenu };
