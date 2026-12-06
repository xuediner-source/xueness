/**
 * `poll` and `reply`. Polling turns allowlisted chat text into pending local
 * sessions (never a model or tool grant); a reply needs explicit confirmation
 * and an allowlisted chat. Each inbox key is `channel:update_id`, and the
 * session is saved before the inbox acknowledges it, so a retry reconciles.
 */
import { isDict, isPyIntValue, pyLen, PyValueError, pyStr } from "@xueness/contracts";
import type { FileLockProvider, SessionStore } from "@xueness/sessions";
import { isDirectory, loadState, withConfigLock, writeState } from "./store.ts";
import { botRequest, type BotTransport } from "./telegram.ts";

type Row = Record<string, unknown>;
export interface InboxOptions {
  stateDir: string;
  store: SessionStore;
  env?: NodeJS.ProcessEnv;
  transport?: BotTransport;
  locks?: FileLockProvider;
}
/** `next(...)` over the saved channels raises StopIteration; the HTTP layer reports it like a bad request. */
export class ChannelNotFound extends Error { override name = "StopIteration"; }

const big = (value: number | bigint): bigint => typeof value === "bigint" ? value : BigInt(value);
const plain = (value: bigint): number | bigint => value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value;
const LIMIT = 2n ** 63n;

function channelOf(state: { channels: Row[] }, cid: string): Row {
  const channel = state.channels.find((item) => item.id === cid);
  if (!channel) throw new ChannelNotFound("channel not found");
  return channel;
}

async function buildBotSourceIndex(store: SessionStore): Promise<Map<string, Row>> {
  const index = new Map<string, Row>();
  let items: Awaited<ReturnType<SessionStore["list"]>>;
  try { items = await store.list(); } catch { return index; }
  for (const item of items) {
    try {
      const row = await store.load(String(item.id)) as Row;
      if (typeof row.bot_source === "string" && !index.has(row.bot_source)) index.set(row.bot_source, row);
    } catch { /* ignore unreadable or concurrently deleted session */ }
  }
  return index;
}

export async function poll(o: InboxOptions, cid: string): Promise<Row> {
  const snapshot = await withConfigLock(o.stateDir, () => {
    const state = loadState(o.stateDir);
    const channel = channelOf(state, cid);
    const offset = big(Object.hasOwn(channel, "offset") ? channel.offset as number | bigint : 0);
    return { channel: { ...channel }, offset };
  }, o.locks);
  if (!isDirectory(String(snapshot.channel.root))) throw new PyValueError("channel workspace required");
  const rows = await botRequest(snapshot.channel, "getUpdates", { offset: plain(snapshot.offset), limit: 20, timeout: 0, allowed_updates: ["message"] }, o.env, o.transport);
  if (!Array.isArray(rows)) throw new PyValueError("invalid bot updates");
  return withConfigLock(o.stateDir, async () => {
    const state = loadState(o.stateDir);
    const channel = channelOf(state, cid);
    if (!isDirectory(String(channel.root))) throw new PyValueError("channel workspace required");
    const offsetOf = (): bigint => big(Object.hasOwn(channel, "offset") ? channel.offset as number | bigint : 0);
    const allowed = Array.isArray(channel.allowedChats) ? channel.allowedChats : [];
    const inboxByKey = new Map<string, Row>();
    for (const item of state.inbox) {
      if (typeof item.key === "string") inboxByKey.set(item.key, item);
    }
    const cache: { sessions: Map<string, Row> | null } = { sessions: null };
    const findExisting = async (key: string): Promise<Row | null> => {
      const recorded = inboxByKey.get(key);
      if (recorded && typeof recorded.sessionId === "string") {
        try { return await o.store.load(recorded.sessionId) as Row; } catch { /* fall through to scan */ }
      }
      cache.sessions ??= await buildBotSourceIndex(o.store);
      return cache.sessions.get(key) ?? null;
    };
    for (const update of rows) {
      if (!isDict(update) || !isPyIntValue(update.update_id)) continue;
      const uid = big(update.update_id);
      if (uid < 0n || uid >= LIMIT) continue;
      const message = isDict(update.message) ? update.message : {};
      const chatRow = isDict(message.chat) ? message.chat : {};
      const chat = pyStr(Object.hasOwn(chatRow, "id") ? chatRow.id : ""), text = message.text;
      if (uid < offsetOf()) continue;
      if (allowed.includes(chat) && typeof text === "string" && pyLen(text) > 0 && pyLen(text) <= 4500) {
        const key = `${cid}:${uid}`;
        const session = await findExisting(key) ?? await o.store.new("Channel message (untrusted external content):\n" + text, String(channel.root)) as Row;
        session.bot_source = key;
        await o.store.save(session as never);
        if (cache.sessions) cache.sessions.set(key, session);
        if (!inboxByKey.has(key)) {
          const entry = { key, channel: cid, chatId: chat, sessionId: session.id };
          state.inbox.push(entry);
          inboxByKey.set(key, entry);
        }
      }
      channel.offset = plain(uid + 1n > offsetOf() ? uid + 1n : offsetOf());
    }
    state.inbox = state.inbox.slice(-200);
    writeState(o.stateDir, state);
    return { inbox: state.inbox.filter((item) => item.channel === cid) };
  }, o.locks);
}

export async function reply(o: InboxOptions, cid: string, data: unknown): Promise<Row> {
  const state = loadState(o.stateDir);
  const channel = channelOf(state, cid);
  const body = isDict(data) ? data : {};
  const text = body.text, chat = pyStr(Object.hasOwn(body, "chatId") ? body.chatId : "");
  const allowed = Array.isArray(channel.allowedChats) ? channel.allowedChats : [];
  if (body.confirmed !== true || !allowed.includes(chat) || typeof text !== "string" || pyLen(text) < 1 || pyLen(text) > 4000) throw new PyValueError("explicit reviewed reply to an allowed chat required");
  await botRequest(channel, "sendMessage", { chat_id: chat, text }, o.env, o.transport);
  return { sent: true };
}
