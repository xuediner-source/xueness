import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, RotateCcw } from "lucide-react";
import { t as tr, tf } from "../../i18n";
import { isImeComposingEvent } from "../../xuenessShortcutDisplay";
import { EnergyLevels, highestLevel, LevelGlyph, stopLabel, type EnergyLevelsProps } from "./EnergyLevels";
import { PERSISTENT_STOP } from "./levelGeometry";
import { normalizeReasoningLevels, reasoningEffortLabel, reasoningSliderIsOffLevel } from "./reasoningLevels";

export { EnergyLevels as ReasoningEffortSlider, normalizeReasoningLevels, reasoningEffortLabel, reasoningSliderIsOffLevel };

/** Limits of persistent mode, from the settings; shown before it is used. */
export type PersistentLimits = { rounds: number; minutes: number };
export interface ReasoningEffortPanelProps extends EnergyLevelsProps {
  modelName: string;
  onConfigure: () => void;
  persistentLimits?: PersistentLimits;
  /** Opens the settings where persistent mode and its limits live. */
  onPersistentSettings?: () => void;
}

/** What the stop does, in one sentence. */
function stopNote(stop: string, limits: PersistentLimits | undefined, thinks: boolean): string {
  if (stop === PERSISTENT_STOP) {
    const until = limits ? tf("一直做到核验通过，最多 {0} 轮、{1} 分钟。", [limits.rounds, limits.minutes]) : tr("一直做到核验通过，或到达你设的上限。");
    return thinks ? until + tr("思考固定在最高挡。") : until;
  }
  if (!stop) return tr("由模型服务决定想多久。");
  if (reasoningSliderIsOffLevel(stop)) return tr("不思考，直接回答。");
  return tr("越往上想得越多，回答也越慢。");
}

export function ReasoningEffortPanel({ modelName, levels, value, onConfigure, persistentLimits, onPersistentSettings, ...slider }: ReasoningEffortPanelProps) {
  const [preview, setPreview] = useState<string | null>(null);
  const supported = normalizeReasoningLevels(levels), lasting = slider.persistentOffered === true && slider.persistent === true;
  const shown = preview ?? (lasting ? PERSISTENT_STOP : value ?? "");
  const n = supported.indexOf(shown) + 1, state = shown === PERSISTENT_STOP ? "n = ∞" : n > 0 ? `n = ${n}` : "";
  const adjustable = supported.length > 0 || slider.persistentOffered === true;
  return <>
    <div className="xn-effort-popover__heading">
      <strong aria-live="polite" data-testid="reasoning-effort-preview">{stopLabel(shown)}</strong>
      {state && <span className="xn-effort-popover__state" aria-hidden="true">{state}</span>}
      {!slider.disabled && (value || lasting) && <button type="button" className="xn-effort-popover__reset" aria-label={tr("恢复默认思考强度")} title={tr("恢复默认思考强度")}
        onClick={() => { setPreview(null); slider.onChange(undefined, false); }}>
        <RotateCcw size={15} aria-hidden="true" />
      </button>}
    </div>
    <span className="xn-effort-popover__model">{modelName}</span>
    {adjustable && <>
      <EnergyLevels {...slider} levels={supported} value={value} onPreview={setPreview} />
      <p>{stopNote(shown, persistentLimits, highestLevel(supported) !== undefined)}{shown === PERSISTENT_STOP && onPersistentSettings && <> <button type="button" className="xn-effort-popover__link" onClick={onPersistentSettings}>{tr("改上限")}</button></>}</p>
    </>}
    {supported.length === 0 && <p>{tr("此模型尚未声明可调推理档位，当前使用服务默认。")} <button type="button" className="xn-effort-popover__link" disabled={slider.disabled} onClick={onConfigure}>{tr("配置模型推理档位")}</button></p>}
  </>;
}

/** Visible even with unknown metadata, so a missing declaration is explainable. */
export function ReasoningEffortControl(props: ReasoningEffortPanelProps) {
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const id = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const scope = JSON.stringify([props.scopeKey, props.levels]);
  const supported = normalizeReasoningLevels(props.levels), lasting = props.persistentOffered === true && props.persistent === true;
  const position = supported.length > 1 ? Math.max(0, supported.indexOf(props.value ?? "")) / (supported.length - 1) : 1;
  useEffect(() => { setOpen(false); }, [scope, props.disabled]);
  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      const panel = panelRef.current;
      if (!panel) return;
      const rect = panel.getBoundingClientRect();
      const dx = rect.left < 16 ? 16 - rect.left : rect.right > innerWidth - 16 ? innerWidth - 16 - rect.right : 0;
      const dy = rect.top < 16 ? 16 - rect.top : rect.bottom > innerHeight - 16 ? innerHeight - 16 - rect.bottom : 0;
      // Read the rendered transform. Multiple layout/resize callbacks before a
      // React commit must calculate the same absolute offset, never accumulate.
      if (Math.abs(dx) > .5 || Math.abs(dy) > .5) {
        const transform = new DOMMatrixReadOnly(getComputedStyle(panel).transform);
        setOffset({ x: transform.m41 + dx, y: transform.m42 + dy });
      }
    };
    position();
    window.addEventListener("resize", position);
    const observer = new ResizeObserver(position);
    if (panelRef.current) observer.observe(panelRef.current);
    return () => { window.removeEventListener("resize", position); observer.disconnect(); };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const leaveFocus = (event: FocusEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", leaveFocus);
    const panel = panelRef.current;
    (panel?.querySelector<HTMLElement>('[role="slider"]') ?? panel?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", leaveFocus);
    };
  }, [open]);
  return <div className="xn-effort-control" ref={wrapRef} onKeyDown={event => {
    if (event.key !== "Escape" || isImeComposingEvent(event) || !open) return;
    event.preventDefault(); event.stopPropagation(); setOpen(false); triggerRef.current?.focus();
  }}>
    <button type="button" className="xn-effort-control__trigger" ref={triggerRef}
      data-shortcut-action="open-reasoning-menu" data-testid="reasoning-effort-trigger" aria-label={tr("思考强度")}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      title={tr("思考强度")} disabled={props.disabled} data-persistent={lasting || undefined}
      onClick={() => setOpen(current => !current)}>
      <LevelGlyph position={position} open={!props.value} persistent={lasting} /><span>{lasting ? tr("持续") : reasoningEffortLabel(props.value)}</span>
      <ChevronDown size={12} aria-hidden="true" />
    </button>
    {open && <div className="xn-effort-popover" data-persistent-offered={props.persistentOffered || undefined} role="dialog" aria-label={tr("思考强度")} id={id}
      data-testid="reasoning-effort-popover" ref={panelRef} style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }}>
      <ReasoningEffortPanel {...props} onConfigure={() => { setOpen(false); props.onConfigure(); }}
        onPersistentSettings={props.onPersistentSettings && (() => { setOpen(false); props.onPersistentSettings!(); })} />
    </div>}
  </div>;
}

export default EnergyLevels;
