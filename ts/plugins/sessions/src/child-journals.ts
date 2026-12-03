/** Read a counter field from each retained child journal without opening a writable store. */
import { lstatSync, readdirSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { isDict, pyJsonLoads } from "@xueness/contracts";
import { isLink, readRegularBytes } from "@xueness/sessions";

const SUBAGENT_PARENT = /^[0-9a-f]{32}$/;
const WORKFLOW_ACTORS = /^[0-9a-f]{32}-sessions$/;
const JOURNAL = /^[0-9a-f]{32}\.json$/;
const LAYOUTS = [
  ["subagent-sessions", SUBAGENT_PARENT],
  ["workflows", WORKFLOW_ACTORS],
  ["dynamic-workflows", WORKFLOW_ACTORS],
] as const;

function entries(directory: string): Dirent[] {
  if (isLink(directory)) return [];
  try { return readdirSync(directory, { withFileTypes: true }); } catch { return []; }
}

export function* childJournalCounters(stateDir: string, field: string, cutoff: number | null): Generator<Record<string, unknown> & { mtime: number }> {
  if (isLink(stateDir)) return;
  for (const [layout, pattern] of LAYOUTS) {
    const container = join(stateDir, layout);
    for (const group of entries(container)) {
      if (!group.isDirectory() || !pattern.test(group.name)) continue;
      const directory = join(container, group.name);
      for (const journal of entries(directory)) {
        if (!journal.isFile() || !JOURNAL.test(journal.name)) continue;
        const path = join(directory, journal.name);
        try {
          const stat = lstatSync(path);
          const mtime = stat.mtimeMs / 1000;
          if (!stat.isFile() || (cutoff !== null && mtime < cutoff)) continue;
          const row = pyJsonLoads(readRegularBytes(path).toString("utf8"), { lossless: true });
          if (isDict(row) && row.id === journal.name.slice(0, -5) && isDict(row[field])) yield { mtime, [field]: row[field] };
        } catch { /* An unreadable or removed journal does not hide its siblings. */ }
      }
    }
  }
}
