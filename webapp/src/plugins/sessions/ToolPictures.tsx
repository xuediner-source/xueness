/** What the model looked at, small, in the conversation itself. A click shows it large (`ui/PictureViewer`). */
import React from 'react';
import { t as tr, tf } from '../../i18n';
import { SessionIdContext } from './conversationDisclosure';
import { pictureAddress, type ToolPicture } from './seenPictures';
import './tool-pictures.css';

function Thumbnail({ picture, sessionId }: { picture: ToolPicture; sessionId: string }) {
  const [gone, setGone] = React.useState(false), name = picture.name || tr('图片');
  if (gone) return null;
  return <img className="xn-zc-picture" src={pictureAddress(sessionId, picture.id)} alt={name} title={name} loading="lazy" decoding="async" data-picture="" data-picture-name={name}
    tabIndex={0} role="button" aria-label={tf('查看图片 {0}', [name])} onError={() => setGone(true)} />;
}

/** `most`: how many are shown before the rest is only counted. */
export function ToolPictures({ pictures, most = 6, onMore }: { pictures: readonly ToolPicture[]; most?: number; onMore?: () => void }) {
  const sessionId = React.useContext(SessionIdContext);
  if (!pictures.length || !sessionId) return null;
  const more = pictures.length > most ? pictures.length - most : 0;
  return <div className="xn-zc-pictures" data-testid="tool-pictures">
    {pictures.slice(0, most).map(picture => <Thumbnail key={picture.id} picture={picture} sessionId={sessionId} />)}
    {more > 0 && (onMore ? <button type="button" className="xn-zc-pictures__more" onClick={onMore} title={tf('还有 {0} 个', [more])}>+{more}</button> : <span className="xn-zc-pictures__more" title={tf('还有 {0} 个', [more])}>+{more}</span>)}
  </div>;
}
