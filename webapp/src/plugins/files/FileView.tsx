/**
 * One file, shown by what it is. The drawer beside a conversation and the files panel both use this, so that they can show the
 * same things; the drawer once took every file for text and fell over a picture.
 */
import { useEffect, useState } from 'react';
import { t as tr, tf } from '../../i18n';
import { CodeContent } from '../../ui/CodeContent';
import { SimpleMarkdown } from '../../XuenessShell';
import type { FilePreview } from '../../xuenessWorkbench';
import { OfficeDocumentRenderer } from '../office/OfficeDocumentRenderer';
import '../../styles/office.css';
import { FileElsewhere } from './fileActions';
import './file-view.css';

export const MARKDOWN = /\.(?:md|markdown|mdx)$/iu;
export type ShownFile = Omit<FilePreview, 'size' | 'text'> & { size?: number; text?: string };
/** Neither picture nor sound nor document: its text is there and can be read. */
export const isText = (file: ShownFile): file is ShownFile & { text: string } => !file.media && !file.image && !file.embed && !file.office && typeof file.text === 'string';

export const fileContentUrl = (sessionId: string, path: string, version = ''): string => `/api/sessions/${encodeURIComponent(sessionId)}/file-content?${new URLSearchParams({ path, ...version ? { v: version } : {} })}`;

/** The list of pages would take half of a drawer; it is one click away. */
const PDF_LOOK = '#navpanes=0&view=FitH';
function Pdf({ src, path }: { src: string; path: string }) {
  const [shown, setShown] = useState<{ src: string; url: string } | null>(null), [failed, setFailed] = useState(false);
  // The bytes come with a policy that keeps a document of the workspace from doing anything; as a blob of this page it can be laid out.
  useEffect(() => {
    let url = '', gone = false;
    setFailed(false);
    void fetch(src).then(async reply => { if (!reply.ok) throw new Error(String(reply.status)); url = URL.createObjectURL(new Blob([await reply.arrayBuffer()], { type: 'application/pdf' })); if (gone) URL.revokeObjectURL(url); else setShown({ src, url }); }).catch(() => { if (!gone) setFailed(true); });
    return () => { gone = true; if (url) URL.revokeObjectURL(url); };
  }, [src]);
  if (failed) return <FileElsewhere path={path} reason={tr('这个 PDF 打不开，可能已经移动或损坏。')} role="alert" />;
  return shown?.src === src ? <embed src={`${shown.url}${PDF_LOOK}`} type="application/pdf" title={path} data-testid="file-preview-embed" /> : <p className="xn-file-view__note" role="status">{tr('正在读取…')}</p>;
}

export function FileView({ sessionId, path, file, officeEnabled = true, prose, focusLines, onPixels }: {
  sessionId: string; path: string; file: ShownFile; officeEnabled?: boolean;
  /** Markdown as it reads; else as it is written. */
  prose: boolean; focusLines?: [number, number]; onPixels?: (size: string) => void;
}): React.JSX.Element {
  const [broken, setBroken] = useState<string | null>(null), { media, embed } = file, own = media ? fileContentUrl(sessionId, path, media.version) : null;
  // Hosts before 0.2.12 put small files into the answer itself.
  const src = own ?? file.image ?? embed?.dataUrl ?? '', kind = media?.kind ?? (file.image ? 'image' : embed ? embed.mime === 'application/pdf' ? 'pdf' : embed.mime.startsWith('audio/') ? 'audio' : 'video' : null), name = path.slice(path.lastIndexOf('/') + 1);
  if (kind && broken === src) return <FileElsewhere path={path} role="alert" reason={tr(kind === 'image' ? '这张图片打不开，可能已经损坏。' : '这里放不了这个文件：格式不支持，或者文件已经损坏。')} />;
  if (kind === 'image') return <div className="xn-file-view__picture" data-pictures=""><img src={src} alt={tf('预览 {0}', [path])} data-picture="" data-picture-name={name} tabIndex={0} role="button" data-testid="file-preview-image" onError={() => setBroken(src)}
    onLoad={event => onPixels?.(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)} /></div>;
  if (kind === 'audio') return <div className="xn-file-view__sound"><audio controls src={src} data-testid="file-preview-audio" onError={() => setBroken(src)} /></div>;
  if (kind === 'video') return <video className="xn-file-view__video" controls src={src} data-testid="file-preview-video" onError={() => setBroken(src)} />;
  if (kind === 'pdf') return own ? <Pdf src={own} path={path} /> : <embed src={src.startsWith('blob:') ? src + PDF_LOOK : src} type="application/pdf" data-testid="file-preview-embed" />;
  if (file.office) return officeEnabled ? <div className="xn-files__prose"><OfficeDocumentRenderer office={file.office} /></div> : <p className="xn-file-preview-disabled">{tr('Office 预览插件已停用。')}</p>;
  if (!isText(file)) return <FileElsewhere path={path} reason={tr('这种文件不能在这里显示。')} />;
  return <>
    {prose ? <div data-testid="file-preview-markdown" className="xn-files__prose"><SimpleMarkdown text={file.text} /></div>
      : file.text ? <CodeContent text={file.text} path={path} focusLines={focusLines} /> : <p className="xn-file-view__note">{tr('这个文件是空的。')}</p>}
    {file.truncated && <p className="xn-file-view__note">{tr('文件太长，只显示前面一部分。')}</p>}
  </>;
}
