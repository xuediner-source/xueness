/**
 * Read this machine's hardware without administrator rights. Every command is fixed (no user input
 * reaches a command line) and has a timeout; a probe that fails leaves its fields unknown.
 */
import { execFile } from "node:child_process";
import { readFileSync, readdirSync, statfsSync } from "node:fs";
import { arch as osArch, cpus, freemem, platform, totalmem } from "node:os";
import { join } from "node:path";
import { gpuFromAdapter, NVIDIA_SMI_ARGS, parseNvidiaSmi } from "./hardware.ts";
import { GIB, type GpuInfo, type Hardware, type Note } from "./types.ts";

export type Runner = (file: string, args: string[], timeoutMs: number, env?: Record<string, string>) => Promise<string | null>;

export const runCommand: Runner = (file, args, timeoutMs, env) => new Promise((resolve) => {
  execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: env ? { ...process.env, ...env } : process.env }, (error, stdout) => resolve(error ? null : String(stdout)));
});

/** One PowerShell call: adapters with their 64-bit registry memory size, disks, NPUs, CPU and AVX flags. */
export const WINDOWS_PROBE = String.raw`$ErrorActionPreference='SilentlyContinue'
$video=@(Get-CimInstance Win32_VideoController | ForEach-Object { @{ name=[string]$_.Name; driver=[string]$_.DriverVersion } })
$reg=@(Get-ChildItem 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}' | ForEach-Object { $p=Get-ItemProperty $_.PSPath; if($p.DriverDesc){ $m=$p.'HardwareInformation.qwMemorySize'; if($null -eq $m){ $m=$p.'HardwareInformation.MemorySize' }; if($m -is [byte[]]){ if($m.Length -ge 8){$m=[BitConverter]::ToUInt64($m,0)}elseif($m.Length -ge 4){$m=[BitConverter]::ToUInt32($m,0)}else{$m=$null} }; @{ desc=[string]$p.DriverDesc; mem=$m } } })
$drive=$env:XN_DRIVE; $kind=''
if($drive){ $n=(Get-Partition -DriveLetter $drive | Get-Disk).Number; $pd=Get-PhysicalDisk | Where-Object { $_.DeviceId -eq [string]$n } | Select-Object -First 1; if($pd){ $kind=([string]$pd.BusType)+'/'+([string]$pd.MediaType) } }
$npu=@(Get-CimInstance Win32_PnPEntity -Filter "PNPClass='ComputeAccelerator'" | ForEach-Object { @{ name=[string]$_.Name; maker=[string]$_.Manufacturer } })
$cpu=Get-CimInstance Win32_Processor | Select-Object -First 1
$isa=@{}
try { Add-Type -Namespace XnFit -Name K -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool IsProcessorFeaturePresent(uint f);'; $isa=@{ avx=[XnFit.K]::IsProcessorFeaturePresent(39); avx2=[XnFit.K]::IsProcessorFeaturePresent(40); avx512f=[XnFit.K]::IsProcessorFeaturePresent(41) } } catch {}
@{ video=$video; reg=$reg; disk=$kind; npu=$npu; cpu=@{ name=[string]$cpu.Name; cores=$cpu.NumberOfCores }; isa=$isa } | ConvertTo-Json -Depth 4 -Compress`;

interface WindowsProbe { video?: Array<{ name: string; driver: string }>; reg?: Array<{ desc: string; mem: number | null }>; disk?: string; npu?: Array<{ name: string; maker: string }>; cpu?: { name: string; cores: number }; isa?: Record<string, boolean> }

const asArray = <T>(v: T | T[] | undefined | null): T[] => v == null ? [] : Array.isArray(v) ? v : [v];

