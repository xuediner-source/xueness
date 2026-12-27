/** The files of a sent message: pictures as pictures, everything else by name. A click shows what was sent. */
import React from 'react';
import { t as tr, tf } from '../../i18n';
import { FileChip } from '../../ui/FileChip';
import { FileReferenceContext } from '../files/fileReference';
import type { SentFile } from './sentFiles';
import './sent-files.css';

/** Files inside the message become addresses of this page while they are shown. */
function useBlob(file: SentFile): string {
  const [url, setUrl] = React.useState('');
  React.useEffect(() => {
    if (!file.data) return;
    let made = '';
    try { made = URL.createObjectURL(new Blob([Uint8Array.from(atob(file.data), char => char.charCodeAt(0))], { type: file.mime })); } catch { /* A damaged file has no picture. */ }
    setUrl(made);
    return () => { if (made) URL.revokeObjectURL(made); };
  }, [file.data, file.mime]);
  return url;
}

function Sent({ file, sessionId }: { file: SentFile; sessionId: string }) {
  const host = React.useContext(FileReferenceContext), blob = useBlob(file), [broken, setBroken] = React.useState(false);
  const src = file.ref ? `/api/sessions/${encodeURIComponent(sessionId)}/sent-image?id=${file.ref}` : blob;
  if (file.mime.startsWith('image/') && !broken) return <img className="xn-sent__picture" src={src || undefined} alt={file.name} title={file.name} loading="lazy" data-picture="" data-picture-name={file.name} tabIndex={0} role="button" aria-label={tf('查看图片 {0}', [file.name])} onError={() => { if (src) setBroken(true); }} />;
  const chip = <FileChip name={file.name} dir={file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : undefined} title={file.path} />, media = blob ? { mime: file.mime, dataUrl: blob } : undefined;
  if (!host?.show || file.text === undefined && !media) return <span className="xn-sent__file" title={broken ? tr('这张图片打不开，可能已经损坏。') : undefined}>{chip}</span>;
  return <button type="button" className="xn-sent__file" aria-label={tf('打开 {0}', [file.name])} onClick={() => host.show!(file.path, { path: file.path, truncated: false, size: file.size, ...media ? { embed: media } : { text: file.text } })}>{chip}</button>;
}

export function SentFileList({ files, sessionId = '' }: { files: SentFile[]; sessionId?: string }) {
  const pictures = files.filter(file => file.mime.startsWith('image/')), others = files.filter(file => !pictures.includes(file));
  return <div className="xn-sent" aria-label={tr('随消息发出的文件')} role="group" data-testid="sent-files">{[pictures, others].map((group, at) => group.length > 0 && <div key={at}>{group.map((file, index) => <Sent key={`${index}:${file.path}`} file={file} sessionId={sessionId} />)}</div>)}</div>;
}
