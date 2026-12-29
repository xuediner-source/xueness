'use strict';
/**
 * A program opened from the Dock gets launchd's PATH, which knows none of the folders Homebrew, Node or Python managers
 * use, so `brew` or `node` would not be found although they work in the person's terminal. The usual folders that exist
 * are put in front. Nothing is run to find out: a login shell can hang, or ask something.
 */
const { existsSync, readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

const PLAIN = new Set(['/usr/bin', '/bin', '/usr/sbin', '/sbin', '/usr/local/bin']);
const OWN = ['.local/bin', '.cargo/bin', '.bun/bin', '.deno/bin', 'go/bin', '.volta/bin', '.pyenv/shims', '.asdf/shims', '.local/share/mise/shims', '.rbenv/shims'];
const numbers = version => version.slice(1).split('.').map(Number);
const newer = (a, b) => { const x = numbers(a), y = numbers(b); return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]; };

/** The Node version nvm uses by default, or its newest one. */
function nvmNode(home, { read, list }) {
  const folder = join(home, '.nvm/versions/node');
  let versions; try { versions = list(folder).filter(name => /^v\d+\.\d+\.\d+$/.test(name)).sort(newer); } catch { return []; }
  let wanted = ''; try { wanted = read(join(home, '.nvm/alias/default')).trim().replace(/^v?/, 'v'); } catch { /* no default */ }
  const chosen = /^v\d/.test(wanted) ? versions.find(name => name === wanted || name.startsWith(wanted + '.')) : undefined;
  return chosen || versions[0] ? [join(folder, chosen || versions[0], 'bin')] : [];
}

function macPath({ path = '', home, exists = existsSync, read = file => readFileSync(file, 'utf8'), list = readdirSync }) {
  const parts = path.split(':').filter(Boolean);
  // Started from a terminal: the person's own order stays.
  if (parts.some(part => !PLAIN.has(part))) return path;
  const lines = file => { try { return read(file).split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('/')); } catch { return []; } };
  let named = []; try { named = list('/etc/paths.d').sort().flatMap(name => lines(join('/etc/paths.d', name))); } catch { /* none */ }
  const wanted = [...OWN.map(name => join(home, name)), ...nvmNode(home, { read, list }), '/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', ...lines('/etc/paths'), ...named];
  return [...new Set([...wanted.filter(folder => exists(folder)), ...parts])].join(':');
}

module.exports = { macPath };
