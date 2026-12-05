import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDict } from '@xueness/contracts';
import { isPyKeyError, isPyOSError, isPyValueError, type SessionStore } from '@xueness/sessions';
import { projectContextLens, sessionSummary } from './projection.ts';
import type { Row } from './types.ts';

const SESSION_FILE = /^[0-9a-f]{32}\.json$/;
const SESSION_ID = /^[0-9a-f]{32}$/;
const LIST_CONCURRENCY = 8;

type Summary = ReturnType<typeof sessionSummary>;
interface CachedSummary { mtimeMs: number; size: number; summary: Summary }

async function mapBounded<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export function createContextLensHttp(o: { store: SessionStore; enabled(id: string): boolean; owners?: ReadonlyMap<string, string>; live?(sid: string): Row | null; }) {
  const owns = (_method: string, p: readonly string[]) => p[0] === 'api' && p[1] === 'context-lens';
  const active = () => o.enabled('context_lens') && o.enabled('sessions');
  const disabled = (): [number, unknown] => [403, { error: 'context_lens plugin disabled or dependency unavailable', plugin: 'context_lens' }];
  const cache = new Map<string, CachedSummary>();
  return { routes: ['GET /api/context-lens/sessions', 'GET /api/context-lens/sessions/:id'], owns,
    async dispatch(method: string, p: readonly string[]): Promise<[number, unknown] | null> {
      if (!owns(method, p)) return null;
      if (!active()) return disabled();
      if (method !== 'GET') return [405, { error: 'method not allowed' }];
      if (p[2] !== 'sessions' || ![3, 4].includes(p.length)) return [404, { error: 'route not found' }];
      if (p.length === 4) {
        if (!SESSION_ID.test(p[3]!)) return [404, { error: 'session not found' }];
        try {
          const session = o.live?.(p[3]!) ?? await o.store.load(p[3]!);
          return active() ? [200, projectContextLens(session, o.owners)] : disabled();
        } catch (error) { if (isPyOSError(error) || isPyValueError(error)) return [404, { error: 'session unavailable' }]; throw error; }
      }
      const dir = typeof o.store.directory === 'string' && o.store.directory ? o.store.directory : null;
      let fileIds: string[] | null = null;
      if (dir) {
        try {
          const dirInfo = await lstat(dir);
          fileIds = dirInfo.isSymbolicLink() ? [] : (await readdir(dir)).filter(name => SESSION_FILE.test(name)).sort().map(name => name.slice(0, -5));
        } catch { fileIds = null; }
      }
      let loaded: (Summary | null)[];
      if (fileIds !== null) {
        const present = new Set(fileIds);
        for (const id of cache.keys()) if (!present.has(id)) cache.delete(id);
        loaded = await mapBounded(fileIds, LIST_CONCURRENCY, async (sid) => {
          if (!active()) return null;
          const live = o.live?.(sid);
          if (live) return sessionSummary(live);
          try {
            const info = await lstat(join(dir!, `${sid}.json`));
            if (info.isSymbolicLink() || !info.isFile()) return null;
            const hit = cache.get(sid);
            if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size) return hit.summary;
            const session = await o.store.load(sid);
            if (!isDict(session) || session.id !== sid || !Object.hasOwn(session, 'task') || !Object.hasOwn(session, 'status')) return null;
            const summary = sessionSummary(session);
            cache.set(sid, { mtimeMs: info.mtimeMs, size: info.size, summary });
            return summary;
          } catch (error) {
            if (isPyOSError(error) || isPyValueError(error) || isPyKeyError(error)) return null;
            if (error instanceof Error && 'code' in error && typeof (error as NodeJS.ErrnoException).code === 'string') return null;
            throw error;
          }
        });
      } else {
        const entries = await o.store.list();
        loaded = await mapBounded(entries, LIST_CONCURRENCY, async (row) => {
          if (!active()) return null;
          try { return sessionSummary(o.live?.(String(row.id)) ?? await o.store.load(String(row.id))); }
          catch (error) { if (isPyOSError(error) || isPyValueError(error) || isPyKeyError(error)) return null; throw error; }
        });
      }
      if (!active()) return disabled();
      const summaries = loaded.filter((row): row is Summary => row !== null);
      return [200, { sessions: summaries.sort((a, b) => b.lastAt.localeCompare(a.lastAt)) }];
    } };
}
