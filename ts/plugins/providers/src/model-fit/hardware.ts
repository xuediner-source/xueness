/**
 * Hardware facts: card classes, usable memory, presets and manual targets. The class tables follow
 * Plinth's `plinth-engines/src/hwclass.rs` (Apache-2.0): NVIDIA by compute capability, AMD and Intel
 * by the driver's adapter name.
 */
import presets from "./data/hardware-presets.json" with { type: "json" };
import { GIB, MIB, type GpuInfo, type GpuVendor, type Hardware } from "./types.ts";

export function nvidiaClass(cc: string | null): string {
  const v = cc ? Number.parseFloat(cc) : Number.NaN;
  if (!Number.isFinite(v)) return "nvidia-unknown";
  if (v >= 12) return "blackwell";
  if (v >= 10) return "blackwell-dc";
  if (v >= 9) return "hopper";
  if (v >= 8.9) return "ada";
  if (v >= 8) return "ampere";
  if (v >= 7.5) return "turing";
  if (v >= 7) return "volta";
  if (v >= 6) return "pascal";
  return "nvidia-older";
}

export function amdClass(name: string): { klass: string; integrated: boolean } {
  if (/Instinct|\bMI\d{3}/i.test(name)) return { klass: "cdna", integrated: false };
  if (/RX\s*9\d{3}|R9\d{3}|W9\d{3}/i.test(name)) return { klass: "rdna4", integrated: false };
  if (/RX\s*7\d{3}|W7\d{3}/i.test(name)) return { klass: "rdna3", integrated: false };
  if (/RX\s*6\d{3}|W6\d{3}/i.test(name)) return { klass: "rdna2", integrated: false };
  if (/RX\s*5\d{3}|W5\d{3}/i.test(name)) return { klass: "rdna1", integrated: false };
  if (/\b\d{3,4}[MS]\b|Graphics/i.test(name)) return { klass: "amd-igpu", integrated: true };
  return { klass: "amd-unknown", integrated: false };
}

export function intelClass(name: string, vramBytes: number | null): { klass: string; integrated: boolean } {
  if (/Arc.*\bB\d{3}\b/i.test(name)) return { klass: "arc-bmg", integrated: false };
  if (/Arc.*\bA\d{3}M?\b/i.test(name)) return { klass: "arc-alchemist", integrated: false };
  if (/Arc/i.test(name) && vramBytes !== null && vramBytes >= 4 * GIB) return { klass: "arc-other", integrated: false };
  return { klass: "intel-igpu", integrated: true };
}

export function vendorOf(name: string): GpuVendor {
  if (/nvidia|geforce|quadro|tesla|rtx|gtx/i.test(name)) return "nvidia";
  if (/amd|radeon|instinct/i.test(name)) return "amd";
  if (/intel|arc|iris|uhd/i.test(name)) return "intel";
  if (/qualcomm|adreno/i.test(name)) return "qualcomm";
  if (/apple/i.test(name)) return "apple";
  return "other";
}

/** `nvidia-smi --query-gpu=name,memory.total,memory.free,driver_version,compute_cap --format=csv,noheader,nounits` */
export const NVIDIA_SMI_ARGS = ["--query-gpu=name,memory.total,memory.free,driver_version,compute_cap", "--format=csv,noheader,nounits"];

export function parseNvidiaSmi(csv: string): GpuInfo[] {
  return csv.split(/\r?\n/).map((line) => line.split(",").map((x) => x.trim())).filter((c) => c.length >= 5 && c[0]).map((c) => {
    const mib = (s: string | undefined) => { const n = Number(s); return Number.isFinite(n) && n > 0 ? n * MIB : null; };
    const cc = /^\d+\.\d+$/.test(c[4] ?? "") ? c[4]! : null;
    return { vendor: "nvidia", name: c[0]!, vramBytes: mib(c[1]), freeVramBytes: mib(c[2]), driver: c[3] || null, computeCap: cc, klass: nvidiaClass(cc), integrated: false, source: "nvidia-smi" } satisfies GpuInfo;
  });
}

/** Display adapters as Windows lists them (registry 64-bit memory size, adapter name). */
export function gpuFromAdapter(name: string, vramBytes: number | null, driver: string | null, source: string): GpuInfo {
  const vendor = vendorOf(name);
  const cls = vendor === "amd" ? amdClass(name) : vendor === "intel" ? intelClass(name, vramBytes) : vendor === "qualcomm" ? { klass: "adreno", integrated: true } : vendor === "nvidia" ? { klass: "nvidia-unknown", integrated: false } : { klass: "other", integrated: true };
  return { vendor, name, vramBytes, freeVramBytes: null, driver, computeCap: null, klass: cls.klass, integrated: cls.integrated, source };
}

/** Memory a launch can use: Plinth's reserves (512 MiB + 4 % of video memory; 15 % of RAM within 3–12 GiB). */
export function usableVram(gpu: GpuInfo): number {
  const total = gpu.vramBytes ?? 0;
  return total > 0 ? Math.max(0, total - (512 * MIB + total / 25)) : 0;
}

export function usableRam(hw: Hardware): number {
  const total = hw.ramBytes ?? 0;
  if (!total) return 0;
  return Math.max(0, total - Math.min(12 * GIB, Math.max(3 * GIB, total * 0.15)));
}

