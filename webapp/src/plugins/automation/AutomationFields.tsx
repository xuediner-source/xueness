/** When and where a plan runs: the fields that both forms share. */
import React, { useEffect, useState } from "react";
import { t as tr } from "../../i18n";
import { loadWorkspaceCatalog } from "../../xuenessWorkspaces";
import type { ScheduleDraft, ScheduleMode } from "./automationModel";

const pad = (value: number): string => String(value).padStart(2, "0");

export function ScheduleFields({ schedule, onChange }: { schedule: ScheduleDraft; onChange: (patch: Partial<ScheduleDraft>) => void }): React.JSX.Element {
  return <>
    <label>{tr("运行频率")}
      <select value={schedule.mode} onChange={(event) => onChange({ mode: event.target.value as ScheduleMode })}>
        <option value="hourly">{tr("每小时")}</option>
        <option value="daily">{tr("每天")}</option>
        <option value="weekdays">{tr("工作日")}</option>
        <option value="weekly">{tr("每周")}</option>
        <option value="custom">{tr("自定义 Cron")}</option>
      </select>
    </label>
    {schedule.mode === "weekly" && <label>{tr("星期")}
      <select value={schedule.weekday} onChange={(event) => onChange({ weekday: Number(event.target.value) })}>
        {["周日", "周一", "周二", "周三", "周四", "周五", "周六"].map((day, index) => <option key={day} value={index}>{tr(day)}</option>)}
      </select>
    </label>}
    {schedule.mode === "custom" ? <label>{tr("Cron 时间表")}
      <input required value={schedule.custom} placeholder="0 9 * * 1-5" onChange={(event) => onChange({ custom: event.target.value })} />
      <small>{tr("使用五个字段：分钟、小时、日期、月份、星期。")}</small>
    </label> : schedule.mode === "hourly" ? <label>{tr("第几分钟")}
      <input type="number" min={0} max={59} value={schedule.minute} onChange={(event) => onChange({ minute: Number(event.target.value) })} />
    </label> : <label>{tr("时间")}
      <input type="time" required value={`${pad(schedule.hour)}:${pad(schedule.minute)}`}
        onChange={(event) => { const [hour, minute] = event.target.value.split(":").map(Number); if (Number.isInteger(hour) && Number.isInteger(minute)) onChange({ hour, minute }); }} />
    </label>}
  </>;
}

const OTHER = "\u0000other";

/** The folders this computer already works in; any other one can be typed. */
export function WorkspaceField({ value, onChange }: { value: string; onChange: (root: string) => void }): React.JSX.Element {
  const [known, setKnown] = useState<{ path: string; label: string }[] | null>(null), [typing, setTyping] = useState(false);
  useEffect(() => {
    let live = true;
    void loadWorkspaceCatalog().then((catalog) => {
      if (!live) return;
      const rows = [...catalog.recentDirectories, ...catalog.allowedRoots], seen = new Set<string>();
      const folders = rows.filter(({ path }) => !seen.has(path) && seen.add(path)).slice(0, 40).map(({ path, label }) => ({ path, label: label || path }));
      setKnown(folders);
      if (!value) onChange(catalog.defaultRoot ?? folders[0]?.path ?? "");
    }, () => { if (live) setKnown([]); });
    return () => { live = false; };
    // Once: what the user chose since then must not be replaced.
  }, []);
  const listed = known?.some(({ path }) => path === value) ?? false, free = typing || known !== null && !known.length;
  return (
    <label>{tr("在哪个项目")}
      {!free && <select value={value} onChange={(event) => { if (event.target.value === OTHER) { setTyping(true); onChange(""); } else onChange(event.target.value); }}>
        {!listed && <option value={value}>{value || tr("正在读取…")}</option>}
        {known?.map(({ path, label }) => <option key={path} value={path} title={path}>{label}</option>)}
        <option value={OTHER}>{tr("其他文件夹…")}</option>
      </select>}
      {free && <input required autoFocus={typing} value={value} onChange={(event) => onChange(event.target.value)} placeholder={tr("文件夹的完整路径")} />}
      {value && <small className="xn-automation__path" title={value}>{value}</small>}
    </label>
  );
}
