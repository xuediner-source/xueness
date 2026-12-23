import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { t as tr } from "../../i18n";
import { FREE_WAVE_LENGTH, LEVELS_WIDTH, levelChart, nearestRow, PERSISTENT_STOP, photonPath, standingWave, travellingWave, WELL_CENTER, WELL_WIDTH } from "./levelGeometry";
import { normalizeReasoningLevels, reasoningEffortLabel, reasoningSliderIsOffLevel } from "./reasoningLevels";
import "./energy-levels.css";

export interface EnergyLevelsProps {
  /** Provider-declared reasoning levels (e.g. ["low", "medium", "high"]). */
  levels: string[];
  /** Current choice; undefined/"" means provider default. */
  value: string | undefined;
  /** Persistent mode is switched on in the settings, so its stop is offered above the levels. */
  persistentOffered?: boolean;
  /** Persistent mode is chosen for this conversation. */
  persistent?: boolean;
  /** Selected provider/model identity, so a delayed drag write cannot leak to a new model. */
  scopeKey?: string;
  disabled?: boolean;
  /** The stop under the pointer while dragging; null once released. */
  onPreview?: (value: string | null) => void;
  onChange: (value: string | undefined, persistent: boolean) => void;
}

export const stopLabel = (stop: string): string => stop === PERSISTENT_STOP ? tr("持续") : reasoningEffortLabel(stop || undefined);
/** Persistent mode always thinks at the model's highest level. */
export const highestLevel = (levels: readonly string[]): string | undefined => normalizeReasoningLevels(levels).filter(level => !reasoningSliderIsOffLevel(level)).at(-1);

/**
 * Reasoning effort as an energy-level diagram (see levelGeometry.ts). The electron is
 * dragged between levels; the wave on a level has one more half wave than the level
 * below. One choice is written on release; dragging never starts a request.
 */
