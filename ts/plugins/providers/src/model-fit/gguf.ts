/**
 * GGUF header reader over a byte prefix. The caller grows the prefix (HTTP Range reads) until the
 * parser stops asking for more. Approach after Plinth's `plinth-hub/src/gguf.rs` (Apache-2.0).
 *
 * `full` reads every metadata key and the tensor table; `meta` stops at the first large tokenizer
 * table once the architecture is known (no tensor table, a few kilobytes instead of megabytes).
 */

export type GgufScalar = number | boolean | string;
export interface GgufArray { array: true; elemType: number; len: number; values: GgufValue[] | null }
export type GgufValue = GgufScalar | GgufArray;

export interface TensorInfo { name: string; dims: number[]; type: number; offset: number; elements: number; bytes: number }

export interface GgufHeader {
  version: number;
  metadata: Map<string, GgufValue>;
  tensors: TensorInfo[];
  /** Start of tensor data in the file (0 when the tensor table was not read). */
  dataOffset: number;
  partial: boolean;
}

export type ParseResult = { done: true; header: GgufHeader } | { done: false; need: number };

const KEEP_NUMERIC = 8192;
const KEEP_OTHER = 64;
const MAX_STRING = 1 << 24;

class Short extends Error { readonly need: number; constructor(need: number) { super("short"); this.need = need; } }

