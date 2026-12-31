/** The pictures of a conversation for its page: what the person sent, and what the model looked at. Files sent as text are in the message itself. */
import { findToolMedia } from "@xueness/agent";
import { isDict } from "@xueness/contracts";
import { isPyOSError, isPyValueError, pyExceptionName, type SessionStore } from "@xueness/sessions";
import type { SessionReply } from "./http-api.ts";
import { MediaArtifactError } from "./media-db.ts";
import { messageOwner, messageRefs } from "./media-history.ts";
import { MediaArtifactStore } from "./media-store.ts";
type Row = Record<string, unknown>;
export const SENT_MEDIA_ROUTES = ["GET /api/sessions/:id/sent-image", "GET /api/sessions/:id/tool-image"];
/** The bytes under an id never change. Opened by itself, a picture may show itself and nothing else. */
const HEADERS = { "Cache-Control": "private, max-age=86400, immutable", "Content-Security-Policy": "default-src 'none'; sandbox" };
export function createSentMediaApi(options: { store: SessionStore; stateDir: string; enabled(id: string): boolean }) {
  const owns = (method: string, p: readonly string[]): boolean => method === "GET" && p.length === 4 && p[0] === "api" && p[1] === "sessions" && (p[3] === "sent-image" || p[3] === "tool-image");
  const missing: SessionReply = [404, { error: "picture not found" }];
  return { routes: SENT_MEDIA_ROUTES, owns,
    async dispatch(method: string, p: string[], query: Row): Promise<SessionReply | null> {
      if (!owns(method, p)) return null;
      if (!options.enabled("sessions")) return [403, { error: "plugin disabled or dependency unavailable: sessions", plugin: "sessions" }];
      const value = query.id, id = Array.isArray(value) ? value[0] : value;
      if (p[3] === "tool-image") {
        // Kept in a folder of this conversation under its own digest, so the journal need not be read for every picture.
        if (!/^[0-9a-f]{32}$/.test(p[2]!) || typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) return [400, { error: "invalid picture" }];
        const found = await findToolMedia(options.stateDir, p[2]!, id);
        return found ? [200, found.data, found.mimeType, HEADERS] : missing;
      }
      if (!/^[0-9a-f]{32}$/.test(p[2]!) || typeof id !== "string" || !/^[0-9a-f]{48}$/.test(id)) return [400, { error: "invalid picture" }];
      try {
        const session = await options.store.load(p[2]!), rows = [session.messages, session.archived_messages].flatMap((list) => Array.isArray(list) ? list.filter(isDict) : []) as Row[];
        // A picture belongs to the message it was sent with; an id alone opens nothing.
        for (const message of rows) {
          if (message.role !== "user" || !Array.isArray(message._media_refs)) continue;
          const ref = messageRefs(message).find((item) => item.id === id);
          if (ref) return [200, await new MediaArtifactStore(options.stateDir).resolve(messageOwner(session, message), id), ref.mimeType, HEADERS];
        }
        return missing;
      } catch (error) {
        if (error instanceof MediaArtifactError || pyExceptionName(error) === "FileNotFoundError") return missing;
        if (isPyOSError(error) || isPyValueError(error)) return [409, { error: "cannot read the picture now" }];
        throw error;
      }
    } };
}
