/**
 * How a tool row names a file: the file name first, then its folder relative
 * to the workspace (ZCode "Editing cart.js", Qoder "Read file cart.js"). A long
 * absolute path used to be truncated at the end, which hid the file name.
 */
export type ToolPathDisplay = { name: string; dir: string; full: string };

const slashes = (value: string): string => value.replace(/\\/g, '/').replace(/(.)\/+$/, '$1');

export function toolPathDisplay(path: string, root?: string | null): ToolPathDisplay {
  const p = slashes(path), r = root ? slashes(root) : '';
  const windows = /^[A-Za-z]:\//.test(p) || /^[A-Za-z]:\//.test(r);
  const same = (a: string, b: string) => windows ? a.toLowerCase() === b.toLowerCase() : a === b;
  let relative = p;
  // The workspace itself is named by its folder (the project name), not ".".
  if (r && same(p, r)) return { name: r.slice(r.lastIndexOf('/') + 1) || r, dir: '', full: path };
  else if (r && p.length > r.length && p[r.length] === '/' && same(p.slice(0, r.length), r)) relative = p.slice(r.length + 1);
  const cut = relative.lastIndexOf('/');
  const name = cut >= 0 ? relative.slice(cut + 1) : relative;
  return { name: name || relative, dir: cut > 0 ? relative.slice(0, cut) : cut === 0 ? '/' : '', full: path };
}

/** Tools whose rows only look at the workspace; consecutive successful ones fold into one line. */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(['read', 'list', 'glob', 'grep']);

export type WorkItem<Row> = { kind: 'row'; row: Row } | { kind: 'group'; rows: Row[] };

/**
 * Folds runs of two or more groupable rows (ZCode "Explored 3 items"). Rows that
 * failed, wait for approval or still run stay on their own line, so nothing
 * that needs attention is hidden.
 */
export function groupWorkRows<Row>(rows: readonly Row[], groupable: (row: Row) => boolean): WorkItem<Row>[] {
  const items: WorkItem<Row>[] = [];
  let run: Row[] = [];
  const flush = () => {
    if (run.length >= 2) items.push({ kind: 'group', rows: run });
    else for (const row of run) items.push({ kind: 'row', row });
    run = [];
  };
  for (const row of rows) {
    if (groupable(row)) { run.push(row); continue; }
    flush();
    items.push({ kind: 'row', row });
  }
  flush();
  return items;
}
