/** Execution-input failures are not failed program assertions. */
import { isDict } from "@xueness/contracts";
import type { Row } from "@xueness/agent";

export function executionInputFailure(result: Row): boolean {
  const error = isDict(result.error) ? result.error : {};
  const code = String(result.error_code ?? error.code ?? "");
  return ["invalid_argument", "invalid_tool_arguments", "command_not_found", "command_prepare_failed"].includes(code)
    || /FullyQualifiedErrorId\s*:\s*InvalidEndOfLine|CommandNotFoundException|ParserError[^\n]*\n|syntax error near unexpected token/i.test(String(result.output ?? ""));
}

const CODE_PATH = /\.(?:[cm]?[jt]sx?|py|go|rs|[ch](?:pp)?|java|kt|cs|sh|ps1|rb|php|swift)$/i;

export function codeChangePaths(call: { name: string; input?: unknown }): string[] {
  if (!isDict(call.input)) return [];
  const name = call.name.toLowerCase();
  if (name === "write" || name === "edit") {
    const path = typeof call.input.path === "string" ? call.input.path : typeof call.input.file_path === "string" ? call.input.file_path : "";
    return path && CODE_PATH.test(path) ? [path] : [];
  }
  if (name === "apply_patch" || name === "applypatch") {
    const raw = typeof call.input.patch_text === "string" ? call.input.patch_text : typeof call.input.patch === "string" ? call.input.patch : typeof call.input.input === "string" ? call.input.input : "";
    const paths = [...raw.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map((match) => match[1]!.trim());
    if (!paths.length && typeof call.input.path === "string") paths.push(call.input.path);
    return paths.filter((path) => CODE_PATH.test(path));
  }
  return [];
}

export function codeChange(call: { name: string; input?: unknown }): boolean {
  return codeChangePaths(call).length > 0;
}