class Cursor {
  pos = 0;
  readonly view: DataView;
  readonly buf: Uint8Array;
  constructor(buf: Uint8Array) { this.buf = buf; this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); }
  need(n: number): void { if (this.pos + n > this.buf.length) throw new Short(this.pos + n); }
  u8(): number { this.need(1); return this.buf[this.pos++]!; }
  u16(): number { this.need(2); const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
  u32(): number { this.need(4); const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
  i32(): number { this.need(4); const v = this.view.getInt32(this.pos, true); this.pos += 4; return v; }
  u64(): number { this.need(8); const v = this.view.getBigUint64(this.pos, true); this.pos += 8; return Number(v); }
  i64(): number { this.need(8); const v = this.view.getBigInt64(this.pos, true); this.pos += 8; return Number(v); }
  f32(): number { this.need(4); const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; }
  f64(): number { this.need(8); const v = this.view.getFloat64(this.pos, true); this.pos += 8; return v; }
  skip(n: number): void { this.need(n); this.pos += n; }
  string(): string {
    const len = this.u64();
    if (len > MAX_STRING) throw new Error(`GGUF string of ${len} bytes`);
    this.need(len);
    const s = new TextDecoder().decode(this.buf.subarray(this.pos, this.pos + len));
    this.pos += len;
    return s;
  }
}

const FIXED: Record<number, number> = { 0: 1, 1: 1, 7: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 10: 8, 11: 8, 12: 8 };

function scalar(c: Cursor, type: number): GgufScalar {
  switch (type) {
    case 0: return c.u8();
    case 1: { const v = c.u8(); return v > 127 ? v - 256 : v; }
    case 2: return c.u16();
    case 3: { const v = c.u16(); return v > 32767 ? v - 65536 : v; }
    case 4: return c.u32();
    case 5: return c.i32();
    case 6: return c.f32();
    case 7: return c.u8() !== 0;
    case 10: return c.u64();
    case 11: return c.i64();
    case 12: return c.f64();
    default: throw new Error(`unknown GGUF value type ${type}`);
  }
}

function value(c: Cursor, type: number, depth: number): GgufValue {
  if (type === 8) return c.string();
  if (type !== 9) return scalar(c, type);
  if (depth >= 4) throw new Error("GGUF arrays nested too deep");
  const elemType = c.u32();
  const len = c.u64();
  if (len > 2 ** 36) throw new Error(`GGUF array of ${len} elements`);
  const size = FIXED[elemType];
  if (size !== undefined) {
    if (len > KEEP_NUMERIC) { c.skip(len * size); return { array: true, elemType, len, values: null }; }
    const values: GgufValue[] = [];
    for (let i = 0; i < len; i += 1) values.push(scalar(c, elemType));
    return { array: true, elemType, len, values };
  }
  if (elemType !== 8 && elemType !== 9) throw new Error(`unknown GGUF array element type ${elemType}`);
  const keep = len <= KEEP_OTHER;
  const values: GgufValue[] = [];
  for (let i = 0; i < len; i += 1) { const v = value(c, elemType, depth + 1); if (keep) values.push(v); }
  return { array: true, elemType, len, values: keep ? values : null };
}

/** (name, elements per block, bytes per block) of the ggml tensor types the pinned table knows. */
export const GGML_TYPES: Record<number, [string, number, number]> = {
  0: ["F32", 1, 4], 1: ["F16", 1, 2], 2: ["Q4_0", 32, 18], 3: ["Q4_1", 32, 20], 6: ["Q5_0", 32, 22], 7: ["Q5_1", 32, 24],
  8: ["Q8_0", 32, 34], 9: ["Q8_1", 32, 36], 10: ["Q2_K", 256, 84], 11: ["Q3_K", 256, 110], 12: ["Q4_K", 256, 144],
  13: ["Q5_K", 256, 176], 14: ["Q6_K", 256, 210], 15: ["Q8_K", 256, 292], 16: ["IQ2_XXS", 256, 66], 17: ["IQ2_XS", 256, 74],
  18: ["IQ3_XXS", 256, 98], 19: ["IQ1_S", 256, 50], 20: ["IQ4_NL", 32, 18], 21: ["IQ3_S", 256, 110], 22: ["IQ2_S", 256, 82],
  23: ["IQ4_XS", 256, 136], 24: ["I8", 1, 1], 25: ["I16", 1, 2], 26: ["I32", 1, 4], 27: ["I64", 1, 8], 28: ["F64", 1, 8],
  29: ["IQ1_M", 256, 56], 30: ["BF16", 1, 2], 34: ["TQ1_0", 256, 54], 35: ["TQ2_0", 256, 66], 39: ["MXFP4", 32, 17], 40: ["NVFP4", 64, 36],
};

export function ggmlTypeName(type: number): string { return GGML_TYPES[type]?.[0] ?? `type${type}`; }

/** llama.cpp `llama_ftype` names of `general.file_type`. */
const FILE_TYPES: Record<number, string> = {
  0: "F32", 1: "F16", 2: "Q4_0", 3: "Q4_1", 7: "Q8_0", 8: "Q5_0", 9: "Q5_1", 10: "Q2_K", 11: "Q3_K_S", 12: "Q3_K_M", 13: "Q3_K_L",
  14: "Q4_K_S", 15: "Q4_K_M", 16: "Q5_K_S", 17: "Q5_K_M", 18: "Q6_K", 19: "IQ2_XXS", 20: "IQ2_XS", 21: "Q2_K_S", 22: "IQ3_XS",
  23: "IQ3_XXS", 24: "IQ1_S", 25: "IQ4_NL", 26: "IQ3_S", 27: "IQ3_M", 28: "IQ2_S", 29: "IQ2_M", 30: "IQ4_XS", 31: "IQ1_M",
  32: "BF16", 36: "TQ1_0", 37: "TQ2_0", 38: "MXFP4_MOE",
};
export function fileTypeName(id: number): string | null { return FILE_TYPES[id] ?? null; }

function metaComplete(md: Map<string, GgufValue>): boolean {
  const arch = md.get("general.architecture");
  if (typeof arch !== "string") return false;
  return ["block_count", "embedding_length", "context_length"].every((k) => md.has(`${arch}.${k}`));
}

/**
 * Parse a GGUF prefix. `fileSize` (when known) sizes the last tensor of a type this table does not know.
 */
export function parseGguf(buf: Uint8Array, mode: "full" | "meta" = "full", fileSize: number | null = null): ParseResult {
  const c = new Cursor(buf);
  try {
    c.need(4);
    if (buf[0] !== 0x47 || buf[1] !== 0x47 || buf[2] !== 0x55 || buf[3] !== 0x46) throw new Error("not a GGUF file");
    c.pos = 4;
    const version = c.u32();
    if (version < 2 || version > 3) throw new Error(`unsupported GGUF version ${version}`);
    const tensorCount = c.u64();
    const kvCount = c.u64();
    if (tensorCount > 1_000_000 || kvCount > 1_000_000) throw new Error("implausible GGUF counts");
    const metadata = new Map<string, GgufValue>();
    for (let i = 0; i < kvCount; i += 1) {
      const key = c.string();
      const type = c.u32();
      if (mode === "meta" && type === 9 && metadata.has("general.architecture")) {
        // Peek at the array length: a big table after the architecture keys ends a quick read.
        const save = c.pos;
        c.u32();
        const len = c.u64();
        c.pos = save;
        if (len > 64 && (metaComplete(metadata) || key.startsWith("tokenizer."))) {
          metadata.set(key, { array: true, elemType: 8, len, values: null });
          return { done: true, header: { version, metadata, tensors: [], dataOffset: 0, partial: true } };
        }
      }
      metadata.set(key, value(c, type, 0));
    }
    if (mode === "meta") return { done: true, header: { version, metadata, tensors: [], dataOffset: 0, partial: true } };
    const raw: Array<Omit<TensorInfo, "bytes"> & { bytes: number | null }> = [];
    for (let i = 0; i < tensorCount; i += 1) {
      const name = c.string();
      const nDims = c.u32();
      if (nDims > 8) throw new Error(`tensor ${name} has ${nDims} dimensions`);
      const dims: number[] = [];
      for (let d = 0; d < nDims; d += 1) dims.push(c.u64());
      const type = c.u32();
      const offset = c.u64();
      const elements = dims.reduce((a, b) => a * b, 1);
      const info = GGML_TYPES[type];
      raw.push({ name, dims, type, offset, elements, bytes: info ? Math.ceil(elements / info[1]) * info[2] : null });
    }
    const alignment = Number(metadata.get("general.alignment") ?? 32) || 32;
    const dataOffset = Math.ceil(c.pos / alignment) * alignment;
    return { done: true, header: { version, metadata, tensors: sizeUnknown(raw, dataOffset, fileSize), dataOffset, partial: false } };
  } catch (error) {
    if (error instanceof Short) return { done: false, need: error.need };
    throw error;
  }
}

/** Tensors of a type the table does not know take the distance to the next tensor's offset. */
function sizeUnknown(raw: Array<Omit<TensorInfo, "bytes"> & { bytes: number | null }>, dataOffset: number, fileSize: number | null): TensorInfo[] {
  if (raw.every((t) => t.bytes !== null)) return raw as TensorInfo[];
  const byOffset = [...raw].sort((a, b) => a.offset - b.offset);
  const next = new Map<typeof raw[number], number>();
  byOffset.forEach((t, i) => { const after = byOffset[i + 1]; next.set(t, after ? after.offset : fileSize !== null ? fileSize - dataOffset : t.offset); });
  return raw.map((t) => ({ ...t, bytes: t.bytes ?? Math.max(0, (next.get(t) ?? t.offset) - t.offset) }));
}

/** Typed accessors over a header's metadata. */
export class GgufMeta {
  readonly arch: string | null;
  readonly header: GgufHeader;
  constructor(header: GgufHeader) {
    this.header = header;
    const a = header.metadata.get("general.architecture");
    this.arch = typeof a === "string" ? a : null;
  }
  get(key: string): GgufValue | undefined { return this.header.metadata.get(key); }
  num(key: string): number | null { const v = this.get(key); return typeof v === "number" ? v : typeof v === "boolean" ? Number(v) : null; }
  str(key: string): string | null { const v = this.get(key); return typeof v === "string" ? v : null; }
  archKey(suffix: string): GgufValue | undefined { return this.arch ? this.get(`${this.arch}.${suffix}`) : undefined; }
  archNum(suffix: string): number | null {
    const v = this.archKey(suffix);
    if (typeof v === "number") return v;
    if (v && typeof v === "object" && v.values) return Math.max(0, ...v.values.filter((x): x is number => typeof x === "number"));
    return null;
  }
  /** A per-layer value: an array of `n` entries, or one number repeated. */
  archPerLayer(suffix: string, n: number): number[] | null {
    const v = this.archKey(suffix);
    if (typeof v === "number") return new Array(n).fill(v);
    if (v && typeof v === "object" && v.values && v.len >= n) return v.values.slice(0, n).map((x) => typeof x === "number" ? x : Number(x) || 0);
    return null;
  }
  arrayLen(key: string): number | null { const v = this.get(key); return v && typeof v === "object" ? v.len : null; }
}
