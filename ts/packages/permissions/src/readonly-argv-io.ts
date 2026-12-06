/**
 * Argv read-only policy, adapted from ZCode v3.15.1
 * apps/zcode-cli/packages/core/src/tool/handlers/bash-readonly-policy-argv-io.ts
 */
import type { ReadonlyCommandPart } from "./readonly-argv-types.ts";

const SAFE_ENV_ASSIGNMENTS = new Set([
  "ANTHROPIC_API_KEY",
  "BLOCK_SIZE",
  "BLOCKSIZE",
  "CGO_ENABLED",
  "CHARSET",
  "CI",
  "CLICOLOR",
  "CLICOLOR_FORCE",
  "COLORTERM",
  "COLUMNS",
  "DEBIAN_FRONTEND",
  "FORCE_COLOR",
  "GCC_COLORS",
  "GIT_TERMINAL_PROMPT",
  "GO111MODULE",
  "GOARCH",
  "GOEXPERIMENT",
  "GOOS",
  "GREP_COLOR",
  "GREP_COLORS",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "LC_TIME",
  "LINES",
  "LSCOLORS",
  "LS_COLORS",
  "NO_COLOR",
  "NODE_ENV",
  "PYTEST_DEBUG",
  "PYTEST_DISABLE_PLUGIN_AUTOLOAD",
  "PYTHONDONTWRITEBYTECODE",
  "PYTHONUNBUFFERED",
  "RUST_BACKTRACE",
  "RUST_LOG",
  "TERM",
  "TIME_STYLE",
  "TZ",
]);

/** A leading `NAME=value` whose name is on the read-only environment list. */
export function isSafeEnvAssignment(token: string): boolean {
  const eq = token.indexOf("=");
  if (eq <= 0 || token[eq - 1] === "+") return false;
  return SAFE_ENV_ASSIGNMENTS.has(token.slice(0, eq));
}

export function areEnvAssignmentsAllowed(commandPart: ReadonlyCommandPart): boolean {
  return commandPart.envAssignments.every((assignment) => {
    return assignment.name !== undefined && SAFE_ENV_ASSIGNMENTS.has(assignment.name);
  });
}

const SAFE_INPUT_REDIRECTS = new Set(["<", "<<", "<&", "<<<"]);

export function areRedirectsAllowed(commandPart: ReadonlyCommandPart): boolean {
  for (const redirect of commandPart.redirects) {
    if (isUnsafeDeviceRedirectTarget(redirect.target)) return false;
    if (redirect.operator === ">&" && /^\d+$/.test(redirect.target)) continue;
    if (redirect.target === "/dev/null") continue;
    if (SAFE_INPUT_REDIRECTS.has(redirect.operator)) {
      if (isUnsafeWindowsUncPath(redirect.target)) return false;
      continue;
    }
    return false;
  }
  return true;
}

function isUnsafeDeviceRedirectTarget(target: string): boolean {
  return /^\/dev\/(?:tcp|udp)\//.test(target);
}

export function isUnsafeWindowsUncPath(value: string): boolean {
  return /^(?:\/\/|\\\\)[^/\\]/.test(value);
}

export function stripSafeCommandWrappers(argv: readonly string[]): readonly string[] {
  let stripped = [...argv];
  for (;;) {
    if (stripped[0] === "command") {
      let index = 1;
      while (stripped[index] !== undefined && /^-p+$/.test(stripped[index] ?? "")) index += 1;
      if (stripped[index] === "--") index += 1;
      if (index >= stripped.length || stripped[index]?.startsWith("-")) return stripped;
      stripped = stripped.slice(index);
      continue;
    }
    if (stripped[0] === "builtin") {
      const index = stripped[1] === "--" ? 2 : 1;
      if (index >= stripped.length) return stripped;
      stripped = stripped.slice(index);
      continue;
    }
    if (stripped[0] === "noglob") {
      if (stripped.length <= 1) return stripped;
      stripped = stripped.slice(1);
      continue;
    }
    return stripped;
  }
}

/** Wrappers that run the rest of the line unchanged: their inner command decides. */
export function unwrapCommand(words: readonly string[]): string[] | null {
  const [head, ...rest] = words;
  if (head === "nohup") {
    if (rest[0] === "--") return rest.slice(1);
    return rest[0]?.startsWith("-") ? null : rest;
  }
  if (head === "time") {
    let i = 0;
    while (i < rest.length && (rest[i] === "-p" || rest[i] === "--portability")) i += 1;
    if (rest[i] === "--") i += 1;
    return rest[i]?.startsWith("-") ? null : rest.slice(i);
  }
  if (head === "nice") {
    let i = 0;
    while (i < rest.length && (rest[i] as string).startsWith("-") && rest[i] !== "--") {
      const arg = rest[i] as string;
      if (arg === "-n" || arg === "--adjustment") i += 2;
      else if (/^(?:-n-?\d+|--adjustment=-?\d+|-\d+)$/.test(arg)) i += 1;
      else return null;
    }
    if (rest[i] === "--") i += 1;
    return i <= rest.length ? rest.slice(i) : [];
  }
  if (head === "timeout") {
    let i = 0;
    while (i < rest.length && (rest[i] as string).startsWith("-") && rest[i] !== "--") {
      const arg = rest[i] as string;
      if (arg === "-s" || arg === "-k" || arg === "--signal" || arg === "--kill-after") i += 2;
      else if (/^(?:-[sk].+|--(?:signal|kill-after)=.+|--preserve-status|--foreground|--verbose|-v)$/.test(arg)) i += 1;
      else return null;
    }
    if (rest[i] === "--") i += 1;
    return i + 1 <= rest.length ? rest.slice(i + 1) : [];
  }
  if (head === "stdbuf") {
    let i = 0;
    while (i < rest.length && (rest[i] as string).startsWith("-") && rest[i] !== "--") {
      const arg = rest[i] as string;
      if (arg === "-i" || arg === "-o" || arg === "-e" || arg === "--input" || arg === "--output" || arg === "--error") i += 2;
      else if (/^(?:-[ioe].+|--(?:input|output|error)=.+)$/.test(arg)) i += 1;
      else return null;
    }
    if (rest[i] === "--") i += 1;
    return i <= rest.length ? rest.slice(i) : [];
  }
  return null;
}
