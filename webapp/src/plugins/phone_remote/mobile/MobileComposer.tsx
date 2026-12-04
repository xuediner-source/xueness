/** The phone composer: text that grows with what is typed, photos from the camera or the gallery, send or stop. */
import React, { useEffect, useRef, useState } from "react";
import { ArrowUp, Camera, Image, Square } from "lucide-react";
import { t as tr, tf } from "../../../i18n";

const MAX_PHOTOS = 4;

export function MobileComposer({ running, busy, onSend, onStop }: { running: boolean; busy: boolean; onSend(text: string, photos: File[]): Promise<boolean>; onStop(): void }): React.JSX.Element {
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);
  const camera = useRef<HTMLInputElement>(null), gallery = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const node = input.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 160)}px`;
  }, [text]);
  useEffect(() => {
    const urls = photos.map(file => URL.createObjectURL(file));
    setPreviews(urls);
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [photos]);

  const add = (list: FileList | null) => {
    if (!list) return;
    setPhotos(current => [...current, ...Array.from(list).filter(file => file.type.startsWith("image/"))].slice(0, MAX_PHOTOS));
  };
  const submit = async () => {
    if (busy || (!text.trim() && !photos.length)) return;
    if (await onSend(text.trim(), photos)) { setText(""); setPhotos([]); }
  };

  return <form className="xn-m-composer" onSubmit={event => { event.preventDefault(); void submit(); }}>
    {previews.length > 0 && <div className="xn-m-photos">
      {previews.map((url, index) => <figure key={url}>
        <img src={url} alt={tf("照片 {0}", [index + 1])} />
        <button type="button" aria-label={tr("移除照片")} onClick={() => setPhotos(current => current.filter((_, at) => at !== index))}>×</button>
      </figure>)}
    </div>}
    <div className="xn-m-composer__row">
      <button type="button" className="xn-m-icon" aria-label={tr("拍照")} disabled={busy || photos.length >= MAX_PHOTOS} onClick={() => camera.current?.click()}><Camera size={20} aria-hidden="true" /></button>
      <button type="button" className="xn-m-icon" aria-label={tr("从相册选择")} disabled={busy || photos.length >= MAX_PHOTOS} onClick={() => gallery.current?.click()}><Image size={20} aria-hidden="true" /></button>
      <textarea ref={input} rows={1} value={text} placeholder={running ? tr("正在运行…") : tr("发消息")} aria-label={tr("消息")}
        onChange={event => setText(event.currentTarget.value)} />
      {running
        ? <button type="button" className="xn-m-send xn-m-send--stop" aria-label={tr("停止")} disabled={busy} onClick={onStop}><Square size={16} aria-hidden="true" /></button>
        : <button type="submit" className="xn-m-send" aria-label={tr("发送")} disabled={busy || (!text.trim() && !photos.length)}><ArrowUp size={20} aria-hidden="true" /></button>}
    </div>
    <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={event => { add(event.currentTarget.files); event.currentTarget.value = ""; }} />
    <input ref={gallery} type="file" accept="image/*" multiple hidden onChange={event => { add(event.currentTarget.files); event.currentTarget.value = ""; }} />
  </form>;
}
