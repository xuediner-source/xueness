import { useMemo } from 'react';
import { getLocale, t } from '../../../i18n';
import { Select } from '../../../ui/Select';
import type { FitContext, FitHardwareChoice } from './modelFitApi';
import { PRESET_GROUP_LABEL } from './modelFitText';

/** Which computer to judge for: this one, a preset or figures typed in. Shared by the check and the deployment page. */
export type HardwareForm = { hardware: string; vendor: string; vram: string; ram: string; cc: string };
export const LOCAL_HARDWARE: HardwareForm = { hardware: 'local', vendor: 'nvidia', vram: '16', ram: '32', cc: '' };
const VENDORS = ['nvidia', 'amd', 'intel', 'apple', 'qualcomm', 'none'];

/** The request the form stands for, or what is wrong with it. */
export function hardwareChoice(f: HardwareForm): FitHardwareChoice | string {
  if (f.hardware === 'local') return { kind: 'local' };
  if (f.hardware !== 'manual') return { kind: 'preset', id: f.hardware };
  const vram = f.vram.split(/[,，\s]+/).filter(Boolean).map(Number);
  const ram = Number(f.ram);
  if (vram.some((v) => !Number.isFinite(v) || v < 0) || !Number.isFinite(ram) || ram <= 0) return t('显存和内存要填数字（GiB），多张卡用逗号分开。');
  const unified = f.vendor === 'apple';
  return { kind: 'manual', vendor: f.vendor, vramGiB: unified || f.vendor === 'none' ? [] : vram, ramGiB: ram, unified, ...(f.cc.trim() ? { computeCap: f.cc.trim() } : {}) };
}

export function HardwareSelect({ value, localLabel, context, disabled, onChange }: { value: string; localLabel: string; context: FitContext | null; disabled?: boolean; onChange: (hardware: string) => void }) {
  const en = getLocale() === 'en';
  const groups = useMemo(() => {
    const map = new Map<string, FitContext['presets']>();
    for (const p of context?.presets ?? []) map.set(p.group, [...(map.get(p.group) ?? []), p]);
    return [...map.entries()];
  }, [context]);
  return <Select value={value} disabled={disabled} onChange={(e) => onChange(e.currentTarget.value)} aria-label={t('硬件')}>
    <option value="local">{localLabel}</option>
    {groups.map(([group, rows]) => <optgroup key={group} label={t(PRESET_GROUP_LABEL[group] ?? group)}>{rows.map((p) => <option key={p.id} value={p.id}>{en ? p.labelEn : p.label}</option>)}</optgroup>)}
    <option value="manual">{t('手动填写')}</option>
  </Select>;
}

export function ManualHardware({ form, onChange }: { form: HardwareForm; onChange: (patch: Partial<HardwareForm>) => void }) {
  return <div className="xn-fit-grid">
    <label>{t('厂商')}<Select value={form.vendor} aria-label={t('厂商')} onChange={(e) => onChange({ vendor: e.currentTarget.value })}>{VENDORS.map((v) => <option key={v} value={v}>{v === 'none' ? t('无显卡') : v === 'apple' ? t('Apple（统一内存）') : v.toUpperCase()}</option>)}</Select></label>
    {form.vendor !== 'apple' && form.vendor !== 'none' && <label>{t('显存 GiB（多卡用逗号）')}<input value={form.vram} onChange={(e) => onChange({ vram: e.target.value })} inputMode="decimal" /></label>}
    <label>{t('内存 GiB')}<input value={form.ram} onChange={(e) => onChange({ ram: e.target.value })} inputMode="decimal" /></label>
    {form.vendor === 'nvidia' && <label>{t('算力（可选）')}<input value={form.cc} onChange={(e) => onChange({ cc: e.target.value })} placeholder="8.9" /></label>}
  </div>;
}
