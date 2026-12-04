/**
 * Durable swarm state under `<state>/swarms/<id>/`: `swarm.json` (written
 * whole and atomically), `board.jsonl` (append-only, one post per line) and
 * the members' sessions in `sessions/`. A restart loses nothing: a torn last
 * board line is ignored on load (the A9 lesson — in-memory registries vanish).
 */
import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync, type Stats } from "node:fs";
import { join } from "node:path";
import { isDict, pyJsonDumps, pyJsonLoads } from "@xueness/contracts";
import { BOARD_MAX, type Post } from "./board.ts";
import type { SwarmThread } from "./channels.ts";
import type { JudgeChoice, MemberPlan } from "./plan.ts";

export type { SwarmThread };

export const SWARM_ID = /^swarm-[0-9a-f]{12}$/;
export const STATUSES = ["running", "paused", "interrupted", "stalled", "completed", "failed", "cancelled"] as const;
export type SwarmStatus = (typeof STATUSES)[number];
export const TERMINAL: ReadonlySet<SwarmStatus> = new Set(["completed", "failed", "cancelled"]);
export type MemberState = "active" | "waiting" | "done" | "killed";
export type FailureKind = "quota" | "error";
export type WakeMode = "mentions" | "any";

export interface SwarmChannel { name: string; topic: string; createdBy: string; archived?: boolean }
export interface Limits { maxActive: number; memberMaxSteps: number; memberMaxTurns: number; nudgeLimit: number; wallMinutes: number }
export interface MemberRecord extends MemberPlan {
  sessionId: string | null; state: MemberState;
  /** Highest board seq this member has been given. */
  delivered: number; turns: number; steps: number; summary: string; lastActiveAt: string | null; error: string | null;
  wakeMode?: WakeMode;
  waitSince?: number;
  failureKind?: FailureKind | null;
  forkFromSessionId?: string | null;
  addedBy?: string;
}
/** The verifier's grade for one acceptance criterion: what it checked itself, not what a member claimed. */
export interface CriterionResult { criterion: number; met: boolean; evidence: string }
export interface SwarmRecord {
  v: 1; id: string; parentSessionId: string; root: string; status: SwarmStatus; pauseReason: string | null;
  createdAt: string; updatedAt: string; startedAt: string; digest: string; goal: string; judge: JudgeChoice; limits: Limits;
  title?: string;
  channels?: SwarmChannel[];
  threads?: SwarmThread[];
  approvedOwns?: string[];
  approvedCommands?: string[];
  /** Models the user approved in the plan; a coordinator may only switch a member to one of these (or to inherit). */
  approvedModels?: { providerId: string; model: string | null }[];
  members: MemberRecord[]; monitor: { nudges: number; lastProgressSeq: number };
  /** The plan's done-contract, numbered from 1 in prompts and reports. */
  acceptance?: string[];
  verification: { verdict: "pass" | "fail"; findings: string; at: string; criteria?: CriterionResult[] } | null;
  outcome: { status: "completed" | "failed"; summary: string } | null;
  /** Status notices already shown to the parent conversation, by key. */
  noticed: Record<string, true>;
  /** The server process that runs this swarm; another process sharing the state directory leaves it alone. */
  ownerPid?: number;
}

export class SwarmStoreError extends Error { override name = "SwarmStoreError"; }

const QUOTA_RE = /RESOURCE_EXHAUSTED|quota|\b429\b|exhausted your capacity|rate.?limit|insufficient_quota/i;
export function classifyFailure(error: string | null | undefined): FailureKind | null {
  const msg = typeof error === "string" ? error.trim() : "";
  if (!msg) return null;
  return QUOTA_RE.test(msg) ? "quota" : "error";
}

export const swarmsDirectory = (stateDir: string): string => join(stateDir, "swarms");
export function swarmDirectory(stateDir: string, id: string): string {
  if (!SWARM_ID.test(id)) throw new SwarmStoreError("invalid swarm id");
  return join(swarmsDirectory(stateDir), id);
}
export const memberSessionsDirectory = (stateDir: string, id: string): string => join(swarmDirectory(stateDir, id), "sessions");

const SHARING_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const MAX_SWARM_CACHE = 256;
const MAX_BOARD_CACHE = 64;
const MAX_DIR_CACHE = 32;

