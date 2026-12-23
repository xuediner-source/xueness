import type { GraphCommit } from "./gitWorkbenchApi";

/** A line between the column it comes from and the column it goes to; a track keeps its look all the way. */
export type GraphLine = readonly [from: number, to: number, track: number];
export type GraphRow = {
  lane: number;
  track: number;
  /** Lines entering from the row above, and lines leaving to the row below. */
  into: GraphLine[];
  out: GraphLine[];
  width: number;
};
type Lane = { hash: string; track: number } | null;

/** `commits` are newest first with parents after their children, as `git log --topo-order` gives them. */
export function graphRows(commits: readonly GraphCommit[]): GraphRow[] {
  const lanes: Lane[] = [];
  let tracks = 0;
  const free = (): number => { const at = lanes.indexOf(null); return at < 0 ? lanes.length : at; };
  return commits.map((commit) => {
    const waiting = lanes.flatMap((item, index) => item?.hash === commit.hash ? [index] : []);
    const lane = waiting[0] ?? free(), track = lanes[lane]?.track ?? tracks++;
    const into = lanes.flatMap((item, index): GraphLine[] => item ? [[index, item.hash === commit.hash ? lane : index, item.track]] : []);
    for (const index of waiting) lanes[index] = null;
    const out = lanes.flatMap((item, index): GraphLine[] => item ? [[index, index, item.track]] : []);
    commit.parents.forEach((parent, order) => {
      // A branch goes straight on to its own next commit, even when another line is already waiting for it:
      // the two then meet at that commit. Only a merge's further parents join a line that is already there.
      const known = order === 0 ? -1 : lanes.findIndex((item) => item?.hash === parent);
      if (known >= 0) { out.push([lane, known, lanes[known]!.track]); return; }
      const at = order === 0 ? lane : free(), own = order === 0 ? track : tracks++;
      lanes[at] = { hash: parent, track: own };
      out.push([lane, at, own]);
    });
    while (lanes.length && !lanes[lanes.length - 1]) lanes.pop();
    return { lane, track, into, out, width: Math.max(lane + 1, ...into.map(([from]) => from + 1), ...out.map(([, to]) => to + 1)) };
  });
}

export type RefLabel = { kind: "head" | "branch" | "remote" | "tag"; name: string };

/** `%D`: `HEAD -> main, origin/main, tag: v1`. */
export function refLabels(refs: readonly string[], remotes: readonly string[]): RefLabel[] {
  return refs.flatMap((ref): RefLabel[] => {
    if (ref.startsWith("HEAD -> ")) return [{ kind: "head", name: ref.slice(8) }];
    if (ref === "HEAD") return [{ kind: "head", name: "HEAD" }];
    if (ref.startsWith("tag: ")) return [{ kind: "tag", name: ref.slice(5) }];
    if (ref.endsWith("/HEAD")) return [];
    return [{ kind: remotes.some((remote) => ref.startsWith(`${remote}/`)) ? "remote" : "branch", name: ref }];
  });
}
