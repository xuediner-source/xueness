const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { homedir } = require('node:os');
const { EventEmitter } = require('node:events');
const { readyOrigin } = require('./security.cjs');
const { isPermissionsRequest } = require('./permissions.cjs');
const { isControlMessage } = require('./computer-control.cjs');
const { isHandMessage } = require('./hands.cjs');
const { macPath } = require('./mac-path.cjs');

const POSIX_GROUP_DRAIN_MS = 3000;
const TASKKILL_TIMEOUT_MS = 3000;
const MAX_LINE_BYTES = 65536;
const UPDATE_ACTIONS = new Set(['status', 'check', 'download', 'install', 'cancel']);
const UPDATE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function isUpdateRequest(message) {
  if (message.type !== 'update' || typeof message.id !== 'string' || !/^[a-f0-9]{32}$/.test(message.id)
    || !UPDATE_ACTIONS.has(message.action)) return false;
  const needsVersion = message.action === 'download' || message.action === 'install';
  const expectedKeys = needsVersion ? ['type', 'id', 'action', 'version'] : ['type', 'id', 'action'];
  return Object.keys(message).every(key => expectedKeys.includes(key))
    && expectedKeys.every(key => Object.hasOwn(message, key))
    && (!needsVersion || (typeof message.version === 'string' && UPDATE_VERSION.test(message.version)));
}

function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise(resolve => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener('exit', onExit);
      resolve(value);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once('exit', onExit);
  });
}

function processGroupExists(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

async function waitForProcessGroupExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (processGroupExists(pid)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await new Promise(resolve => setTimeout(resolve, Math.min(25, remaining)));
  }
  return true;
}

