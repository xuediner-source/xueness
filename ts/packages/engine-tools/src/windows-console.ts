/**
 * The pseudo-console hosts (`conhost.exe`) this process owns.
 *
 * Windows starts one per pseudo-terminal and ends it when the console is closed. node-pty forgets the console as soon
 * as its shell exits, and nothing it offers can close it afterwards, so the host of a shell that ended by itself would
 * stay until this application quits. Knowing which host belongs to which terminal lets `pty.ts` end exactly that one.
 */
import koffi from "koffi";

const SNAPSHOT_PROCESSES = 0x2;
const HOST_NAMES = new Set(["conhost.exe", "openconsole.exe"]);

type Entry = { dwSize: number; th32ProcessID: number; th32ParentProcessID: number; szExeFile: string };
let cached: ReturnType<typeof load> | null | undefined;

function load() {
  const kernel = koffi.load("kernel32.dll");
  const entry = koffi.struct("XuenessProcessEntry", {
    dwSize: "uint32", cntUsage: "uint32", th32ProcessID: "uint32", th32DefaultHeapID: "uintptr_t", th32ModuleID: "uint32",
    cntThreads: "uint32", th32ParentProcessID: "uint32", pcPriClassBase: "int32", dwFlags: "uint32", szExeFile: koffi.array("char16", 260, "String"),
  });
  const row = koffi.inout(koffi.pointer(entry));
  return {
    size: koffi.sizeof(entry),
    snapshot: kernel.func("__stdcall", "CreateToolhelp32Snapshot", "intptr_t", ["uint32", "uint32"]),
    first: kernel.func("__stdcall", "Process32FirstW", "int", ["intptr_t", row]),
    next: kernel.func("__stdcall", "Process32NextW", "int", ["intptr_t", row]),
    close: kernel.func("__stdcall", "CloseHandle", "int", ["intptr_t"]),
    self: kernel.func("__stdcall", "GetCurrentProcess", "intptr_t", []),
    terminate: kernel.func("__stdcall", "TerminateProcess", "int", ["intptr_t", "uint32"]),
  };
}

/** Process ids of the console hosts this process started. Empty elsewhere, and when Windows does not tell. */
export function ownConsoleHosts(): Set<number> {
  const found = new Set<number>();
  if (process.platform !== "win32") return found;
  if (cached === undefined) { try { cached = load(); } catch { cached = null; } }
  if (!cached) return found;
  const handle = cached.snapshot(SNAPSHOT_PROCESSES, 0) as number | bigint;
  if (Number(handle) === -1) return found;
  try {
    const entry = { dwSize: cached.size, th32ProcessID: 0, th32ParentProcessID: 0, szExeFile: "" } as Entry;
    for (let more = cached.first(handle, entry) as number; more; more = cached.next(handle, entry) as number) {
      if (entry.th32ParentProcessID === process.pid && HOST_NAMES.has(entry.szExeFile.toLowerCase())) found.add(entry.th32ProcessID);
    }
  } catch { /* what was found so far is still true */ } finally { cached.close(handle); }
  return found;
}

/** Ends one console host, if it is still one of ours. */
export function endConsoleHost(pid: number | undefined): void {
  if (pid === undefined || !ownConsoleHosts().has(pid)) return;
  try { process.kill(pid); } catch { /* it ended in between */ }
}

/** Ends this process now, without waiting for its threads. Returns only where that is not possible. */
export function endThisProcess(code: number): void {
  if (process.platform !== "win32") return;
  if (cached === undefined) { try { cached = load(); } catch { cached = null; } }
  cached?.terminate(cached.self(), Number.isInteger(code) ? code >>> 0 : 1);
}
