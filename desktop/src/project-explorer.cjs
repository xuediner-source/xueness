const { realpath, stat } = require('node:fs/promises');
const { extname, isAbsolute, relative, resolve, sep } = require('node:path');
const { isOwnedUrl } = require('./security.cjs');

/**
 * Show a workspace, or a file in it, in the system file manager. The page names the place; the workspace has to be
 * one that the backend serves, and a file has to be really inside it. Any file can be shown; only documents, pictures,
 * sound and video are opened with the program made for them. For everything else opening could mean running it.
 */
const DOCUMENTS = new Set(('.png .apng .jpg .jpeg .jfif .gif .webp .avif .bmp .ico .svg .tif .tiff .heic .heif .psd .mp3 .wav .ogg .oga .opus .m4a .aac .flac .wma '
  + '.mp4 .m4v .webm .mov .ogv .mkv .avi .wmv .pdf .docx .xlsx .pptx .doc .xls .ppt .odt .ods .odp .rtf .epub .txt .md .markdown .csv .tsv .log .json .yaml .yml .toml .zip .7z .rar .tar .gz').split(' '));
function installProjectExplorer({ ipcMain, getWindow, getBackend, shell, fetchImpl = fetch, statImpl = stat, realpathImpl = realpath }) {
  /** `{ root }` for a workspace this window may show, else the refusal. */
  async function permitted(event, root) {
    const window = getWindow(), backend = getBackend();
    if (!window || window.isDestroyed() || event.sender !== window.webContents
        || event.senderFrame !== window.webContents.mainFrame
        || !isOwnedUrl(event.senderFrame?.url, backend?.origin)) return { ok: false, error: 'unavailable' };
    if (typeof root !== 'string' || !isAbsolute(root) || root.includes('\0')) return { ok: false, error: 'invalid-directory' };
    const options = { headers: { 'X-Xueness-Desktop-Token': backend.token }, redirect: 'error', signal: AbortSignal.timeout(5000) };
    const plugins = await fetchImpl(backend.origin + '/api/plugins', options);
    if (!plugins.ok) return { ok: false, error: 'unavailable' };
    const catalog = await plugins.json();
    if (!['desktop', 'files', 'sessions'].every(id => catalog.plugins?.some(plugin => plugin.id === id && plugin.effective === true))) {
      return { ok: false, error: 'plugin-disabled' };
    }
    const response = await fetchImpl(backend.origin + '/api/workspaces?path=' + encodeURIComponent(root), options);
    if (!response.ok) return { ok: false, error: 'directory-unavailable' };
    const selected = (await response.json()).picker?.path;
    const normalized = path => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
    if (typeof selected !== 'string' || normalized(selected) !== normalized(root) || !(await statImpl(selected)).isDirectory()) {
      return { ok: false, error: 'directory-unavailable' };
    }
    return { root: selected };
  }

  /** `{ target }`: the real place of a file in that workspace, else the refusal. */
  async function place(event, root, file) {
    const allowed = await permitted(event, root);
    if (!allowed.root) return allowed;
    if (typeof file !== 'string' || !file || file.length > 1024 || file.includes('\0') || isAbsolute(file)) return { ok: false, error: 'invalid-file' };
    const base = await realpathImpl(allowed.root), target = await realpathImpl(resolve(base, file)), inside = relative(base, target);
    return !inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside) ? { ok: false, error: 'invalid-file' } : { target };
  }
  ipcMain.handle('xueness:reveal-file', async (event, root, file) => {
    try {
      const found = await place(event, root, file);
      if (!found.target) return found;
      shell.showItemInFolder(found.target);
      return { ok: true };
    } catch { return { ok: false, error: 'open-failed' }; }
  });
  ipcMain.handle('xueness:open-file', async (event, root, file) => {
    try {
      const found = await place(event, root, file);
      if (!found.target) return found;
      // The real file decides: a link named a.png may lead to a program.
      if (!DOCUMENTS.has(extname(found.target).toLowerCase()) || !(await statImpl(found.target)).isFile()) return { ok: false, error: 'not-a-document' };
      return await shell.openPath(found.target) ? { ok: false, error: 'open-failed' } : { ok: true };
    } catch { return { ok: false, error: 'open-failed' }; }
  });

  ipcMain.handle('xueness:open-project', async (event, root) => {
    try {
      const allowed = await permitted(event, root);
      if (!allowed.root) return allowed;
      const error = await shell.openPath(allowed.root);
      return error ? { ok: false, error: 'open-failed' } : { ok: true };
    } catch { return { ok: false, error: 'open-failed' }; }
  });
}

module.exports = { DOCUMENTS, installProjectExplorer };
