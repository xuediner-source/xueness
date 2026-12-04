/**
 * The phone's model sheet: which configured model runs, its thinking effort, and the permission mode. In an
 * open conversation the choice also switches that conversation (next request); full access asks first.
 */
import React, { useState } from "react";
import { t as tr } from "../../../i18n";
import { setSessionModel, setSessionPermission, type ComposerCatalog, type MobileChoices, type PermissionMode } from "./mobileApi";

const PERMISSIONS: [PermissionMode, string, string][] = [
  ["build", "变更前确认", "改文件、运行命令前先问你"],
  ["edit", "自动编辑", "自动改文件，运行命令前问你"],
  ["plan", "计划", "只做计划，不改动"],
  ["guarded", "守护执行", "按规则自动判断"],
  ["yolo", "完全访问", "跳过全部审批：直接改文件、运行命令"],
];

export function MobileControls({ catalog, choices, sessionId, onChange, onClose }: {
  catalog: ComposerCatalog | null; choices: MobileChoices | null; sessionId: string | null; onChange(next: MobileChoices): void; onClose(): void;
}): React.JSX.Element {
  const [confirmYolo, setConfirmYolo] = useState(false);
  const [error, setError] = useState("");
  const models = catalog?.models.filter(model => model.configured) ?? [];
  const current = models.find(model => model.id === choices?.providerId && model.model === choices?.model);
  const apply = async (next: MobileChoices, part: "model" | "permission") => {
    setError("");
    onChange(next);
    if (!sessionId) return;
    try { if (part === "model") await setSessionModel(sessionId, next); else await setSessionPermission(sessionId, next.permission); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const pickPermission = (mode: PermissionMode) => {
    if (!choices) return;
    if (mode === "yolo" && choices.permission !== "yolo") { setConfirmYolo(true); return; }
    void apply({ ...choices, permission: mode }, "permission");
  };

  return <div className="xn-m-sheet" role="dialog" aria-modal="true" aria-label={tr("模型与权限")}>
    <button type="button" className="xn-m-sheet__scrim" aria-label={tr("关闭")} onClick={onClose} />
    <div className="xn-m-sheet__body">
      <header><strong>{tr("模型与权限")}</strong><button type="button" className="xn-m-chip" onClick={onClose}>{tr("完成")}</button></header>
      {error && <p className="xn-m-error" role="alert">{error}</p>}
      <h3>{tr("模型")}</h3>
      {models.length === 0 ? <p className="xn-m-muted">{tr("电脑上还没有配置好的模型。")}</p> : <ul className="xn-m-options">
        {models.map(model => <li key={`${model.id}/${model.model}`}>
          <button type="button" aria-pressed={model === current} onClick={() => choices && void apply({ ...choices, providerId: model.id, model: model.model, effort: model.reasoningLevels.includes(choices.effort) ? choices.effort : "" }, "model")}>
            <span>{model.name}</span><small>{model.supplierName ?? model.model}</small>
          </button>
        </li>)}
      </ul>}
      {current && current.reasoningLevels.length > 0 && <>
        <h3>{tr("思考强度")}</h3>
        <div className="xn-m-segments">
          {["", ...current.reasoningLevels].map(level => <button key={level || "auto"} type="button" aria-pressed={(choices?.effort ?? "") === level}
            onClick={() => choices && void apply({ ...choices, effort: level }, "model")}>{level || tr("默认")}</button>)}
        </div>
      </>}
      <h3>{tr("权限")}</h3>
      <ul className="xn-m-options">
        {PERMISSIONS.map(([mode, label, hint]) => <li key={mode}>
          <button type="button" aria-pressed={choices?.permission === mode} data-danger={mode === "yolo" || undefined} onClick={() => pickPermission(mode)}>
            <span>{tr(label)}</span><small>{tr(hint)}</small>
          </button>
        </li>)}
      </ul>
      {confirmYolo && choices && <section className="xn-m-card xn-m-card--danger" role="alertdialog" aria-label={tr("切换到完全访问？")}>
        <strong>{tr("切换到完全访问？")}</strong>
        <p>{tr("完全访问会跳过全部工具审批与应用权限规则：Agent 可以直接改文件、运行命令、使用浏览器和已连接工具，可能造成文件丢失或执行非预期指令。你可以随时切回变更前确认。")}</p>
        <div className="xn-m-card__actions">
          <button type="button" className="xn-m-danger" onClick={() => { setConfirmYolo(false); void apply({ ...choices, permission: "yolo" }, "permission"); }}>{tr("确认完全访问")}</button>
          <button type="button" onClick={() => setConfirmYolo(false)}>{tr("取消")}</button>
        </div>
      </section>}
    </div>
  </div>;
}
