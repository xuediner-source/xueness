/** How much one message may carry. The page keeps the same numbers in `webapp/src/plugins/sessions/messageLimits.ts`. */

/** Characters of a typed message, an answer or a queued message. */
export const MAX_MESSAGE_CHARS = 60_000;
export const MESSAGE_LENGTH_ERROR = `message must be 1..${MAX_MESSAGE_CHARS} characters`;
export const ANSWER_LENGTH_ERROR = `answer must be 1..${MAX_MESSAGE_CHARS} characters`;
/** The first message where only its beginning is needed: in lists, and beside the open conversation that holds it whole. */
export const LISTED_TASK_CHARS = 500, SHOWN_TASK_CHARS = 5000;

/** Characters of one attached text or document, and of all of them together. */
export const MAX_ATTACHMENT_CHARS = 60_000;
export const MAX_TOTAL_CHARS = 120_000;
/** Bytes of an attached text file: enough for the characters above in any encoding. */
export const MAX_TEXT_BYTES = 1024 * 1024;
/** Bytes of a Word, Excel or PowerPoint file, as the Office plugin reads them. */
export const MAX_DOCUMENT_BYTES = 8_000_000;

/** Bytes of one saved conversation that lists, search and the message box read. Tool results make a long task large. */
export const MAX_SESSION_FILE_BYTES = 128 * 1024 * 1024;
