/** How much one message may carry; the same numbers as `ts/packages/sessions/src/limits.ts`. */
import { t, tf } from '../../i18n';

export const MAX_MESSAGE_CHARS = 60_000;
export const messageLength = (text: string): number => Array.from(text.trim()).length;
/** Why this text can not be sent as one message, or null. */
export function messageTooLong(text: string): string | null {
  // Every character is at most two UTF-16 units, so the short ones need no count.
  if (text.length <= MAX_MESSAGE_CHARS) return null;
  const count = messageLength(text);
  return count > MAX_MESSAGE_CHARS ? longText(count, MAX_MESSAGE_CHARS) : null;
}
const longText = (count: number | null, limit: number): string => count === null
  ? tf('消息太长：一条最多 {0} 个字。可以缩短，或把长内容存成文件作为附件。', [limit])
  : tf('消息太长：现在有 {0} 个字，一条最多 {1} 个字。可以缩短，或把长内容存成文件作为附件。', [count, limit]);

const megabytes = (bytes: number): string => bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${Math.round(bytes / 1024)} KB`;
type Details = { chars?: number; limit?: number; model?: string; tokens?: number; window?: number };
/** The server names a refused message or attachment by its code (attachment-types.ts, composer-roots.ts). */
const REASONS: Record<string, (d: Details) => string> = {
  message_long: d => longText(d.chars ?? null, d.limit ?? MAX_MESSAGE_CHARS),
  message_window: d => !d.tokens || !d.window ? t('内容太长，这个模型装不下。请缩短、去掉一些附件，或换一个上下文更大的模型。') : tf('内容太长，这个模型装不下：大约 {0} 个 token，而它的上下文只有 {1}。请缩短、去掉一些附件，或换一个上下文更大的模型。', [d.tokens, d.window]),
  attachment_text_long: d => !d.chars || !d.limit ? t('文字太长。可以把文件放进工作区，让模型自己分段读。') : tf('文字太长：有 {0} 个字，一个附件最多 {1} 个字。可以把文件放进工作区，让模型自己分段读。', [d.chars, d.limit]),
  attachment_text_total: d => d.limit ? tf('这些附件的文字加起来太长，一共最多 {0} 个字。', [d.limit]) : t('这些附件的文字加起来太长。'),
  attachment_size: d => d.limit ? tf('文件太大，这类附件最大 {0}。', [megabytes(d.limit)]) : t('文件太大。'),
  attachment_total: () => t('附件加起来太大：PDF 和视频合计最多 4 MB，图片合计最多 64 MB。'),
  attachment_count: () => t('附件太多：最多 8 个，其中图片以外的文件最多 4 个。'),
  attachment_encoding: () => t('看不出这个文件的文字编码，请另存为 UTF-8 再添加。'),
  attachment_binary: () => t('这个文件不是文字，也不是支持的图片、PDF、视频或 Office 文档。'),
  attachment_type: () => t('文件内容和它的扩展名对不上，可能改过名或已损坏。'),
  attachment_office_off: () => t('要读 Word、Excel、PowerPoint 或 PDF 里的文字，请先在插件管理里启用「Office 文档」。'),
  attachment_document_unreadable: () => t('打不开这个文档，可能已损坏或设了密码。'),
  attachment_document_empty: () => t('这个文档里没有文字。'),
  attachment_pdf_scanned: () => t('这个 PDF 里没有文字（可能是扫描件），而当前模型不能直接看 PDF。请换一个能看 PDF 的模型，或把页面截成图片。'),
  attachment_ffmpeg: () => t('读取视频需要电脑上装有 ffmpeg。也可以截几张画面作为图片添加。'),
  attachment_video: () => t('读不出这个视频的画面。可以截几张画面作为图片添加。'),
  attachment_model_image: d => tf('「{0}」不能看图片。请换一个能看图的模型，或在「辅助模型与搜索」里指定一个图片模型。', [d.model || t('当前模型')]),
  attachment_model_pdf: d => tf('「{0}」不能看 PDF。', [d.model || t('当前模型')]),
  attachment_model_video: d => tf('「{0}」不能看视频。请换一个能看视频的模型，或截几张画面作为图片添加。', [d.model || t('当前模型')]),
};
/** The reason in the reader's language; what is not known stays as it came. */
export function refusalText(error: unknown): string {
  const { code, payload } = (error ?? {}) as { code?: unknown; payload?: { details?: unknown } }, message = error instanceof Error ? error.message : String(error ?? '');
  const reason = typeof code === 'string' && Object.hasOwn(REASONS, code) ? REASONS[code]! : null;
  if (reason) return reason(payload?.details && typeof payload.details === 'object' ? payload.details as Details : {});
  // A host of an older version says it in words.
  const limit = /(?:message|task|text|answer|brief) must be (?:1\.\.|at most )(\d+) characters/u.exec(message)?.[1];
  return limit ? longText(null, Number(limit)) : message;
}
/** Trying the same file again would end the same way. */
export const refusedForGood = (error: unknown): boolean => { const { code } = (error ?? {}) as { code?: unknown }; return typeof code === 'string' && Object.hasOwn(REASONS, code) && code !== 'attachment_office_off'; };
