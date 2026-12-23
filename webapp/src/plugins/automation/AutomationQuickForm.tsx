import React, { type FormEvent } from "react";
import { t as tr, tf } from "../../i18n";
import { ModelField, useModelOptions, useUsualModel } from "../providers/ModelField";
import { ScheduleFields, WorkspaceField } from "./AutomationFields";
import { cronFromScheduleDraft, describeCronSchedule, type AutomationDraft, type WorkflowNodeDraft } from "./automationModel";

/** One request to the model at set times: what most plans are. Everything else is in the step-by-step form. */
export function AutomationQuickForm({ draft, setDraft, editing, busy, onSubmit, onCancel, onDetailed }: {
  draft: AutomationDraft;
  setDraft: React.Dispatch<React.SetStateAction<AutomationDraft>>;
  editing: boolean;
  busy: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
  onDetailed: () => void;
}): React.JSX.Element {
  const node = draft.nodes[0]!, { options, setOptions, error } = useModelOptions(), usual = useUsualModel(options);
  const noModel = !node.provider_id && usual.available === false;
  const setNode = (patch: Partial<WorkflowNodeDraft>) => setDraft((current) => ({ ...current, nodes: [{ ...current.nodes[0]!, ...patch }] }));
  const when = (() => {
    try { return describeCronSchedule(cronFromScheduleDraft(draft.schedule), tr, tf); } catch { return ""; }
  })();
  const folder = draft.root.replace(/[\\/]+$/u, "").split(/[\\/]/u).at(-1) ?? "";
  return (
    <form className="xn-automation__form xn-automation__quick" data-testid="automation-quick-form" onSubmit={onSubmit}>
      <div className="xn-automation__form-header"><h4>{editing ? tr("编辑自动化") : tr("新建定时计划")}</h4></div>
      <label>{tr("要做什么")}
        <textarea required autoFocus maxLength={5000} rows={4} value={node.prompt} onChange={(event) => setNode({ prompt: event.target.value })}
          placeholder={tr("像平常给助手布置任务那样写。例如：看看昨天以来的改动，说说有没有风险。")} />
      </label>
      <div className="xn-automation__quick-row">
        <ScheduleFields schedule={draft.schedule} onChange={(patch) => setDraft((current) => ({ ...current, schedule: { ...current.schedule, ...patch } }))} />
      </div>
      <div className="xn-automation__quick-row">
        <WorkspaceField value={draft.root} onChange={(root) => setDraft((current) => ({ ...current, root }))} />
        <div className="xn-automation__model">{tr("用哪个模型")}
          <ModelField aria-label={tr("用哪个模型")} invalid={noModel} value={node.provider_id} options={options} loadError={error} onOptions={setOptions} inheritLabel={usual.label}
            onChange={(option) => setNode({ provider_id: option?.providerId ?? "", model: "" })} />
          {noModel && <small role="status">{options.length ? tr("还没有默认模型，请选一个。") : tr("还没有可用的模型，请先在「供应商」里添加。")}</small>}
        </div>
        <label>{tr("名称（可以不填）")}
          <input maxLength={120} value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} />
        </label>
      </div>
      <label className="xn-automation__checkbox"><input type="checkbox" checked={node.writable} onChange={(event) => setNode({ writable: event.target.checked })} />{tr("可以改动文件")}</label>
      <details className="xn-automation__more">
        <summary>{tr("更多设置")}</summary>
        <div className="xn-automation__quick-row">
          <label>{tr("时区")}<input required value={draft.timezone} onChange={(event) => setDraft((current) => ({ ...current, timezone: event.target.value }))} /></label>
          <label>{tr("最长运行（分钟）")}<input type="number" min={1} max={60} value={Math.round(node.timeout / 60)} onChange={(event) => setNode({ timeout: Number(event.target.value) * 60 })} /></label>
        </div>
        <label className="xn-automation__checkbox"><input type="checkbox" checked={draft.enabled} onChange={(event) => setDraft((current) => ({ ...current, enabled: event.target.checked }))} />{tr("到时间就自动运行（关闭后只能手动运行）")}</label>
        <button type="button" className="xn-automation__link" onClick={onDetailed}>{tr("改用逐步编排：运行命令、分成多个步骤、设置先后")}</button>
      </details>
      <p className="xn-automation__schedule-preview">{when && folder ? node.writable ? tf("{0}，在 {1} 里运行，可以改动文件；需要批准的命令不会执行。", [when, folder]) : tf("{0}，在 {1} 里运行，只读不改。", [when, folder]) : tr("时间表预览将在字段有效后显示。")}</p>
      <div className="xn-automation__form-actions">
        <button type="button" disabled={busy} onClick={onCancel}>{tr("取消")}</button>
        <button type="submit" className="xn-automation__button--primary" disabled={busy || noModel}>{editing ? tr("保存") : tr("保存，下一步批准")}</button>
      </div>
    </form>
  );
}