const swarmCache = new Map<string, { key: string; record: SwarmRecord }>();
const boardCache = new Map<string, { key: string; posts: Post[] }>();
const dirCache = new Map<string, { key: string; ids: string[] }>();

function statKey(stat: Stats): string {
  return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
}

function lstatOrNull(path: string): Stats | null {
  try { return lstatSync(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

function setBounded<V>(cache: Map<string, V>, key: string, value: V, limit: number): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function refuseLink(path: string): void {
  const stat = lstatOrNull(path);
  if (stat?.isSymbolicLink()) throw new SwarmStoreError("swarm storage must not be a link");
}

function replaceFile(source: string, destination: string): void {
  const deadline = performance.now() + 500;
  let delayMs = 4;
  for (;;) {
    try {
      renameSync(source, destination);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (process.platform !== "win32" || !SHARING_CODES.has(code) || performance.now() >= deadline) throw error;
      const waitMs = Math.min(delayMs, Math.max(1, Math.ceil(deadline - performance.now())));
      delayMs = Math.min(delayMs * 2, 40);
      try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs); }
      catch { const until = performance.now() + waitMs; while (performance.now() < until) { /* sync fallback */ } }
    }
  }
}

export function writeAtomic(path: string, text: string): void {
  const bytes = Buffer.from(text, "utf8");
  const temporary = `${path}.${process.pid}.${Date.now()}.${randomBytes(6).toString("hex")}.tmp`;
  let fd: number | null = null;
  try {
    fd = openSync(temporary, "wx", 0o600);
    let offset = 0;
    while (offset < bytes.length) {
      const written = writeSync(fd, bytes, offset, bytes.length - offset);
      if (written <= 0) throw new SwarmStoreError("short write");
      offset += written;
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    replaceFile(temporary, path);
  } catch (error) {
    if (fd !== null) { try { closeSync(fd); } catch { /* best effort */ } }
    try { rmSync(temporary, { force: true }); } catch { /* best effort */ }
    throw error;
  }
}

export function swarmsDirStamp(stateDir: string): string | null {
  const stat = lstatOrNull(swarmsDirectory(stateDir));
  if (!stat) return null;
  if (stat.isSymbolicLink()) throw new SwarmStoreError("swarm storage must not be a link");
  return statKey(stat);
}

export function saveSwarm(stateDir: string, record: SwarmRecord): void {
  const root = swarmsDirectory(stateDir);
  const directory = swarmDirectory(stateDir, record.id);
  refuseLink(root); refuseLink(directory);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  record.updatedAt = new Date().toISOString();
  const path = join(directory, "swarm.json");
  writeAtomic(path, pyJsonDumps(record, { indent: 2 }));
  const stat = lstatOrNull(path);
  if (stat && !stat.isSymbolicLink()) setBounded(swarmCache, path, { key: statKey(stat), record: structuredClone(record) }, MAX_SWARM_CACHE);
  else swarmCache.delete(path);
  const cachedDir = dirCache.get(root);
  if (cachedDir && !cachedDir.ids.includes(record.id)) dirCache.delete(root);
}

function loadSwarmCached(stateDir: string, id: string): SwarmRecord {
  const path = join(swarmDirectory(stateDir, id), "swarm.json");
  const stat = lstatOrNull(path);
  if (!stat) { swarmCache.delete(path); throw new SwarmStoreError("swarm not found"); }
  if (stat.isSymbolicLink()) { swarmCache.delete(path); throw new SwarmStoreError("swarm storage must not be a link"); }
  const key = statKey(stat);
  const cached = swarmCache.get(path);
  if (cached && cached.key === key) {
    setBounded(swarmCache, path, cached, MAX_SWARM_CACHE);
    return cached.record;
  }
  let value: unknown;
  try { value = pyJsonLoads(readFileSync(path, "utf8")); } catch (error) {
    swarmCache.delete(path);
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new SwarmStoreError("swarm not found");
    throw new SwarmStoreError("swarm record is unreadable");
  }
  if (!isDict(value) || value.v !== 1 || value.id !== id || !Array.isArray(value.members) || !(STATUSES as readonly unknown[]).includes(value.status)) {
    swarmCache.delete(path);
    throw new SwarmStoreError("swarm record is invalid");
  }
  const record = value as unknown as SwarmRecord;
  setBounded(swarmCache, path, { key, record }, MAX_SWARM_CACHE);
  return record;
}

export function loadSwarm(stateDir: string, id: string): SwarmRecord {
  return structuredClone(loadSwarmCached(stateDir, id));
}

function listSwarmIds(stateDir: string): string[] {
  const root = swarmsDirectory(stateDir);
  const stat = lstatOrNull(root);
  if (!stat) { dirCache.delete(root); return []; }
  if (stat.isSymbolicLink()) throw new SwarmStoreError("swarm storage must not be a link");
  const key = statKey(stat);
  const cached = dirCache.get(root);
  if (cached && cached.key === key) {
    setBounded(dirCache, root, cached, MAX_DIR_CACHE);
    return cached.ids;
  }
  const ids = readdirSync(root).filter((entry) => SWARM_ID.test(entry));
  setBounded(dirCache, root, { key, ids }, MAX_DIR_CACHE);
  return ids;
}

/** Every readable swarm, newest first; unreadable ones are skipped. */
export function listSwarms(stateDir: string, limit = 200, filter?: (record: Readonly<SwarmRecord>) => boolean): SwarmRecord[] {
  const matched: SwarmRecord[] = [];
  for (const name of listSwarmIds(stateDir)) {
    try {
      const record = loadSwarmCached(stateDir, name);
      if (!filter || filter(record)) matched.push(record);
    } catch { /* skipped */ }
  }
  return matched.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit).map((record) => structuredClone(record));
}

export function readPosts(stateDir: string, id: string, after = 0): Post[] {
  const path = join(swarmDirectory(stateDir, id), "board.jsonl");
  const stat = lstatOrNull(path);
  if (!stat) { boardCache.delete(path); return []; }
  if (stat.isSymbolicLink()) { boardCache.delete(path); throw new SwarmStoreError("swarm storage must not be a link"); }
  const key = statKey(stat);
  const cached = boardCache.get(path);
  if (cached && cached.key === key) {
    setBounded(boardCache, path, cached, MAX_BOARD_CACHE);
    return after > 0 ? cached.posts.filter((post) => post.seq > after) : [...cached.posts];
  }
  let raw: string;
  try { raw = readFileSync(path, "utf8"); } catch (error) {
    boardCache.delete(path);
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const posts: Post[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let value: unknown;
    try { value = pyJsonLoads(line); } catch { continue; } // a torn last line from a crash
    if (!isDict(value) || typeof value.seq !== "number" || typeof value.from !== "string" || typeof value.text !== "string" || !isDict(value.to) || !Array.isArray(value.recipients)) continue;
    posts.push(value as unknown as Post);
  }
  posts.sort((a, b) => a.seq - b.seq);
  setBounded(boardCache, path, { key, posts }, MAX_BOARD_CACHE);
  return after > 0 ? posts.filter((post) => post.seq > after) : [...posts];
}

export function appendPost(stateDir: string, id: string, post: Post): void {
  const directory = swarmDirectory(stateDir, id);
  refuseLink(directory);
  if (post.seq > BOARD_MAX) throw new SwarmStoreError(`the board is full (${BOARD_MAX} posts)`);
  const path = join(directory, "board.jsonl");
  const before = lstatOrNull(path);
  if (before?.isSymbolicLink()) throw new SwarmStoreError("swarm storage must not be a link");
  const existingCache = boardCache.get(path);
  const cacheMatchesBefore = before === null ? existingCache === undefined : (existingCache !== undefined && existingCache.key === statKey(before));
  // One append handle that writes and syncs (Windows refuses fsync on a read-only handle).
  const fd = openSync(path, "a", 0o600);
  try { writeSync(fd, pyJsonDumps(post) + "\n"); fsyncSync(fd); } finally { closeSync(fd); }
  const after = lstatOrNull(path);
  if (after && !after.isSymbolicLink() && cacheMatchesBefore) {
    const posts = existingCache ? existingCache.posts : [];
    const copy = structuredClone(post);
    if (!posts.length || copy.seq >= posts[posts.length - 1]!.seq) posts.push(copy);
    else { posts.push(copy); posts.sort((a, b) => a.seq - b.seq); }
    setBounded(boardCache, path, { key: statKey(after), posts }, MAX_BOARD_CACHE);
  } else {
    boardCache.delete(path);
  }
}