/** Present adapters joined with their registry memory sizes (stale driver keys of removed cards are dropped). */
export function parseWindowsProbe(json: string): { gpus: GpuInfo[]; disk: Hardware["disk"]["kind"]; npus: Hardware["npus"]; cpu: { name: string | null; cores: number | null; isa: string[]; isaKnown: boolean } } {
  const p = JSON.parse(json) as WindowsProbe;
  const reg = asArray(p.reg);
  const gpus = asArray(p.video).filter((v) => v.name && !/Basic Display|Remote Display|Hyper-V|Virtual/i.test(v.name)).map((v) => {
    const mem = reg.find((r) => r.desc === v.name)?.mem;
    return gpuFromAdapter(v.name, typeof mem === "number" && mem > 0 ? mem : null, v.driver || null, "windows-registry");
  });
  const d = (p.disk ?? "").toLowerCase();
  const disk = d.includes("nvme") ? "nvme" : d.includes("ssd") ? "ssd" : d.includes("hdd") ? "hdd" : "unknown";
  const isa = Object.entries(p.isa ?? {}).filter(([, on]) => on === true).map(([k]) => k);
  return {
    gpus, disk, npus: asArray(p.npu).filter((n) => n.name).map((n) => ({ vendor: n.maker || "unknown", name: n.name })),
    cpu: { name: p.cpu?.name || null, cores: typeof p.cpu?.cores === "number" ? p.cpu.cores : null, isa, isaKnown: Object.keys(p.isa ?? {}).length > 0 },
  };
}

function readText(path: string): string | null { try { return readFileSync(path, "utf8"); } catch { return null; } }

/** Linux: /proc and sysfs for RAM, CPU flags, AMD/Intel cards and accelerators. */
export function linuxFacts(root = "/"): { ram: number | null; available: number | null; cpu: Hardware["cpu"]; gpus: GpuInfo[]; npus: Hardware["npus"]; disk: Hardware["disk"]["kind"] } {
  const meminfo = readText(join(root, "proc/meminfo")) ?? "";
  const kb = (key: string) => { const m = new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(meminfo); return m ? Number(m[1]) * 1024 : null; };
  const cpuinfo = readText(join(root, "proc/cpuinfo")) ?? "";
  const flags = new Set((/^flags\s*:\s*(.*)$/m.exec(cpuinfo)?.[1] ?? "").split(/\s+/));
  const isa = ["avx", "avx2", "avx512f", "amx_tile"].filter((f) => flags.has(f));
  const gpus: GpuInfo[] = [];
  let entries: string[] = [];
  try { entries = readdirSync(join(root, "sys/class/drm")).filter((n) => /^card\d+$/.test(n)); } catch { /* no DRM */ }
  for (const card of entries) {
    const dev = join(root, "sys/class/drm", card, "device");
    const vendor = (readText(join(dev, "vendor")) ?? "").trim();
    if (vendor !== "0x1002" && vendor !== "0x8086") continue;
    const vram = Number((readText(join(dev, "mem_info_vram_total")) ?? "").trim()) || null;
    const name = (readText(join(dev, "product_name")) ?? "").trim() || (vendor === "0x1002" ? "AMD Radeon" : "Intel Graphics");
    gpus.push(gpuFromAdapter(name, vram, null, "sysfs"));
  }
  let npus: Hardware["npus"] = [];
  try { npus = readdirSync(join(root, "dev/accel")).map((n) => ({ vendor: "unknown", name: n })); } catch { /* none */ }
  return {
    ram: kb("MemTotal"), available: kb("MemAvailable"), gpus, npus, disk: "unknown",
    cpu: { name: /^model name\s*:\s*(.*)$/m.exec(cpuinfo)?.[1] ?? null, cores: cpus().length || null, isa, isaKnown: flags.size > 1 },
  };
}

export interface ProbeOptions { run?: Runner; diskPath?: string; platformOverride?: NodeJS.Platform }

