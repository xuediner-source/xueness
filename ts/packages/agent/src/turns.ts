import { pyLen, PyValueError } from "@xueness/contracts";
import { ANSWER_LENGTH_ERROR, type Attachment, currentRequestId, MAX_MESSAGE_CHARS, MESSAGE_LENGTH_ERROR, recordAttachments, type Session, type SessionStore, withAttachments } from "@xueness/sessions";

export interface TurnOptions { attachments?: readonly Attachment[]; preserveWhitespace?: boolean; queueMessageId?: string; persist?: boolean }
export class SessionStateError extends Error { override name = "LookupError"; }
export async function appendUserTurn(session: Session, store: SessionStore, text: string, options: TurnOptions = {}): Promise<Session> {
  if (typeof text !== "string" || !text.trim() || pyLen(text) > MAX_MESSAGE_CHARS) throw new PyValueError(MESSAGE_LENGTH_ERROR);
  if (!["pending", "completed", "needs_review", "paused", "stopped", "provider_error"].includes(session.status as string)) throw new SessionStateError("session is not ready for a new turn");
  if (session.pending_question) throw new SessionStateError("answer the pending question first");
  if (options.queueMessageId !== undefined && !/^[0-9a-f]{32}$/.test(options.queueMessageId)) throw new PyValueError("invalid queued message id");
  if (!Array.isArray(session.messages)) session.messages = [];
  // Taken back to its start, the conversation has a new first message, and that is the task.
  if (Array.isArray(session.rewind_history) && session.rewind_history.length && !currentRequestId(session)) session.task = text.trim();
  (session.messages as unknown[]).push({ role: "user", content: withAttachments(options.preserveWhitespace ? text : text.trim(), options.attachments) });
  recordAttachments(session, options.attachments);
  if (options.queueMessageId !== undefined) session.current_queue_item_id = options.queueMessageId;
  session.status = "pending"; session.completion = null; delete session.completion_reference_repair;
  if (options.persist !== false) await store.save(session);
  return session;
}

export async function answerSession(session: Session, store: SessionStore, answer: string, options: TurnOptions = {}): Promise<Session> {
  if (session.status !== "awaiting_user" || !session.pending_question) throw new SessionStateError("session is not awaiting a user answer");
  if (typeof answer !== "string" || !answer.trim() || pyLen(answer) > MAX_MESSAGE_CHARS) throw new PyValueError(ANSWER_LENGTH_ERROR);
  const content = withAttachments("Operator answer: " + (options.preserveWhitespace ? answer : answer.trim()), options.attachments);
  session.pending_question = null; delete session.completion_reference_repair;
  if (!Array.isArray(session.messages)) session.messages = [];
  (session.messages as unknown[]).push({ role: "user", content });
  recordAttachments(session, options.attachments);
  session.status = "paused"; await store.save(session);
  return session;
}
