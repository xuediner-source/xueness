'use strict';
const { join } = require('node:path');
const { MAX_SCREENSHOT_BYTES, MAX_TYPE_DURATION_MS, IabError, clip, clampInt } = require('./iab-shared.cjs');
const { parseModifiers, parseKeyChord, sleepAbortable, isStaleContextError, withTimeout } = require('./iab-helpers.cjs');

function createInteraction({ state, actions, currentPolicy }) {
  async function captureScreenshot(tabId, opts = {}) {
    const tab = actions.requireTab(tabId);
    actions.stageTab?.(tab);
    let format = opts.format === 'jpeg' ? 'jpeg' : 'png';
    let quality = clampInt(opts.quality, 80, 10, 100);
    const fullPage = opts.fullPage === true;
    const maxBytes = Number.isSafeInteger(opts.maxBytes)
      ? Math.min(Math.max(opts.maxBytes, 1024), MAX_SCREENSHOT_BYTES)
      : MAX_SCREENSHOT_BYTES;
    const clipRect = opts.clip && typeof opts.clip === 'object'
      && [opts.clip.x, opts.clip.y, opts.clip.width, opts.clip.height].every(n => typeof n === 'number' && Number.isFinite(n))
      ? {
          x: Math.max(0, opts.clip.x),
          y: Math.max(0, opts.clip.y),
          width: Math.max(1, opts.clip.width),
          height: Math.max(1, opts.clip.height),
          scale: Number.isFinite(opts.clip.scale) && opts.clip.scale > 0 ? opts.clip.scale : 1,
        }
      : undefined;

    // Places in the picture have to be places on the page, also on a screen with two dots for one; and a window that is
    // minimized answers this way only.
    const capturePlain = async (fmt, qual) => {
      const view = tab.customViewport || tab.lastBounds;
      let image = null;
      // What was scrolled or changed a moment ago has to be painted first.
      await Promise.race([actions.engineRead(tab, '() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))').catch(() => {}), sleepAbortable(400)]);
      // A tab that has just been put where it can be painted has no picture for a moment.
      for (let attempt = 0; attempt < 8 && !image; attempt += 1) {
        const taken = await withTimeout(tab.webContents.capturePage(), 3000, 'screenshot unavailable').catch(() => null);
        if (taken && !taken.isEmpty()) image = taken; else await sleepAbortable(80);
      }
      if (!image) throw new IabError('screenshot unavailable', 500);
      const scale = view?.width ? image.getSize().width / view.width : 1;
      let sized = image;
      if (clipRect) {
        // A part is cut out of the view, as sharp as the screen has it.
        const x = Math.round(clipRect.x * scale), y = Math.round(clipRect.y * scale), whole = image.getSize();
        const width = Math.min(whole.width - x, Math.round(clipRect.width * scale)), height = Math.min(whole.height - y, Math.round(clipRect.height * scale));
        if (width < 1 || height < 1) throw new IabError('target is not visible', 409);
        sized = image.crop({ x, y, width, height });
      } else if (scale > 1) sized = image.resize({ width: view.width, quality: 'good' });
      return fmt === 'jpeg' ? sized.toJPEG(qual) : sized.toPNG();
    };

    const captureViaCdp = async (fmt, qual, beyond) => {
      const params = {
        format: fmt,
        ...(fmt === 'jpeg' ? { quality: qual } : {}),
        ...(beyond ? { captureBeyondViewport: true } : {}),
        // A part is named by its place in the document, not in the window.
        ...(clipRect ? { clip: { ...clipRect, x: clipRect.x + scrolled.scrollX, y: clipRect.y + scrolled.scrollY } } : {}),
      };
      const res = await actions.sendCdp(tab, 'Page.captureScreenshot', params, beyond ? 15000 : 5000);
      if (typeof res?.data !== 'string' || !res.data) throw new IabError('screenshot unavailable', 500);
      return Buffer.from(res.data, 'base64');
    };

    const captureFallback = async (fmt, qual) => {
      if (typeof tab.webContents.capturePage !== 'function') throw new IabError('screenshot unavailable', 500);
      const rect = clipRect
        ? {
            x: Math.max(0, Math.round(clipRect.x)),
            y: Math.max(0, Math.round(clipRect.y)),
            width: Math.max(1, Math.round(clipRect.width)),
            height: Math.max(1, Math.round(clipRect.height)),
          }
        : undefined;
      const image = rect ? await tab.webContents.capturePage(rect) : await tab.webContents.capturePage();
      return fmt === 'jpeg' ? image.toJPEG(qual) : image.toPNG();
    };

    const scrolled = clipRect ? await actions.collectTelemetry(tab) : { scrollX: 0, scrollY: 0 };
    const capture = (fmt, qual, beyond) => actions.withoutCursor(tab, () => take(fmt, qual, beyond));
    const take = async (fmt, qual, beyond) => {
      if ((opts.cssPixels === true || tab.stagedIn) && !beyond) { try { return await capturePlain(fmt, qual); } catch { /* the other way */ } }
      try { return await captureViaCdp(fmt, qual, beyond); }
      catch { return captureFallback(fmt, qual); }
    };

    let bytes = await capture(format, quality, fullPage);
    if (bytes.length > maxBytes) {
      for (const q of [80, 65, 50]) {
        format = 'jpeg';
        quality = q;
        bytes = await capture('jpeg', q, fullPage);
        if (bytes.length <= maxBytes) break;
      }
    }
    if (bytes.length > maxBytes && fullPage) {
      format = 'jpeg';
      bytes = await capture('jpeg', 65, false);
    }
    if (bytes.length > maxBytes) throw new IabError('screenshot exceeds the size limit', 413);

    const mimeType = format === 'jpeg' ? 'image/jpeg' : 'image/png';
    const dataBase64 = bytes.toString('base64');
    const serialized = actions.serializeTab(tab);
    const telemetry = await actions.collectTelemetry(tab);
    return {
      ok: true,
      tabId: tab.tabId,
      url: serialized.url,
      title: serialized.title,
      mimeType,
      dataBase64,
      imageDataUrl: `data:${mimeType};base64,${dataBase64}`,
      bytes: bytes.length,
      telemetry,
    };
  }

  async function evaluateTab(tabId, body = {}) {
    const tab = actions.requireTab(tabId);
    if (!currentPolicy({ fresh: true }).allowEvaluate) {
      throw new IabError('evaluate disabled by browser settings', 403);
    }
    if (typeof body.expression !== 'string' || !body.expression.trim() || body.expression.length > 32768) {
      throw new IabError('invalid expression', 400);
    }
    const timeoutMs = clampInt(body.timeoutMs, 5000, 200, 15000);
    const res = await actions.sendCdp(tab, 'Runtime.evaluate', {
      expression: body.expression,
      awaitPromise: body.awaitPromise !== false,
      returnByValue: body.returnByValue !== false,
      userGesture: body.userGesture === true,
      timeout: timeoutMs,
    }, timeoutMs + 2000);
    if (res?.exceptionDetails) {
      const msg = clip(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'evaluate failed', 500);
      return { ok: false, tabId: tab.tabId, error: msg, exceptionDetails: res.exceptionDetails };
    }
    const result = Object.hasOwn(res?.result || {}, 'value')
      ? res.result.value
      : (res?.result?.unserializableValue ?? res?.result?.description);
    return { ok: true, tabId: tab.tabId, result };
  }

  async function internalEvaluateTab(tabId, body = {}) {
    const tab = actions.requireTab(tabId);
    if (typeof body.expression !== 'string' || !body.expression.trim() || body.expression.length > 65536) {
      throw new IabError('invalid expression', 400);
    }
    const timeoutMs = clampInt(body.timeoutMs, 5000, 200, 15000);
    const returnByValue = body.returnByValue !== false;
    let res;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const contextId = await actions.ensureIsolatedWorld(tab);
      try {
        res = await actions.sendCdp(tab, 'Runtime.evaluate', {
          expression: body.expression,
          contextId,
          awaitPromise: body.awaitPromise !== false,
          returnByValue,
          userGesture: body.userGesture === true,
          timeout: timeoutMs,
        }, timeoutMs + 2000);
        break;
      } catch (err) {
        if (attempt === 0 && isStaleContextError(err)) {
          actions.clearIsolatedWorld(tab);
          continue;
        }
        throw err;
      }
    }
    if (res?.exceptionDetails) {
      const msg = clip(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'evaluate failed', 500);
      return { ok: false, tabId: tab.tabId, error: msg, exceptionDetails: res.exceptionDetails };
    }
    if (!returnByValue) {
      return {
        ok: true,
        tabId: tab.tabId,
        objectId: res?.result?.objectId || null,
        result: res?.result,
      };
    }
    const result = Object.hasOwn(res?.result || {}, 'value')
      ? res.result.value
      : (res?.result?.unserializableValue ?? res?.result?.description);
    return { ok: true, tabId: tab.tabId, result };
  }

  async function dispatchInput(tabId, body = {}, { signal } = {}) {
    const tab = actions.requireTab(tabId);
    const kind = body.kind;
    if (typeof kind !== 'string') throw new IabError('invalid input kind', 400);
    const modifiers = parseModifiers(body.modifiers);
    if (kind === 'click' || kind === 'move' || kind === 'down' || kind === 'up') {
      const x = Number(body.x);
      const y = Number(body.y);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 10000 || y < 0 || y > 10000) {
        throw new IabError('valid coordinates required', 400);
      }
      const button = ['left', 'right', 'middle'].includes(body.button) ? body.button : 'left';
      const clickCount = clampInt(body.clickCount, 1, 1, 3);
      if (kind === 'move') {
        await actions.sendCdp(tab, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
      } else if (kind === 'down') {
        await actions.sendCdp(tab, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount, modifiers });
      } else if (kind === 'up') {
        await actions.sendCdp(tab, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount, modifiers });
      } else {
        await actions.sendCdp(tab, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
        for (let step = 1; step <= clickCount; step += 1) {
          await actions.sendCdp(tab, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: step, modifiers });
          await actions.sendCdp(tab, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: step, modifiers });
        }
      }
    } else if (kind === 'wheel') {
      const x = Number.isFinite(Number(body.x)) ? Number(body.x) : 100;
      const y = Number.isFinite(Number(body.y)) ? Number(body.y) : 100;
      const deltaX = Number(body.deltaX ?? 0);
      const deltaY = Number(body.deltaY ?? 0);
      if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY) || Math.abs(deltaX) > 20000 || Math.abs(deltaY) > 20000) {
        throw new IabError('valid scroll delta required', 400);
      }
      await actions.sendCdp(tab, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY, modifiers });
    } else if (kind === 'key') {
      const spec = parseKeyChord(body.key);
      await actions.sendCdp(tab, 'Input.dispatchKeyEvent', {
        type: spec.text ? 'keyDown' : 'rawKeyDown',
        key: spec.key,
        code: spec.code,
        windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
        nativeVirtualKeyCode: spec.windowsVirtualKeyCode,
        modifiers: spec.modifiers,
        ...(spec.text ? { text: spec.text, unmodifiedText: spec.text } : {}),
      });
      await actions.sendCdp(tab, 'Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: spec.key,
        code: spec.code,
        windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
        nativeVirtualKeyCode: spec.windowsVirtualKeyCode,
        modifiers: spec.modifiers,
      });
    } else if (kind === 'type') {
      if (typeof body.text !== 'string' || body.text.length > 5000) throw new IabError('bounded text required', 400);
      const delayMs = clampInt(body.delayMs, 0, 0, 200);
      const chars = Array.from(body.text);
      const effectiveDelay = (delayMs > 0 && chars.length > 0 && chars.length <= 200)
        ? Math.min(delayMs, Math.floor(MAX_TYPE_DURATION_MS / chars.length))
        : 0;
      if (effectiveDelay > 0) {
        const deadline = Date.now() + MAX_TYPE_DURATION_MS;
        for (let i = 0; i < chars.length; i += 1) {
          if (signal?.aborted || state.disposed || tab.webContents?.isDestroyed?.()) {
            throw new IabError('input aborted', 499);
          }
          if (Date.now() >= deadline) {
            await actions.sendCdp(tab, 'Input.insertText', { text: chars.slice(i).join('') });
            break;
          }
          await actions.sendCdp(tab, 'Input.insertText', { text: chars[i] });
          if (i < chars.length - 1) {
            const remaining = Math.max(0, deadline - Date.now());
            const waitMs = Math.min(effectiveDelay, remaining);
            if (waitMs > 0) await sleepAbortable(waitMs, signal);
          }
        }
      } else {
        if (signal?.aborted || state.disposed) throw new IabError('input aborted', 499);
        await actions.sendCdp(tab, 'Input.insertText', { text: body.text });
      }
    } else {
      throw new IabError('invalid input kind', 400);
    }

    const serialized = actions.serializeTab(tab);
    const telemetry = await actions.collectTelemetry(tab);
    const openedTabs = actions.drainOpened(tab);
    return {
      ok: true,
      tabId: tab.tabId,
      url: serialized.url,
      title: serialized.title,
      telemetry,
      ...(openedTabs.length ? { openedTabs } : {}),
    };
  }

  return { captureScreenshot, evaluateTab, internalEvaluateTab, dispatchInput };
}

module.exports = { createInteraction };