export async function probeLocalHardware(options: ProbeOptions = {}): Promise<Hardware> {
  const run = options.run ?? runCommand;
  const plat = options.platformOverride ?? platform();
  const notes: Note[] = [];
  const archName = osArch() === "arm64" ? "arm64" : osArch() === "x64" ? "x64" : "other";
  const smi = await run("nvidia-smi", NVIDIA_SMI_ARGS, 8000);
  const nvidia = smi ? parseNvidiaSmi(smi) : [];
  let gpus: GpuInfo[] = [...nvidia];
  let ram: number | null = totalmem() || null;
  let free: number | null = freemem() || null;
  let cpu: Hardware["cpu"] = { name: cpus()[0]?.model ?? null, cores: cpus().length || null, isa: archName === "arm64" ? ["neon"] : [], isaKnown: archName === "arm64" };
  let npus: Hardware["npus"] = [];
  let diskKind: Hardware["disk"]["kind"] = "unknown";
  let unified = false, pool: number | null = null;
  if (plat === "win32") {
    const drive = /^([A-Za-z]):/.exec(options.diskPath ?? "")?.[1]?.toUpperCase();
    const out = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WINDOWS_PROBE], 20000, drive ? { XN_DRIVE: drive } : undefined);
    if (out) {
      try {
        const w = parseWindowsProbe(out.trim());
        gpus = [...nvidia, ...w.gpus.filter((g) => g.vendor !== "nvidia" || !nvidia.length)];
        npus = w.npus; diskKind = w.disk;
        cpu = { name: w.cpu.name ?? cpu.name, cores: w.cpu.cores ?? cpu.cores, isa: archName === "arm64" ? ["neon"] : w.cpu.isa, isaKnown: archName === "arm64" || w.cpu.isaKnown };
      } catch { notes.push({ code: "probe_failed", params: { what: "windows" } }); }
    } else notes.push({ code: "probe_failed", params: { what: "windows" } });
  } else if (plat === "linux") {
    const l = linuxFacts();
    ram = l.ram ?? ram; free = l.available ?? free; cpu = { ...l.cpu, isa: archName === "arm64" ? ["neon"] : l.cpu.isa, isaKnown: archName === "arm64" || l.cpu.isaKnown };
    gpus = [...nvidia, ...l.gpus]; npus = l.npus;
  } else if (plat === "darwin") {
    const brand = (await run("sysctl", ["-n", "machdep.cpu.brand_string"], 4000))?.trim() ?? null;
    const wired = Number((await run("sysctl", ["-n", "iogpu.wired_limit_mb"], 4000))?.trim());
    unified = archName === "arm64";
    if (unified) {
      pool = Number.isFinite(wired) && wired > 0 ? wired * 1024 * 1024 : null;
      if (!pool) notes.push({ code: "apple_pool_default" });
      gpus = [{ vendor: "apple", name: brand ?? "Apple silicon GPU", vramBytes: null, freeVramBytes: null, driver: null, computeCap: null, klass: "apple-m", integrated: true, source: "sysctl" }];
    }
    cpu = { ...cpu, name: brand ?? cpu.name };
  }
  if (!gpus.length) notes.push({ code: "no_gpu_found" });
  let diskFree: number | null = null;
  try { const s = statfsSync(options.diskPath ?? process.cwd()); diskFree = Number(s.bavail) * Number(s.bsize); } catch { /* unknown */ }
  if (gpus.some((g) => g.vendor === "nvidia") && !gpus.some((g) => g.computeCap)) notes.push({ code: "nvidia_cc_unknown" });
  return {
    id: "local", label: cpu.name ?? "this machine", kind: "local", os: plat === "win32" ? "windows" : plat === "darwin" ? "macos" : plat === "linux" ? "linux" : plat === "android" ? "android" : "unknown",
    arch: archName, gpus, ramBytes: ram, freeRamBytes: free, unifiedMemory: unified, gpuPoolBytes: pool, cpu,
    disk: { freeBytes: diskFree, kind: diskKind }, npus, basis: "measured", notes: ram && ram < 4 * GIB ? [...notes, { code: "very_low_ram" }] : notes,
  };
}
