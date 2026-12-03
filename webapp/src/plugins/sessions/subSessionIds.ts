/** Sub-sessions (`sessions.sub_sessions`): the session id format the views check before linking to a session. */
const SESSION_ID = /^[0-9a-f]{32}$/u;

export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value);
}
