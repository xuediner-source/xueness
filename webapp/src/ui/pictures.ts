/** What can be done with a picture on the page: look at it large, copy it, keep it. */
import { t as tr } from '../i18n';
import { copyTextToClipboard } from '../XuenessShell';

export type OpenPicture = { src: string; name: string; from: HTMLElement | null; all: { src: string; name: string }[] };
let show: ((picture: OpenPicture) => void) | null = null;
/** The viewer says how it is opened; the answer takes it back. */
export function pictureViewer(open: (picture: OpenPicture) => void): () => void { show = open; return () => { if (show === open) show = null; }; }

const nameOf = (picture: HTMLImageElement): string => picture.dataset.pictureName || picture.alt || decodeURIComponent(/([^/?#]+)(?:[?#]|$)/u.exec(/^(?:data|blob):/u.test(picture.src) ? '' : picture.src)?.[1] ?? '') || tr('图片');
/** Opens it with the other pictures of the same conversation or page to go through. */
export function openPicture(picture: HTMLImageElement): void {
  const box = picture.closest('[data-pictures]') ?? picture.parentElement, all = [...box?.querySelectorAll<HTMLImageElement>('img[data-picture]') ?? []].filter(item => item.complete && item.naturalWidth > 0).map(item => ({ src: item.currentSrc || item.src, name: nameOf(item) }));
  const src = picture.currentSrc || picture.src;
  show?.({ src, name: nameOf(picture), from: picture, all: all.some(item => item.src === src) ? all : [{ src, name: nameOf(picture) }] });
}

export async function writeClipboard(text: string): Promise<void> { if (!await copyTextToClipboard(text)) throw new Error(tr('没能复制，请再试一次。')); }

const loaded = (src: string): Promise<HTMLImageElement> => new Promise((done, failed) => { const image = new Image(); image.onload = () => done(image); image.onerror = () => failed(new Error(tr('这张图片打不开，可能已经损坏。'))); image.src = src; });
/** The clipboard takes PNG only, so everything else is drawn once. */
async function asPng(src: string): Promise<Blob> {
  const image = await loaded(src), canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth || 512; canvas.height = image.naturalHeight || 512;
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((done, failed) => canvas.toBlob(blob => blob ? done(blob) : failed(new Error(tr('没能复制，请再试一次。'))), 'image/png'));
}
export async function copyPicture({ src }: { src: string }): Promise<void> {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) throw new Error(tr('这里不能复制图片，可以另存为文件。'));
  // Handed over as a promise: some browsers only allow it in the moment of the click.
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': asPng(src) })]);
}
export async function savePicture(picture: { src: string; name?: string } | HTMLImageElement): Promise<void> {
  const { src } = picture, blob = await (await fetch(src)).blob(), kind = /^image\/(\w+)/u.exec(blob.type)?.[1]?.replace('jpeg', 'jpg') ?? 'png', name = (picture instanceof HTMLImageElement ? nameOf(picture) : picture.name || tr('图片')).split(/[\\/]/u).at(-1)!.replace(/[<>:"|?*]/gu, '_');
  const link = document.createElement('a'), url = URL.createObjectURL(blob);
  link.href = url; link.download = /\.\w{2,5}$/u.test(name) ? name : `${name}.${kind === 'svg' ? 'svg' : kind}`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
