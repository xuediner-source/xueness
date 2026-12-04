/** The phone composer: text that grows with what is typed, photos from the camera or the gallery, send or stop. */
import React, { useEffect, useRef, useState } from "react";
import { ArrowUp, Camera, Image, Square } from "lucide-react";
import { t as tr, tf, useLocale } from "../../../i18n";
import { attachmentMime, COMPOSER_REF_LIMITS, isDurableImageMime } from "../../sessions/composerAttachmentRef";

const MAX_PHOTOS = 4;
const MAX_MESSAGE_CHARS = 5000;
const MIME_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
};

type PhotoItem = { id: string; file: File; url: string; broken?: boolean };

function normalizePhotoFile(file: File): File | null {
  const existing = attachmentMime(file.name, file.type);
  if (existing && isDurableImageMime(existing)) return file;
  const declared = file.type.trim().toLowerCase();
  if (isDurableImageMime(declared) && MIME_EXT[declared] && !file.name.includes(".")) {
    return new File([file], `${file.name || "photo"}${MIME_EXT[declared]}`, { type: declared, lastModified: file.lastModified });
  }
  return null;
}

export function MobileComposer({
  running,
  stopping = false,
  busy,
  onSend,
  onStop,
}: {
  running: boolean;
  stopping?: boolean;
  busy: boolean;
  onSend(text: string, photos: File[]): Promise<boolean>;
  onStop(): void;
}): React.JSX.Element {
  useLocale();
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [notice, setNotice] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);
  const seqRef = useRef(0);
  const photosRef = useRef<PhotoItem[]>(photos);
  photosRef.current = photos;

  useEffect(() => () => {
    photosRef.current.forEach(item => URL.revokeObjectURL(item.url));
  }, []);

  useEffect(() => {
    const node = input.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 160)}px`;
  }, [text]);

  const add = (picked: File[]) => {
    if (!picked.length) return;
    const valid: File[] = [];
    let hadEmpty = false;
    let hadOversize = false;
    let hadUnsupported = false;
    for (const raw of picked) {
      const normalized = normalizePhotoFile(raw);
      if (!normalized) { hadUnsupported = true; continue; }
      if (normalized.size <= 0) { hadEmpty = true; continue; }
      if (normalized.size > COMPOSER_REF_LIMITS.imageBytes) { hadOversize = true; continue; }
      valid.push(normalized);
    }
    const available = Math.max(0, MAX_PHOTOS - photosRef.current.length);
    const accepted = valid.slice(0, available);
    const truncated = valid.length > available;
    if (accepted.length > 0) {
      const created: PhotoItem[] = accepted.map(file => ({
        id: `p-${++seqRef.current}`,
        file,
        url: URL.createObjectURL(file),
      }));
      setPhotos(current => [...current, ...created]);
    }
    const messages: string[] = [];
    if (hadUnsupported) messages.push(tr("仅支持 PNG、JPG、GIF 或 WebP 格式的图片。"));
    if (hadEmpty) messages.push(tr("图片文件为空，请选择有效的照片。"));
    if (hadOversize) messages.push(tr("单张图片不能超过 20 MB。"));
    if (truncated) messages.push(tf("最多只能附加 {0} 张照片，超出的已忽略。", [MAX_PHOTOS]));
    setNotice(messages.join(" "));
  };

  const removePhoto = (id: string) => {
    if (busy || submittingRef.current) return;
    setPhotos(current => {
      const target = current.find(item => item.id === id);
      if (target) URL.revokeObjectURL(target.url);
      return current.filter(item => item.id !== id);
    });
  };

  const submit = async () => {
    if (busy || submittingRef.current) return;
    const trimmed = text.trim();
    if (!trimmed && !photos.length) return;
    if (Array.from(trimmed).length > MAX_MESSAGE_CHARS) {
      setNotice(tf("消息内容不能超过 {0} 字，请精简后再发送。", [MAX_MESSAGE_CHARS]));
      return;
    }
    submittingRef.current = true;
    setNotice("");
    try {
      const cleared = await onSend(trimmed, photos.map(item => item.file));
      if (cleared) {
        setText("");
        setPhotos(current => {
          current.forEach(item => URL.revokeObjectURL(item.url));
          return [];
        });
      }
    } finally {
      submittingRef.current = false;
    }
  };

  const onFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    // Snapshot FileList synchronously before resetting input.value empties the live FileList.
    const picked = event.currentTarget.files ? Array.from(event.currentTarget.files) : [];
    event.currentTarget.value = "";
    add(picked);
  };

  const locked = busy || submittingRef.current;
  return <form className="xn-m-composer" onSubmit={event => { event.preventDefault(); void submit(); }}>
    {notice && <p className="xn-m-composer__notice" role="alert">{notice}</p>}
    {photos.length > 0 && <div className="xn-m-photos">
      {photos.map((item, index) => <figure key={item.id} data-broken={item.broken || undefined}>
        {item.broken
          ? <span className="xn-m-photos__broken">{tr("图片预览失败")}</span>
          : <img src={item.url} alt={tf("照片 {0}", [index + 1])}
              onError={() => {
                setPhotos(current => current.map(entry => entry.id === item.id ? { ...entry, broken: true } : entry));
                setNotice(tr("所选图片无法预览，可能是损坏或格式不符的文件。"));
              }} />}
        <button type="button" disabled={locked} aria-label={tr("移除照片")} onClick={() => removePhoto(item.id)}>×</button>
      </figure>)}
    </div>}
    <div className="xn-m-composer__row">
      <button type="button" className="xn-m-icon" aria-label={tr("拍照")} disabled={locked || photos.length >= MAX_PHOTOS} onClick={() => camera.current?.click()}>
        <Camera size={20} aria-hidden="true" />
      </button>
      <button type="button" className="xn-m-icon" aria-label={tr("从相册选择")} disabled={locked || photos.length >= MAX_PHOTOS} onClick={() => gallery.current?.click()}>
        <Image size={20} aria-hidden="true" />
      </button>
      <textarea ref={input} rows={1} value={text}
        placeholder={stopping ? tr("正在停止…") : running ? tr("正在运行…") : tr("发消息")}
        aria-label={tr("消息")}
        onChange={event => setText(event.currentTarget.value)} />
      {running
        ? <button type="button" className="xn-m-send xn-m-send--stop" aria-label={stopping ? tr("正在停止…") : tr("停止")} disabled={locked || stopping} onClick={onStop}>
            <Square size={16} aria-hidden="true" />
          </button>
        : <button type="submit" className="xn-m-send" aria-label={tr("发送")} disabled={locked || (!text.trim() && !photos.length)}>
            <ArrowUp size={20} aria-hidden="true" />
          </button>}
    </div>
    <input ref={camera} type="file" accept="image/jpeg,image/png,image/gif,image/webp" capture="environment" hidden onChange={onFileChange} />
    <input ref={gallery} type="file" accept="image/jpeg,image/png,image/gif,image/webp" multiple hidden onChange={onFileChange} />
  </form>;
}
