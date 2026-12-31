/** The pictures a tool brought back, as the journal names them (`_tool_media`); documents among them are no pictures. */
export type ToolPicture = { id: string; name: string };

const IMAGE = /^image\/(?:png|jpe?g|gif|webp)$/u, DIGEST = /^[0-9a-f]{64}$/u;

/** `file`: the path the tool was given, which says more than what the tool calls its picture. */
export function picturesOf(media: unknown, file?: unknown): ToolPicture[] {
  if (!Array.isArray(media)) return [];
  return media.slice(0, 20).flatMap((item: unknown) => {
    const ref = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    if (typeof ref.sha256 !== 'string' || !DIGEST.test(ref.sha256) || typeof ref.mimeType !== 'string' || !IMAGE.test(ref.mimeType)) return [];
    const called = [file, ref.placeholder].find((value): value is string => typeof value === 'string' && value.trim() !== ''), name = called?.split(/[/\\]/u).at(-1)!.trim() ?? '';
    return [{ id: ref.sha256, name }];
  });
}

export const pictureAddress = (sessionId: string, id: string): string => `/api/sessions/${encodeURIComponent(sessionId)}/tool-image?id=${id}`;
/** Looked at twice, shown once. */
export const uniquePictures = (rows: readonly { pictures?: ToolPicture[] }[]): ToolPicture[] => [...new Map(rows.flatMap(row => row.pictures ?? []).map(item => [item.id, item])).values()];
