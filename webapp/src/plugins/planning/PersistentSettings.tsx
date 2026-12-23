import React, { useEffect, useState } from "react";
import { t as tr, tf } from "../../i18n";
import { Select } from "../../ui/Select";
import type { SettingsMap } from "../../xuenessSettings";
import { isImeComposingEvent } from "../../xuenessShortcutDisplay";
import "./task-plan.css";
import { SettingsGroup, SettingsRow } from "../settings/SettingsPrimitives";
import { PERSISTENT_ANCHOR, persistentLimits } from "./persistentLimits";

const TOKEN_LIMITS = [200_000, 500_000, 1_000_000, 2_000_000, 5_000_000];

function LimitInput({ label, unit, value, min, max, disabled, onCommit }: { label: string; unit: string; value: number; min: number; max: number; disabled: boolean; onCommit(value: number): void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const parsed = draft.trim() ? Number(draft) : Number.NaN, next = Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : value;
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };
  return <div className="xn-limit-input">
    <input type="number" inputMode="numeric" min={min} max={max} step={1} value={draft} aria-label={label} disabled={disabled}
      onChange={event => setDraft(event.currentTarget.value)} onBlur={commit}
      onKeyDown={event => {
        if (isImeComposingEvent(event)) return;
        if (event.key === "Enter") event.currentTarget.blur();
        else if (event.key === "Escape") { event.preventDefault(); setDraft(String(value)); }
      }} />
    <span aria-hidden="true">{unit}</span>
  </div>;
}

export function PersistentSettings({ values, disabled = false, onUpdate }: { values: SettingsMap; disabled?: boolean; onUpdate?: (key: string, value: unknown) => unknown }) {
  const limits = persistentLimits(values), locked = disabled || !onUpdate, tokens = Number(values.persistentMaxTokens) || 0;
  return <div id={PERSISTENT_ANCHOR}><SettingsGroup title={tr("持续模式")} description={tr("发一次消息，Xueness 就一轮接一轮做下去，直到核验通过。会多用不少用量；权限和审批照旧。")}>
    <SettingsRow label={tr("启用「持续」挡位")} description={tr("打开后，输入框的思考强度最上面会多出「持续」。每个任务单独选择，新任务不会自动带上。")}
      control={<input type="checkbox" role="switch" className="xn-settings-switch" aria-label={tr("启用「持续」挡位")} checked={limits !== null} disabled={locked}
        onChange={event => { void onUpdate?.("persistentMode", event.currentTarget.checked); }} />} />
    {limits && <>
      <SettingsRow label={tr("最多轮数")} description={tr("连续 3 轮没有新进展时会提前停下。")}
        control={<LimitInput label={tr("最多轮数")} unit={tr("轮")} value={limits.rounds} min={2} max={200} disabled={locked} onCommit={value => { void onUpdate?.("persistentMaxRounds", value); }} />} />
      <SettingsRow label={tr("最长时间")} description={tr("到时间会停下并保留已完成的部分，可以接着做。")}
        control={<LimitInput label={tr("最长时间")} unit={tr("分钟")} value={limits.minutes} min={5} max={1440} disabled={locked} onCommit={value => { void onUpdate?.("persistentMaxMinutes", value); }} />} />
      <SettingsRow label={tr("用量上限")} description={tr("按模型报告的 token 计算。模型不报告用量时，设了上限会在第一轮后停下。")}
        control={<div className="xn-settings-select-wrap"><Select aria-label={tr("用量上限")} value={tokens ? String(tokens) : ""} disabled={locked}
          onChange={event => { const next = event.currentTarget.value; void onUpdate?.("persistentMaxTokens", next ? Number(next) : null); }}>
          <option value="">{tr("不限")}</option>
          {[...new Set([...TOKEN_LIMITS, ...(tokens ? [tokens] : [])])].sort((a, b) => a - b).map(count => <option key={count} value={count}>{tf("{0} 万 token", [count / 10_000])}</option>)}
        </Select></div>} />
    </>}
  </SettingsGroup></div>;
}
