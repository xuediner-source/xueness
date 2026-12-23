export type PatchLine = { kind: "context" | "add" | "remove"; oldLine: number | null; newLine: number | null; text: string };
export type PatchHunk = { heading: string; lines: PatchLine[] };
export type ParsedPatch = { hunks: PatchHunk[]; binary: boolean };

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/u;

/** One file's unified diff. What comes before the first hunk (names, modes, hashes) is not content. */
export function parsePatch(patch: string): ParsedPatch {
  const hunks: PatchHunk[] = [];
  let hunk: PatchHunk | null = null, oldLine = 0, newLine = 0, leftOld = 0, leftNew = 0;
  for (const raw of patch.split("\n")) {
    const row = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (leftOld <= 0 && leftNew <= 0) {
      const start = HUNK.exec(row);
      if (start) {
        oldLine = Number(start[1]); newLine = Number(start[3]); leftOld = Number(start[2] ?? 1); leftNew = Number(start[4] ?? 1);
        hunk = { heading: start[5]!, lines: [] };
        hunks.push(hunk);
      }
      continue;
    }
    // "\ No newline at end of file" describes the line before it.
    if (!hunk || row.startsWith("\\")) continue;
    const text = row.slice(1);
    if (row.startsWith("+")) { hunk.lines.push({ kind: "add", oldLine: null, newLine: newLine++, text }); leftNew -= 1; }
    else if (row.startsWith("-")) { hunk.lines.push({ kind: "remove", oldLine: oldLine++, newLine: null, text }); leftOld -= 1; }
    else { hunk.lines.push({ kind: "context", oldLine: oldLine++, newLine: newLine++, text }); leftOld -= 1; leftNew -= 1; }
  }
  return { hunks, binary: !hunks.length && /^(?:Binary files .* differ|GIT binary patch)/mu.test(patch) };
}
