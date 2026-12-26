import { accessSync, constants as fsConstants, statSync } from "node:fs";
import { basename, delimiter, join, win32 } from "node:path";

export type ShellDialect = "posix" | "powershell" | "cmd";

export interface BashShellProvider {
  dialect: "posix";
  executable: string;
  envOverlay: NodeJS.ProcessEnv;
  /** Windows folders with Bash's own programs (`ls`, `grep`, `sed`); a Bash that is started directly does not know them. */
  programs: string[];
}

export function resolveBashShell(
  executableOverride: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = isExecutable,
): BashShellProvider | undefined {
  const override = executableOverride.trim();
  if (override) {
    const executable = resolveExecutable(override, env, platform, exists);
    if (!executable || (platform === "win32" && isWindowsAppsPath(executable))) return undefined;
    return makeProvider(executable, platform, exists);
  }

  const executable = platform === "win32"
    ? resolveWindowsGitBash(env, exists)
    : resolvePosixBash(env, exists);
  return executable ? makeProvider(executable, platform, exists) : undefined;
}

function makeProvider(executable: string, platform: NodeJS.Platform, exists: (path: string) => boolean): BashShellProvider {
  return { dialect: "posix", executable, envOverlay: { GIT_EDITOR: "true", SHELL: executable }, programs: platform === "win32" ? bashPrograms(executable, exists) : [] };
}

/** `<root>\bin\bash.exe` or `<root>\usr\bin\bash.exe`: Git for Windows, its portable editions and MSYS2 share this layout. */
function bashPrograms(executable: string, exists: (path: string) => boolean): string[] {
  const root = win32.resolve(win32.dirname(executable), /\\usr\\bin\\[^\\]+$/i.test(executable) ? "..\\.." : "..");
  return ([["mingw64\\bin", "git.exe"], ["clangarm64\\bin", "git.exe"], ["mingw32\\bin", "git.exe"], ["usr\\bin", "sh.exe"]] as const)
    .filter(([folder, program]) => exists(win32.join(root, folder, program))).map(([folder]) => win32.join(root, folder));
}

function resolvePosixBash(env: NodeJS.ProcessEnv, exists: (path: string) => boolean): string | undefined {
  const candidates: string[] = [];
  if (env.SHELL && basename(env.SHELL) === "bash") candidates.push(env.SHELL);
  for (const directory of (env.PATH ?? "").split(delimiter).filter(Boolean)) candidates.push(join(directory, "bash"));
  candidates.push("/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash", "/opt/homebrew/bin/bash");
  return unique(candidates).find(exists);
}

function resolveWindowsGitBash(env: NodeJS.ProcessEnv, exists: (path: string) => boolean): string | undefined {
  const candidates: string[] = [];
  const programFiles = [getEnv(env, "ProgramW6432"), getEnv(env, "ProgramFiles"), getEnv(env, "ProgramFiles(x86)")].filter((value): value is string => Boolean(value));
  for (const root of unique(programFiles)) candidates.push(win32.join(root, "Git", "bin", "bash.exe"));

  // Only search PATH entries that point into Git for Windows; WindowsApps\bash.exe
  // can be the WSL app-execution alias and must never be selected implicitly.
  const pathValue = getEnv(env, "PATH") ?? "";
  for (const directory of pathValue.split(win32.delimiter).filter(Boolean)) {
    if (isWindowsAppsPath(directory)) continue;
    if (/\\git(?:\\|$)/i.test(`${directory}\\`)) candidates.push(win32.join(directory, "bash.exe"));
  }

  // Git's command-line install may expose git.exe under Git\cmd or Git\bin.
  for (const directory of pathValue.split(win32.delimiter).filter(Boolean)) {
    if (!/\\git\\(?:cmd|bin)\\?$/i.test(directory)) continue;
    const gitRoot = win32.resolve(directory, "..");
    candidates.push(win32.join(gitRoot, "bin", "bash.exe"));
  }
  return unique(candidates).find((candidate) => !isWindowsAppsPath(candidate) && exists(candidate));
}

function resolveExecutable(value: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, exists: (path: string) => boolean): string | undefined {
  if (platform !== "win32") {
    if (value.includes("/") && exists(value)) return value;
    return (env.PATH ?? "").split(delimiter).filter(Boolean).map((directory) => join(directory, value)).find(exists);
  }

  const normalized = value.replaceAll("/", "\\");
  const hasDirectory = normalized.includes("\\") || win32.isAbsolute(normalized);
  const names = /\.exe$/i.test(normalized) ? [normalized] : [`${normalized}.exe`];
  const candidates = hasDirectory
    ? names.map((name) => win32.isAbsolute(name) ? win32.normalize(name) : win32.resolve(name))
    : (getEnv(env, "PATH") ?? "").split(win32.delimiter).filter(Boolean).flatMap((directory) => names.map((name) => win32.join(directory, name)));
  return candidates.find((candidate) => !isWindowsAppsPath(candidate) && exists(candidate));
}

function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform === "win32") return true;
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function getEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key ? env[key] : undefined;
}

function isWindowsAppsPath(path: string): boolean {
  return /(?:^|[\\/])WindowsApps(?:[\\/]|$)/i.test(path);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