function killProcessGroup(pid) {
  try { process.kill(-pid, 'SIGKILL'); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
}

const STARTUP_LOG_LIMIT = 4000;
// A busy machine has been seen to need ~30 s for a cold start; leave headroom
// before treating a slow start as a failure.
const STARTUP_TIMEOUT_MS = 90000;

class Backend extends EventEmitter {
  constructor({ executable, args, env = {}, cwd, data, assets, node, playwright, iabUrl, iabToken }) {
    super(); this.config = { executable, args, env, cwd, data, assets, node, playwright, iabUrl, iabToken };
    this.token = randomBytes(32).toString('hex'); this.stopping = false; this.stopPromise = null; this.stdoutCleanup = null;
  }
  start() {
    const { executable, args, env, cwd, data, assets, node, playwright, iabUrl, iabToken } = this.config;
    const iabEnv = (typeof iabUrl === 'string' && iabUrl && typeof iabToken === 'string' && iabToken)
      ? { XUENESS_IAB_URL: iabUrl, XUENESS_IAB_TOKEN: iabToken }
      : {};
    this.child = spawn(executable, [...args, '--data', data, '--assets', assets], {
      cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true,
      env: { ...process.env, ...(process.platform === 'darwin' ? { PATH: macPath({ path: process.env.PATH, home: homedir() }) } : {}), ...env, XUENESS_DESKTOP_TOKEN: this.token, XUENESS_DESKTOP_HOST: '1',
        XUENESS_DESKTOP_NODE: node, XUENESS_DESKTOP_PLAYWRIGHT: playwright, ...iabEnv },
    });
    this.child.stdin.on('error', () => {});
    // Before `ready` no request has run, so the tail of startup stderr is kept
    // to explain a failed start. After `ready` request/model output never
    // enters desktop logs.
    let settled = false, startupLog = '';
    this.child.stderr.on('data', chunk => { if (!settled) startupLog = (startupLog + chunk.toString('utf8')).slice(-STARTUP_LOG_LIMIT); });
    return new Promise((resolve, reject) => {
      const fail = cause => {
        if (!settled) {
          settled = true; clearTimeout(timer);
          reject(Object.assign(new Error('Xueness backend did not start'), {
            startupLog: startupLog.trim(), spawnError: cause instanceof Error ? cause.code ?? cause.message : undefined,
            exitCode: typeof cause === 'number' ? cause : undefined, timedOut: cause === 'timeout',
            timeoutMs: cause === 'timeout' ? STARTUP_TIMEOUT_MS : undefined,
          }));
        } else if (!this.stopping) this.emit('failure');
      };
      const timer = setTimeout(() => { fail('timeout'); void this.stop(); }, STARTUP_TIMEOUT_MS);
      this.child.once('error', fail); this.child.once('exit', fail);
      const handleLine = line => {
        if (line.length > MAX_LINE_BYTES) return;
        let message; try { message = JSON.parse(line); } catch { return; }
        if (message.type === 'ready' && !settled) {
          try {
            this.origin = readyOrigin(message.url);
            process.env.XUENESS_BACKEND_ORIGIN = this.origin;
            settled = true; clearTimeout(timer); resolve(this.origin);
          } catch { fail(); }
        } else if (message.type === 'dialog' && typeof message.id === 'string' && /^[a-f0-9]{32}$/.test(message.id)) {
          this.emit('dialog', message);
        } else if (isPermissionsRequest(message)) {
          this.emit('permissions', message);
        } else if (isControlMessage(message)) {
          this.emit('computer-control', message);
        } else if (isHandMessage(message)) {
          this.emit('desktop-hand', message);
        } else if (isUpdateRequest(message)) {
          this.emit('update', message);
        } else if (message.type === 'update-policy' && typeof message.enabled === 'boolean'
          && (message.autoDownload === undefined || typeof message.autoDownload === 'boolean')
          && Object.keys(message).every(key => ['type', 'enabled', 'autoDownload'].includes(key))) {
          this.emit('update-policy', { enabled: message.enabled, autoDownload: message.autoDownload !== false });
        }
      };
      let chunks = [];
      let bufferedBytes = 0;
      let dropping = false;
      const emitBuffered = () => {
        if (dropping) {
          dropping = false;
          chunks = [];
          bufferedBytes = 0;
          return;
        }
        if (bufferedBytes === 0) return;
        const raw = Buffer.concat(chunks, bufferedBytes).toString('utf8').replace(/\r$/, '');
        chunks = [];
        bufferedBytes = 0;
        handleLine(raw);
      };
      const onStdoutData = chunk => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        let offset = 0;
        while (offset < buf.length) {
          const nl = buf.indexOf(0x0a, offset);
          if (nl === -1) {
            const tail = buf.subarray(offset);
            if (!dropping) {
              if (bufferedBytes + tail.length > MAX_LINE_BYTES) {
                dropping = true;
                chunks = [];
                bufferedBytes = 0;
              } else {
                chunks.push(tail);
                bufferedBytes += tail.length;
              }
            }
            break;
          }
          const part = buf.subarray(offset, nl);
          if (!dropping) {
            if (bufferedBytes + part.length > MAX_LINE_BYTES) {
              dropping = true;
              chunks = [];
              bufferedBytes = 0;
            } else if (part.length > 0) {
              chunks.push(part);
              bufferedBytes += part.length;
            }
          }
          emitBuffered();
          offset = nl + 1;
        }
      };
      const onStdoutEnd = () => { emitBuffered(); };
      const stdout = this.child.stdout;
      stdout.on('data', onStdoutData);
      stdout.once('end', onStdoutEnd);
      this.stdoutCleanup = () => {
        stdout.removeListener('data', onStdoutData);
        stdout.removeListener('end', onStdoutEnd);
        chunks = [];
        bufferedBytes = 0;
        dropping = false;
      };
    });
  }
  reply(message) {
    if (this.child?.stdin.writable) this.child.stdin.write(JSON.stringify(message)+'\n');
  }
  stop() {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    this.stopPromise = this._stopInternal();
    return this.stopPromise;
  }
  async _stopInternal() {
    if (this.origin && process.env.XUENESS_BACKEND_ORIGIN === this.origin) {
      delete process.env.XUENESS_BACKEND_ORIGIN;
    }
    const child = this.child;
    if (this.stdoutCleanup) { this.stdoutCleanup(); this.stdoutCleanup = null; }
    if (!child) return;
    if (child.exitCode === null && child.signalCode === null) {
      this.reply({ type: 'shutdown' });
      await waitForChildExit(child, 3000);
    }
    if (process.platform === 'win32') {
      if (child.exitCode === null && child.signalCode === null) {
        if (Number.isInteger(child.pid)) {
          await new Promise(resolve => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              clearTimeout(killTimer);
              resolve();
            };
            const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
            const killTimer = setTimeout(() => {
              try { killer.kill(); } catch {}
              finish();
            }, TASKKILL_TIMEOUT_MS);
            killTimer.unref?.();
            killer.once('exit', finish);
            killer.once('error', finish);
          });
        }
      }
    } else {
      if (Number.isInteger(child.pid)) {
        let childExited = child.exitCode !== null || child.signalCode !== null;
        if (!childExited) {
          // Kill only the backend first. POSIX workflow supervisors share its
          // group and use parent loss to terminate command groups they own.
          try { process.kill(child.pid, 'SIGKILL'); }
          catch (error) { if (error.code !== 'ESRCH') throw error; }
          await waitForChildExit(child, 1000);
          childExited = child.exitCode !== null || child.signalCode !== null;
        }
        // Desktop workflow launchers share the backend process group, while
        // each command runs in its own group. After a graceful host exit the
        // launchers need a short window to observe owner loss and SIGKILL any
        // TERM-resistant command groups before their shared group is reaped.
        if (!childExited || !await waitForProcessGroupExit(child.pid, POSIX_GROUP_DRAIN_MS)) {
          killProcessGroup(child.pid);
        }
      }
    }
    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
  }
}
module.exports = { Backend };
