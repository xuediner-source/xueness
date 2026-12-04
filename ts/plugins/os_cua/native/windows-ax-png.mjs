// Pure Node.js PNG reader, cropper, and proportional downscaler (`node:zlib` only, zero native/npm deps).
import { deflateSync, inflateSync } from 'node:zlib';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PNG_PIXELS = 64_000_000;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.allocUnsafe(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.allocUnsafe(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function readPngSize(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width < 1 || height < 1) return null;
  return { width, height };
}

export function decodePngRgba(buf) {
  const size = readPngSize(buf);
  if (!size) return null;
  let bitDepth = 8, colorType = 6, interlace = 0;
  let offset = 8;
  const idatParts = [];
  let plte = null;
  let trns = null;

  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;
    const data = buf.subarray(dataStart, dataEnd);
    if (type === 'IHDR' && length >= 13) {
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
      if (bitDepth !== 8 || interlace !== 0) return null;
    } else if (type === 'PLTE') {
      plte = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : (colorType === 0 || colorType === 3) ? 1 : 0;
  if (!channels || !idatParts.length) return null;
  const { width, height } = size;
  if (width * height > MAX_PNG_PIXELS) return null;
  const stride = width * channels;
  const expectedLen = height * (stride + 1);
  let raw;
  try {
    raw = inflateSync(Buffer.concat(idatParts), { maxOutputLength: expectedLen });
  } catch {
    return null;
  }
  if (raw.length < expectedLen) return null;

  const decoded = new Uint8Array(height * stride);
  const bpp = channels;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 0; x < stride; x += 1) {
      const val = raw[srcRow + x];
      const a = x >= bpp ? decoded[dstRow + x - bpp] : 0;
      const b = y > 0 ? decoded[prevRow + x] : 0;
      const c = (x >= bpp && y > 0) ? decoded[prevRow + x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = val + a;
      else if (filter === 2) recon = val + b;
      else if (filter === 3) recon = val + ((a + b) >> 1);
      else if (filter === 4) recon = val + paeth(a, b, c);
      decoded[dstRow + x] = recon & 0xff;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  if (colorType === 6) {
    rgba.set(decoded);
  } else if (colorType === 2) {
    for (let i = 0, j = 0; i < decoded.length; i += 3, j += 4) {
      rgba[j] = decoded[i]; rgba[j + 1] = decoded[i + 1]; rgba[j + 2] = decoded[i + 2]; rgba[j + 3] = 255;
    }
  } else if (colorType === 4) {
    for (let i = 0, j = 0; i < decoded.length; i += 2, j += 4) {
      rgba[j] = rgba[j + 1] = rgba[j + 2] = decoded[i]; rgba[j + 3] = decoded[i + 1];
    }
  } else if (colorType === 0) {
    for (let i = 0, j = 0; i < decoded.length; i += 1, j += 4) {
      rgba[j] = rgba[j + 1] = rgba[j + 2] = decoded[i]; rgba[j + 3] = 255;
    }
  } else if (colorType === 3 && plte) {
    for (let i = 0, j = 0; i < decoded.length; i += 1, j += 4) {
      const idx = decoded[i];
      rgba[j] = plte[idx * 3] ?? 0;
      rgba[j + 1] = plte[idx * 3 + 1] ?? 0;
      rgba[j + 2] = plte[idx * 3 + 2] ?? 0;
      rgba[j + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}

export function encodePngRgba(width, height, rgba) {
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.allocUnsafe(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    const outStart = y * (stride + 1);
    raw[outStart] = 1; // Sub filter improves compression for UI captures
    const rowStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const prev = x >= 4 ? rgba[rowStart + x - 4] : 0;
      raw[outStart + 1 + x] = (rgba[rowStart + x] - prev) & 0xff;
    }
  }
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

export function cropRgba(img, region) {
  if (!img || img.width < 1 || img.height < 1) return null;
  const x = Math.max(0, Math.min(img.width - 1, Math.trunc(region.x)));
  const y = Math.max(0, Math.min(img.height - 1, Math.trunc(region.y)));
  const w = Math.max(1, Math.min(img.width - x, Math.trunc(region.width)));
  const h = Math.max(1, Math.min(img.height - y, Math.trunc(region.height)));
  if (x === 0 && y === 0 && w === img.width && h === img.height) {
    return { img, width: w, height: h, x, y, unchanged: true };
  }
  const out = new Uint8Array(w * h * 4);
  for (let row = 0; row < h; row += 1) {
    const srcOff = ((y + row) * img.width + x) * 4;
    out.set(img.rgba.subarray(srcOff, srcOff + w * 4), row * w * 4);
  }
  return { img: { width: w, height: h, rgba: out }, width: w, height: h, x, y, unchanged: false };
}

export function cropPng(buf, region) {
  const img = decodePngRgba(buf);
  if (!img) return null;
  const cropped = cropRgba(img, region);
  if (!cropped) return null;
  if (cropped.unchanged) return { png: buf, width: cropped.width, height: cropped.height, x: cropped.x, y: cropped.y };
  return { png: encodePngRgba(cropped.width, cropped.height, cropped.img.rgba), width: cropped.width, height: cropped.height, x: cropped.x, y: cropped.y };
}

function downscaleRgba(rgba, srcW, srcH, dstW, dstH) {
  const out = new Uint8Array(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let y = 0; y < dstH; y += 1) {
    const sy0 = Math.min(srcH - 1, Math.floor(y * scaleY));
    const sy1 = Math.min(srcH, Math.max(sy0 + 1, Math.ceil((y + 1) * scaleY)));
    for (let x = 0; x < dstW; x += 1) {
      const sx0 = Math.min(srcW - 1, Math.floor(x * scaleX));
      const sx1 = Math.min(srcW, Math.max(sx0 + 1, Math.ceil((x + 1) * scaleX)));
      let r = 0, g = 0, b = 0, a = 0, count = 0;
      for (let sy = sy0; sy < sy1; sy += 1) {
        const rowOff = sy * srcW * 4;
        for (let sx = sx0; sx < sx1; sx += 1) {
          const p = rowOff + sx * 4;
          r += rgba[p]; g += rgba[p + 1]; b += rgba[p + 2]; a += rgba[p + 3];
          count += 1;
        }
      }
      const dstP = (y * dstW + x) * 4;
      out[dstP] = Math.round(r / count);
      out[dstP + 1] = Math.round(g / count);
      out[dstP + 2] = Math.round(b / count);
      out[dstP + 3] = Math.round(a / count);
    }
  }
  return out;
}

export function isBlankRgba(img) {
  if (!img || img.width < 1 || img.height < 1) return false;
  const { width, height, rgba } = img;
  // Skip typical window titlebar/frame borders on full captures; check all pixels on small images.
  const insetX = width >= 64 ? Math.min(16, Math.floor(width / 12)) : 0;
  const insetTop = height >= 80 ? Math.min(42, Math.floor(height / 3)) : 0;
  const insetBottom = height >= 64 ? Math.min(16, Math.floor(height / 12)) : 0;
  const x0 = insetX;
  const x1 = Math.max(x0 + 1, width - insetX);
  const y0 = insetTop;
  const y1 = Math.max(y0 + 1, height - insetBottom);
  const stepX = Math.max(1, Math.floor((x1 - x0) / 32));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 32));
  const base = (y0 * width + x0) * 4;
  const r0 = rgba[base], g0 = rgba[base + 1], b0 = rgba[base + 2], a0 = rgba[base + 3];
  for (let y = y0; y < y1; y += stepY) {
    const rowOff = y * width * 4;
    for (let x = x0; x < x1; x += stepX) {
      const p = rowOff + x * 4;
      if (rgba[p] !== r0 || rgba[p + 1] !== g0 || rgba[p + 2] !== b0 || rgba[p + 3] !== a0) {
        return false;
      }
    }
  }
  return true;
}

export function isBlankPng(buf) {
  const raw = Buffer.isBuffer(buf)
    ? buf
    : (buf instanceof Uint8Array ? Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength) : null);
  if (!raw) return false;
  let img;
  try { img = decodePngRgba(raw); } catch { return false; }
  return isBlankRgba(img);
}

export function fitPng(buf, maxBase64Len, preDecoded = null) {
  const b64Len = (len) => Math.ceil(len / 3) * 4;
  const initialSize = readPngSize(buf);
  if (!initialSize) return null;
  if (b64Len(buf.length) <= maxBase64Len) {
    return { pngBase64: buf.toString('base64'), width: initialSize.width, height: initialSize.height };
  }
  const img = preDecoded && preDecoded.width === initialSize.width && preDecoded.height === initialSize.height
    ? preDecoded
    : decodePngRgba(buf);
  if (!img) return null;
  let w = img.width, h = img.height, rgba = img.rgba;
  for (let step = 0; step < 8; step += 1) {
    const nextW = Math.max(1, Math.floor(w * 0.78));
    const nextH = Math.max(1, Math.floor(h * 0.78));
    if (nextW === w && nextH === h) break;
    rgba = downscaleRgba(rgba, w, h, nextW, nextH);
    w = nextW; h = nextH;
    const encoded = encodePngRgba(w, h, rgba);
    if (b64Len(encoded.length) <= maxBase64Len) {
      return { pngBase64: encoded.toString('base64'), width: w, height: h };
    }
  }
  return null;
}