export function EnergyLevels({ levels, value, persistentOffered = false, persistent = false, scopeKey, disabled, onPreview, onChange }: EnergyLevelsProps) {
  const normalized = useMemo(() => normalizeReasoningLevels(levels), [levels]);
  const chart = useMemo(() => levelChart(normalized, persistentOffered), [normalized, persistentOffered]);
  const clip = useId(), { rows } = chart, last = rows.length - 1;
  const chosen = persistentOffered && persistent ? last : Math.max(0, rows.findIndex(row => row.value === (value ?? "") && row.value !== PERSISTENT_STOP));
  const [drag, setDrag] = useState<number | null>(null);
  const shown = drag ?? chosen, row = rows[shown]!;

  // A jump shows its photon once. The first paint is not a jump.
  const previous = useRef(shown);
  const [jump, setJump] = useState<{ from: number; to: number; id: number } | null>(null);
  useEffect(() => {
    if (previous.current === shown) return;
    const from = previous.current; previous.current = shown;
    setJump(current => ({ from, to: shown, id: (current?.id ?? 0) + 1 }));
  }, [shown]);

  const scope = JSON.stringify([scopeKey ?? null, rows.map(item => item.value), disabled === true]);
  const live = useRef({ scope, chosen, onChange, onPreview }); live.current = { scope, chosen, onChange, onPreview };
  const dragScope = useRef(scope), chartRef = useRef<HTMLDivElement>(null);
  // A provider/model change invalidates a drag that began on the old levels.
  useEffect(() => { setDrag(null); setJump(null); previous.current = live.current.chosen; }, [scope]);

  const commit = useCallback((index: number) => {
    const stop = rows[index]!.value;
    if (stop === PERSISTENT_STOP) live.current.onChange(highestLevel(normalized), true);
    else live.current.onChange(stop || undefined, false);
  }, [rows, normalized]);
  const at = (event: React.PointerEvent): number => {
    const box = chartRef.current?.getBoundingClientRect();
    return box ? nearestRow(rows, (event.clientY - box.top) * (chart.height / Math.max(1, box.height))) : chosen;
  };
  const move = (index: number) => { setDrag(index); live.current.onPreview?.(rows[index]!.value); };
  const down = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture?.(event.pointerId);
    dragScope.current = scope; move(at(event));
  };
  const cancel = () => { setDrag(null); live.current.onPreview?.(null); };
  const up = () => {
    if (drag === null) return;
    const target = drag, valid = dragScope.current === live.current.scope && !disabled;
    cancel();
    if (valid && target !== live.current.chosen) commit(target);
  };
  const key = (event: React.KeyboardEvent) => {
    if (disabled || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    const next = event.key === "ArrowUp" || event.key === "ArrowRight" ? Math.min(last, chosen + 1)
      : event.key === "ArrowDown" || event.key === "ArrowLeft" ? Math.max(0, chosen - 1)
      : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (next === null) return;
    event.preventDefault(); event.stopPropagation();
    if (next !== chosen) commit(next);
  };

  const free = row.value === PERSISTENT_STOP, open = row.value === "", off = reasoningSliderIsOffLevel(row.value);
  const jumpRows = jump && rows[jump.from] && rows[jump.to] ? [rows[jump.from]!, rows[jump.to]!] as const : null;
  return <div ref={chartRef} className="xn-levels" data-testid="reasoning-effort-slider" data-dragging={drag !== null} data-free={free || undefined}
    role="slider" tabIndex={disabled ? -1 : 0} aria-label={tr("思考强度")} aria-orientation="vertical" aria-valuemin={0} aria-valuemax={last}
    aria-valuenow={shown} aria-valuetext={stopLabel(row.value)} aria-disabled={disabled ? "true" : undefined}
    onPointerDown={down} onPointerMove={event => { if (drag === null || disabled) return; const next = at(event); if (next !== drag) move(next); }}
    onPointerUp={up} onPointerCancel={cancel} onLostPointerCapture={() => { if (drag !== null) cancel(); }} onKeyDown={key}>
    <svg viewBox={`0 0 ${LEVELS_WIDTH} ${chart.height}`} width={LEVELS_WIDTH} height={chart.height} aria-hidden="true">
      <defs><clipPath id={clip}><rect x="0" y="0" width={WELL_WIDTH} height={chart.height} rx="8" /></clipPath></defs>
      {chart.limit !== null && <>
        <rect className="xn-levels__continuum" x="0" y="0" width={WELL_WIDTH} height={chart.limit} rx="8" />
        <line className="xn-levels__limit" x1="0" x2={WELL_WIDTH} y1={chart.limit} y2={chart.limit} />
      </>}
      {chart.walls.map(path => <path key={path} className="xn-levels__wall" d={path} />)}
      {rows.map((item, index) => <g key={item.value || "default"} className="xn-levels__row" data-current={index === shown || undefined} data-open={item.value === "" || undefined}>
        <rect className="xn-levels__hit" x="0" y={item.y - 13} width={LEVELS_WIDTH} height="26" rx="7" />
        {item.value !== PERSISTENT_STOP && <line className="xn-levels__line" x1={WELL_CENTER - item.half} x2={WELL_CENTER + item.half} y1={item.y} y2={item.y} />}
        <text x={WELL_WIDTH + 12} y={item.y} dominantBaseline="central">{stopLabel(item.value)}</text>
      </g>)}
      {!free && !open && !off && <g className="xn-levels__wave" style={{ transformOrigin: `${WELL_CENTER}px ${row.y}px`, animationDuration: `${Math.max(0.9, 2.3 - row.n * 0.22)}s` }}>
        <path d={standingWave(row)} />
      </g>}
      {/* The space the wave swings through stays visible while it passes through zero. */}
      {!free && !open && !off && <path className="xn-levels__envelope" d={standingWave(row) + standingWave(row, -9)} />}
      {free && <g clipPath={`url(#${clip})`}><path className="xn-levels__travel" style={{ "--xn-wave": `${FREE_WAVE_LENGTH}px` } as React.CSSProperties} d={travellingWave(row.y)} /></g>}
      {/* Nobody has looked yet: the default is spread over every level the service may choose. */}
      {open && rows.map(item => item.value && item.value !== PERSISTENT_STOP ? <circle key={item.value} className="xn-levels__ghost" cx={WELL_CENTER} cy={item.y} r="4" /> : null)}
      {jumpRows && <g key={jump!.id} className="xn-levels__jump">
        <line x1={WELL_CENTER} x2={WELL_CENTER} y1={jumpRows[0].y} y2={jumpRows[1].y} />
        <path className="xn-levels__photon" data-out={jumpRows[1].y > jumpRows[0].y || undefined} d={photonPath((jumpRows[0].y + jumpRows[1].y) / 2)} />
      </g>}
      <circle className="xn-levels__electron" cx={WELL_CENTER} cy={0} r="6.5" style={{ transform: `translateY(${row.y}px)` }} />
    </svg>
  </div>;
}

/** The control's glyph: three levels and where the electron sits; a free wave for persistent mode. */
export function LevelGlyph({ position, persistent, open }: { /** 0 lowest … 1 highest */ position: number; persistent?: boolean; open?: boolean }) {
  if (persistent) return <svg className="xn-level-glyph" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1 8c1.2-4 2.3-4 3.5 0s2.3 4 3.5 0 2.3-4 3.5 0 2.3 4 3.5 0" /></svg>;
  const y = 12.5 - Math.round(Math.min(1, Math.max(0, position)) * 2) * 4.5;
  return <svg className="xn-level-glyph" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path d="M5.5 12.5h5M3.5 8h9M1.5 3.5h13" data-open={open || undefined} />{!open && <circle cx="8" cy={y} r="2.1" />}
  </svg>;
}
