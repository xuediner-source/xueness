/** One file the turn changed, from the recorded edit/write/patch calls (not a live working-tree diff). */
export type TurnFileChange = { path: string; added: number; removed: number; hunks: Array<{ old: string; new: string }> };

const lines = (text: unknown): number => typeof text === "string" && text.length ? text.replace(/\n$/, "").split("\n").length : 0;

/** Sum the turn's successful file changes per path (edit, write, apply_patch). */
export function summarizeTurnChanges(calls: ReadonlyArray<{ name: string; ok: boolean; input?: Record<string, unknown> }>): TurnFileChange[] {
  const byPath = new Map<string, TurnFileChange>();
  const entry = (path: string) => byPath.get(path) ?? byPath.set(path, { path, added: 0, removed: 0, hunks: [] }).get(path)!;
  for (const call of calls) {
    if (!call.ok || !call.input) continue;
    const input = call.input, path = typeof input.file_path === "string" ? input.file_path : typeof input.path === "string" ? input.path : "";
    if ((call.name === "edit" || call.name === "write") && !path) continue;
    if (call.name === "edit") {
      const before = input.old_string ?? input.old, after = input.new_string ?? input.new;
      const change = entry(path); change.removed += lines(before); change.added += lines(after);
      if (typeof before === "string" && typeof after === "string" && change.hunks.length < 6) change.hunks.push({ old: before.slice(0, 2000), new: after.slice(0, 2000) });
    } else if (call.name === "write") {
      const change = entry(path); change.added += lines(input.content);
      if (typeof input.content === "string" && change.hunks.length < 6) change.hunks.push({ old: "", new: input.content.slice(0, 2000) });
    } else if (call.name === "apply_patch" && typeof input.patch_text === "string") {
      let current: TurnFileChange | null = null;
      for (const line of input.patch_text.split("\n")) {
        const header = /^\*\*\* (?:Add|Update|Delete) File:\s*(.+?)\s*$/.exec(line);
        if (header) { current = entry(header[1]!); continue; }
        if (!current || line.startsWith("+++") || line.startsWith("---") || line.startsWith("***")) continue;
        if (line.startsWith("+")) current.added += 1; else if (line.startsWith("-")) current.removed += 1;
      }
    }
  }
  return [...byPath.values()];
}