/** Discrete cards of the vendor that leads (a launch uses one backend). */
export function primaryGpus(hw: Hardware): GpuInfo[] {
  const discrete = hw.gpus.filter((g) => !g.integrated && (g.vramBytes ?? 0) > 0);
  if (!discrete.length) return [];
  const lead = [...discrete].sort((a, b) => (b.vramBytes ?? 0) - (a.vramBytes ?? 0))[0]!;
  return discrete.filter((g) => g.vendor === lead.vendor).sort((a, b) => (b.vramBytes ?? 0) - (a.vramBytes ?? 0));
}

/** The shared pool an integrated GPU or Apple silicon can use, when the machine has no discrete card. */
export function sharedGpuPool(hw: Hardware): number {
  if (primaryGpus(hw).length) return 0;
  if (hw.gpuPoolBytes) return hw.gpuPoolBytes;
  if (hw.unifiedMemory && hw.ramBytes) return Math.floor(hw.ramBytes * (hw.ramBytes > 36 * GIB ? 0.75 : 0.67));
  const igpu = hw.gpus.find((g) => g.integrated);
  return igpu && hw.ramBytes ? Math.floor(hw.ramBytes / 2) : 0;
}

interface PresetRow { id: string; label: string; labelEn: string; os: string; gpus: Array<{ name: string; vramMiB: number; cc?: string; vendor?: string }>; ramGiB: number | null; unified?: boolean; diskGiB?: number | null; note?: string; noteEn?: string }

/** Presets for the picker; label/note are Chinese, labelEn/noteEn English. */
export function presetList(): Array<{ id: string; label: string; labelEn: string; group: string; note: string | null; noteEn: string | null }> {
  return (presets.presets as PresetRow[]).map((p) => ({ id: p.id, label: p.label, labelEn: p.labelEn, group: p.id.split("-")[0] ?? "", note: p.note ?? null, noteEn: p.noteEn ?? null }));
}

export function presetHardware(id: string, ramOverrideGiB?: number | null): Hardware | null {
  const row = (presets.presets as PresetRow[]).find((p) => p.id === id);
  if (!row) return null;
  const ram = ramOverrideGiB ?? row.ramGiB;
  const gpus: GpuInfo[] = row.gpus.map((g) => {
    const vendor = (g.vendor as GpuVendor | undefined) ?? vendorOf(g.name);
    const base = vendor === "nvidia" ? { klass: nvidiaClass(g.cc ?? null), integrated: false } : vendor === "apple" ? { klass: "apple-m", integrated: true } : gpuFromAdapter(g.name, g.vramMiB * MIB, null, "preset");
    return { vendor, name: g.name, vramBytes: vendor === "apple" ? null : g.vramMiB * MIB, freeVramBytes: null, driver: null, computeCap: g.cc ?? null, klass: base.klass, integrated: base.integrated, source: "preset" };
  });
  return {
    id: `preset:${row.id}`, label: row.label, kind: "preset", os: row.os as Hardware["os"], arch: row.unified ? "arm64" : "x64", gpus,
    ramBytes: ram ? ram * GIB : null, freeRamBytes: null, unifiedMemory: !!row.unified, gpuPoolBytes: null,
    cpu: { name: null, cores: null, isa: [], isaKnown: false }, disk: { freeBytes: row.diskGiB ? row.diskGiB * GIB : null, kind: "unknown" }, npus: [],
    basis: "vendor", notes: row.note ? [{ code: "preset_note", params: { text: row.note, textEn: row.noteEn ?? row.note } }] : [],
  };
}

export interface ManualTarget { vramGiB: number[]; ramGiB: number; vendor: GpuVendor | "none"; computeCap?: string | null; os?: Hardware["os"]; unified?: boolean; klass?: string | null }

export function manualHardware(m: ManualTarget): Hardware {
  const vendor = m.vendor === "none" ? null : m.vendor;
  const gpus: GpuInfo[] = vendor && !m.unified ? m.vramGiB.filter((v) => v > 0).map((v, i) => ({
    vendor, name: `${vendor.toUpperCase()} #${i + 1}`, vramBytes: v * GIB, freeVramBytes: null, driver: null, computeCap: m.computeCap ?? null,
    klass: m.klass ?? (vendor === "nvidia" ? nvidiaClass(m.computeCap ?? null) : `${vendor}-unknown`), integrated: false, source: "manual",
  })) : m.unified ? [{ vendor: vendor ?? "apple", name: "Unified memory GPU", vramBytes: null, freeVramBytes: null, driver: null, computeCap: null, klass: m.klass ?? "apple-m", integrated: true, source: "manual" }] : [];
  return {
    id: "manual", label: "manual", kind: "manual", os: m.os ?? "unknown", arch: m.unified ? "arm64" : "x64", gpus, ramBytes: m.ramGiB * GIB, freeRamBytes: null,
    unifiedMemory: !!m.unified, gpuPoolBytes: null, cpu: { name: null, cores: null, isa: [], isaKnown: false }, disk: { freeBytes: null, kind: "unknown" }, npus: [], basis: "unknown", notes: [],
  };
}
