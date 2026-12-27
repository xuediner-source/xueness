/**
 * A picture over the whole window. A click on any picture marked `data-picture` opens it; the wheel goes nearer to the place
 * under the mouse, dragging moves, a double click changes between whole and real size, the arrows go to the next one.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Copy, Download, Maximize, X, ZoomIn, ZoomOut } from 'lucide-react';
import { t as tr, tf } from '../i18n';
import { copyPicture, openPicture, pictureViewer, savePicture, type OpenPicture } from './pictures';
import './picture-viewer.css';

type View = { scale: number; x: number; y: number };
const NEAREST = 16, FARTHEST = 0.05, STEP = 1.25;
const within = (scale: number): number => Math.min(NEAREST, Math.max(FARTHEST, scale));

export function PictureViewer() {
  const [open, setOpen] = useState<OpenPicture | null>(null), [index, setIndex] = useState(0), [size, setSize] = useState<{ w: number; h: number } | null>(null), [view, setView] = useState<View | null>(null), [said, setSaid] = useState(''), [broken, setBroken] = useState(false);
  const stage = useRef<HTMLDivElement>(null), drag = useRef<{ x: number; y: number } | null>(null), moved = useRef(false), picture = open?.all[index] ?? null;
  const fit = useCallback((): View | null => { const box = stage.current?.getBoundingClientRect(); return box && size ? { scale: within(Math.min(1, (box.width - 32) / size.w, (box.height - 32) / size.h)), x: 0, y: 0 } : null; }, [size]);
  useEffect(() => pictureViewer(next => { setOpen(next); setIndex(Math.max(0, next.all.findIndex(item => item.src === next.src))); }), []);
  // Pictures are opened with a click or with Enter, wherever they are.
  useEffect(() => {
    const at = (event: Event): HTMLImageElement | null => event.defaultPrevented || !(event.target instanceof HTMLImageElement) || !('picture' in event.target.dataset) || event.target.closest('a, button') ? null : event.target;
    const click = (event: MouseEvent): void => { const image = at(event); if (image?.naturalWidth) openPicture(image); };
    const key = (event: KeyboardEvent): void => { const image = event.key === 'Enter' || event.key === ' ' ? at(event) : null; if (image?.naturalWidth) { event.preventDefault(); openPicture(image); } };
    document.addEventListener('click', click); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('click', click); document.removeEventListener('keydown', key); };
  }, []);
  useEffect(() => { setSize(null); setView(null); setSaid(''); setBroken(false); }, [picture?.src]);
  useLayoutEffect(() => { setView(fit()); }, [fit]);
  const close = useCallback(() => { setOpen(null); open?.from?.focus?.({ preventScroll: true }); }, [open]);
  const zoom = useCallback((factor: number, at = { x: 0, y: 0 }) => setView(now => { if (!now) return now; const scale = within(now.scale * factor), by = scale / now.scale; return { scale, x: at.x - (at.x - now.x) * by, y: at.y - (at.y - now.y) * by }; }), []);
  const go = useCallback((by: number) => setIndex(now => open ? (now + by + open.all.length) % open.all.length : now), [open]);
  useEffect(() => {
    if (!open) return;
    stage.current?.focus({ preventScroll: true });
    const key = (event: KeyboardEvent): void => {
      const { key: name } = event;
      if (document.querySelector('.xn-menu')) return;
      if (name === 'Escape') close(); else if (name === 'ArrowLeft' && open.all.length > 1) go(-1); else if (name === 'ArrowRight' && open.all.length > 1) go(1);
      else if (name === '+' || name === '=') zoom(STEP); else if (name === '-') zoom(1 / STEP); else if (name === '0') setView(fit()); else if (name === '1') setView({ scale: 1, x: 0, y: 0 }); else return;
      event.preventDefault(); event.stopPropagation();
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [open, close, go, zoom, fit]);
  // React listens to the wheel passively; the page behind would scroll along.
  useEffect(() => {
    const box = stage.current;
    if (!open || !box) return;
    const wheel = (event: WheelEvent): void => { event.preventDefault(); const rect = box.getBoundingClientRect(); zoom(Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0016)), { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 }); };
    box.addEventListener('wheel', wheel, { passive: false });
    return () => box.removeEventListener('wheel', wheel);
  }, [open, zoom]);
  if (!open || !picture) return null;
  const act = (work: Promise<void>, done: string): void => { void work.then(() => setSaid(done), (error: unknown) => setSaid(error instanceof Error ? error.message : String(error))); }, whole = fit();
  return createPortal(<div className="xn-pictures" role="dialog" aria-modal="true" aria-label={picture.name} data-picture-viewer="" data-testid="picture-viewer">
    <header>
      <p><strong title={picture.name}>{picture.name}</strong><span>{[size ? `${size.w} × ${size.h}` : '', open.all.length > 1 ? `${index + 1} / ${open.all.length}` : ''].filter(Boolean).join(' · ')}</span></p>
      <span role="status">{said}</span>
      <button type="button" aria-label={tr('缩小')} title={tr('缩小')} onClick={() => zoom(1 / STEP)}><ZoomOut size={16} aria-hidden="true" /></button>
      <button type="button" className="xn-pictures__scale" aria-label={tr('切换到原始大小或适合窗口')} title={tr('切换到原始大小或适合窗口')} onClick={() => setView(view && whole && Math.abs(view.scale - 1) < 0.001 ? whole : { scale: 1, x: 0, y: 0 })}>{view ? `${Math.round(view.scale * 100)}%` : ''}</button>
      <button type="button" aria-label={tr('放大')} title={tr('放大')} onClick={() => zoom(STEP)}><ZoomIn size={16} aria-hidden="true" /></button>
      <button type="button" aria-label={tr('适合窗口')} title={tr('适合窗口')} onClick={() => setView(whole)}><Maximize size={15} aria-hidden="true" /></button>
      <button type="button" aria-label={tr('复制图片')} title={tr('复制图片')} onClick={() => act(copyPicture(picture), tr('已复制'))}><Copy size={15} aria-hidden="true" /></button>
      <button type="button" aria-label={tr('图片另存为…')} title={tr('图片另存为…')} onClick={() => act(savePicture(picture), '')}><Download size={16} aria-hidden="true" /></button>
      <button type="button" aria-label={tr('关闭')} title={tr('关闭')} onClick={close}><X size={17} aria-hidden="true" /></button>
    </header>
    <div ref={stage} className="xn-pictures__stage" tabIndex={-1} data-near={view && whole && view.scale > whole.scale * 1.01 || undefined}
      onPointerDown={event => { if (event.button !== 0) return; drag.current = { x: event.clientX, y: event.clientY }; moved.current = false; event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={event => { const from = drag.current; if (!from) return; const dx = event.clientX - from.x, dy = event.clientY - from.y; if (Math.abs(dx) + Math.abs(dy) > 2) moved.current = true; drag.current = { x: event.clientX, y: event.clientY }; setView(now => now && { ...now, x: now.x + dx, y: now.y + dy }); }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
      onClick={event => { if (!moved.current && event.target === event.currentTarget) close(); }}
      onDoubleClick={event => { const rect = event.currentTarget.getBoundingClientRect(); if (!view || !whole) return; if (Math.abs(view.scale - whole.scale) > 0.001) setView(whole); else zoom((whole.scale < 1 ? 1 : 2) / view.scale, { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 }); }}>
      {broken ? <p>{tr('这张图片打不开，可能已经损坏。')}</p>
        : <img key={picture.src} src={picture.src} alt={picture.name} draggable={false} data-picture-name={picture.name} onError={() => setBroken(true)} onLoad={event => setSize({ w: event.currentTarget.naturalWidth || 512, h: event.currentTarget.naturalHeight || 512 })}
          style={size && view ? { width: size.w, height: size.h, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, imageRendering: view.scale >= 4 ? 'pixelated' : undefined } : { visibility: 'hidden' }} />}
    </div>
    {open.all.length > 1 && <><button type="button" className="xn-pictures__turn" data-side="left" aria-label={tr('上一张')} title={tr('上一张')} onClick={() => go(-1)}><ChevronLeft size={22} aria-hidden="true" /></button>
      <button type="button" className="xn-pictures__turn" data-side="right" aria-label={tr('下一张')} title={tf('下一张（共 {0} 张）', [open.all.length])} onClick={() => go(1)}><ChevronRight size={22} aria-hidden="true" /></button></>}
  </div>, document.body);
}
