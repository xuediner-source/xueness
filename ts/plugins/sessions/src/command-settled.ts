/**
 * A run answers its command when the turn is over. A browser opens at most six connections to one address, so a page that
 * gave each of its runs one of them could load nothing any more: no conversation, no view, not even its own files.
 *
 * `POST …/commands?detach=1` answers a run that is under way with `{ status: "running" }`; what goes wrong at the start is
 * still answered directly. `GET /api/sessions/commands/settled` then waits for any of the named commands, in one request.
 */
import { PyValueError } from "@xueness/contracts";
import type { SessionReply } from "./http-api.ts";
import { waitLive } from "./live-api.ts";
import { SID, type Row } from "./queue-types.ts";

export const COMMANDS_SETTLED_SCHEMA = "xueness.commands-settled.v1";
/** Long enough for a refusal to come back as the answer itself. */
const START_MS = 600, STEP_MS = 50, MAX_NAMED = 32, MAX_WAIT_MS = 25_000;
const COMMAND_ID = /^[A-Za-z0-9_-]{8,128}$/;

const waiters = new Set<() => void>();
/** Called whenever a command of this process has got its answer. */
export function commandSettled(): void { for (const wake of [...waiters]) wake(); }

export const asksDetached = (query: Row): boolean => (Array.isArray(query.detach) ? query.detach[0] : query.detach) === "1";
export const wantsDetached = (method: string, query: Row, data: unknown): boolean => method === "POST" && asksDetached(query) && (data as Row | null)?.type === "run";

/** The answer itself when it comes soon, otherwise `names` and that it is under way. */
export async function detachedAnswer(work: Promise<SessionReply | null>, names: Row, underWay: () => boolean): Promise<SessionReply | null> {
  let settled = false;
  const done = work.finally(() => { settled = true; });
  done.catch(() => { /* the claim was saved; whoever asks for it later is told how it ended */ });
  for (let waited = 0; !settled && (waited < START_MS || !underWay()); waited += STEP_MS) await Promise.race([done.catch(() => null), waitLive(STEP_MS)]);
  return settled ? done : [202, { ...names, status: "running" }];
}

export const ownsSettled = (method: string, parts: readonly string[]): boolean => method === "GET" && parts.length === 4 && parts[1] === "sessions" && parts[2] === "commands" && parts[3] === "settled";

function named(query: Row): [sid: string, commandId: string][] {
  const raw: unknown[] = Array.isArray(query.command) ? query.command : query.command === undefined ? [] : [query.command];
  const rows = raw.map((item): [string, string] => { const at = typeof item === "string" ? item.indexOf(".") : -1; return at < 0 ? ["", ""] : [(item as string).slice(0, at), (item as string).slice(at + 1)]; });
  if (!rows.length || rows.length > MAX_NAMED || rows.some(([sid, id]) => !SID.test(sid) || !COMMAND_ID.test(id))) throw new PyValueError("name 1..32 commands as <session id>.<command id>");
  return rows;
}

/** `ask` reads the stored answer of a command that this process is not handling. */
export async function settledCommands(query: Row, signal: AbortSignal | undefined, handling: (sid: string, commandId: string) => boolean, ask: (sid: string, commandId: string) => Promise<SessionReply | null>): Promise<SessionReply> {
  let rows: [string, string][];
  try { rows = named(query); } catch (error) { return [400, { error: (error as Error).message }]; }
  const wanted = Number(Array.isArray(query.wait) ? query.wait[0] : query.wait ?? 0), deadline = Date.now() + Math.min(MAX_WAIT_MS, Number.isFinite(wanted) && wanted > 0 ? wanted : 0);
  for (;;) {
    const over = rows.filter(([sid, id]) => !handling(sid, id)), settled: Row[] = [];
    for (const [sessionId, commandId] of over) {
      const reply = await ask(sessionId, commandId);
      if (!reply || reply[0] !== 200) return reply ?? [404, { error: "not found" }];
      settled.push({ sessionId, commandId, result: (reply[1] as Row).result ?? "unknown" });
    }
    const left = deadline - Date.now();
    if (settled.length || left <= 0 || signal?.aborted) return [200, { schema: COMMANDS_SETTLED_SCHEMA, settled }];
    const wake = new AbortController(), listen = (): void => wake.abort();
    waiters.add(listen);
    signal?.addEventListener("abort", listen, { once: true });
    // One may have settled between the look above and this line.
    if (rows.every(([sid, id]) => handling(sid, id))) await waitLive(left, wake.signal);
    waiters.delete(listen);
    signal?.removeEventListener("abort", listen);
  }
}
