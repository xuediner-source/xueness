import { lstat, readdir } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { compileGlob, failure, hasUnrestrictedWorkspaceAccess, type ToolEnv, type ToolResult } from "@xueness/engine-tools";
import type { NativeOpsBinding, NativeOpsPermissionCheck, NativeOpsRawName } from "./types.ts";

const MAX_DENY_SCAN_FILES = 2000;
const RULE_RE = /^([a-z*][a-z0-9_]*\*?)(?:\(([\s\S]*)\))?$/;
const RULE_FAMILIES: Record<string, readonly string[]> = { read: ["read", "list", "glob", "grep"], edit: ["edit", "write"] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function ruleCovers(ruleTool: string, tool: string, kind: string): boolean {
  if (ruleTool === "*") return true;
  if (ruleTool.endsWith("*")) return tool.startsWith(ruleTool.slice(0, -1));
  return ruleTool === tool || ruleTool === kind || (RULE_FAMILIES[ruleTool]?.includes(kind) ?? false);
}

function pathMatchesSpec(spec: string | null, subject: string): boolean {
  if (spec === null) return true;
  if (spec.startsWith("~") || spec.startsWith("//")) return false;
  const normalized = subject === "." ? "" : subject.replaceAll("\\", "/").replace(/^\.\//, "");
  const trimmed = spec.replaceAll("\\", "/").replace(/\/+$/, "");
  const last = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  try {
    if (compileGlob(spec.replaceAll("\\", "/"), { backslashEscapes: true }).test(normalized)) return true;
    if (!last || /[*?[{]/.test(last)) return false;
    return compileGlob(trimmed.includes("/") ? `${trimmed}/**` : `**/${trimmed}/**`, { backslashEscapes: true }).test(normalized);
  } catch {
    return false;
  }
}

function extractSessionDenyRules(env: ToolEnv): { text: string; tool: string; spec: string | null }[] {
  const session = env.currentSession?.();
  if (!isRecord(session)) return [];
  const rawLists: unknown[] = [session.deny, session.permission_deny];
  if (isRecord(session.permission_rules)) rawLists.push(session.permission_rules.deny);
  if (isRecord(session.permissions)) rawLists.push(session.permissions.deny);
  const rules: { text: string; tool: string; spec: string | null }[] = [];
  for (const list of rawLists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (typeof entry !== "string") continue;
      const m = RULE_RE.exec(entry.trim());
      if (!m) continue;
      const spec = m[2] === undefined ? null : m[2].trim() || null;
      rules.push({ text: entry.trim(), tool: m[1]!, spec: spec === "*" ? null : spec });
    }
  }
  return rules;
}

type PermissionPreviewer = (req: NativeOpsPermissionCheck) => { behavior?: string; message?: string } | null;

function resolvePermissionPreviewer(env: ToolEnv, binding?: NativeOpsBinding): PermissionPreviewer | null {
  const envPerms = (env as { permissions?: { preview?(req: { tool: string; kind: string; subject: string; subjectKind: "path" }): { behavior?: string; message?: string } } }).permissions;
  if (envPerms && typeof envPerms.preview === "function") return (req) => envPerms.preview!(req);
  if (binding?.checkPermission) return (req) => binding.checkPermission!(req);
  return null;
}

async function walkRegularFiles(dir: string, limit: number): Promise<{ files: string[]; overflow: boolean }> {
  const files: string[] = [];
  const queue = [dir];
  let head = 0;
  while (head < queue.length) {
    const current = queue[head++]!;
    let entries: string[];
    try { entries = await readdir(current); } catch { continue; }
    for (const name of entries) {
      const full = join(current, name);
      try {
        const info = await lstat(full);
        if (info.isSymbolicLink()) continue;
        if (info.isDirectory()) queue.push(full);
        else if (info.isFile()) {
          files.push(full);
          if (files.length > limit) return { files, overflow: true };
        }
      } catch { /* skip unreadable entry */ }
    }
  }
  return { files, overflow: false };
}

function toDisplayRel(cwd: string, absPath: string): string {
  const rel = relative(resolve(cwd), resolve(absPath));
  if (!rel) return ".";
  return rel.split(sep).join("/");
}

/**
 * Enforces read-gate deny rules on `xops_copy`/`xops_move` sources and
 * file-scoped deny rules when `xops_replace`/`xops_remove`/`xops_move`/`xops_copy`
 * targets a directory.
 */
export async function checkNativeDenyRules(
  rawName: NativeOpsRawName,
  args: Record<string, unknown>,
  env: ToolEnv,
  binding?: NativeOpsBinding,
): Promise<ToolResult | null> {
  if (hasUnrestrictedWorkspaceAccess(env.roots)) return null;
  const preview = resolvePermissionPreviewer(env, binding);
  const sessionDeny = extractSessionDenyRules(env);
  if (!preview && !sessionDeny.length) return null;

  const toolName = `xops_${rawName}`;
  const checkOne = (kind: "read" | "write" | "edit", subject: string): ToolResult | null => {
    const checkTool = kind === "read" && (rawName === "copy" || rawName === "move") ? "read" : toolName;
    if (preview) {
      const decision = preview({ owner: env.owner, tool: checkTool, kind, subject, subjectKind: "path" });
      if (decision?.behavior === "deny") {
        return failure("permission_denied", decision.message ?? `${toolName} is denied on ${subject}`);
      }
    }
    for (const rule of sessionDeny) {
      if ((ruleCovers(rule.tool, toolName, kind) || ruleCovers(rule.tool, checkTool, kind)) && pathMatchesSpec(rule.spec, subject)) {
        return failure("permission_denied", `${toolName} is denied by the rule ${rule.text}`);
      }
    }
    return null;
  };

  const checkTarget = async (absTarget: string, kinds: readonly ("read" | "write" | "edit")[]): Promise<ToolResult | null> => {
    const baseRel = toDisplayRel(env.cwd, absTarget);
    for (const kind of kinds) {
      const refused = checkOne(kind, baseRel);
      if (refused) return refused;
    }
    let info;
    try { info = await lstat(absTarget); } catch { return null; }
    if (!info.isDirectory()) return null;
    const walked = await walkRegularFiles(absTarget, MAX_DENY_SCAN_FILES);
    for (const file of walked.files) {
      const rel = toDisplayRel(env.cwd, file);
      for (const kind of kinds) {
        const refused = checkOne(kind, rel);
        if (refused) return refused;
      }
    }
    if (walked.overflow) {
      return failure("permission_denied", `${toolName} on directory ${baseRel} exceeds the ${MAX_DENY_SCAN_FILES}-file policy verification bound; narrow the target path.`);
    }
    return null;
  };

  if (rawName === "copy" && typeof args.path === "string") {
    return await checkTarget(args.path, ["read"]);
  }
  if (rawName === "move" && typeof args.path === "string") {
    return await checkTarget(args.path, ["read", "write"]);
  }
  if (rawName === "remove" && typeof args.path === "string") {
    return await checkTarget(args.path, ["write"]);
  }
  if (rawName === "replace" && typeof args.path === "string") {
    return await checkTarget(args.path, ["edit"]);
  }
  return null;
}
