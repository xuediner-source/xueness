/**
 * The phone's model sheet: which configured model runs, its thinking effort, and the permission mode. In an
 * open conversation the choice also switches that conversation (next request); full access asks first.
 * Also exports MobileErrorBoundary so the mobile app never white-screens on optional plugin or render errors.
 */
import React, { useEffect, useRef, useState } from "react";
import { t as tr, tf, useLocale } from "../../../i18n";
import { reasoningEffortLabel, reasoningSliderIsOffLevel } from "../../sessions/reasoningLevels";
import {
  detectPhoneAuthBlock,
  localizeMobileError,
  setSessionModel,
  setSessionPermission,
  type ComposerCatalog,
  type MobileChoices,
  type PermissionMode,
  type PhoneAuthBlock,
} from "./mobileApi";
import { useBackHandler } from "./mobileBackStack";

const PERMISSIONS: [PermissionMode, string, string][] = [
  ["build", "变更前确认", "改文件、运行命令前先问你"],
  ["edit", "自动编辑", "自动改文件，运行命令前问你"],
  ["plan", "计划", "只做计划，不改动"],
  ["guarded", "守护执行", "按规则自动判断"],
  ["yolo", "完全访问", "跳过全部审批：直接改文件、运行命令"],
];

export const permissionLabel = (mode: PermissionMode): string => tr(PERMISSIONS.find(([id]) => id === mode)?.[1] ?? mode);

export class MobileErrorBoundary extends React.Component<{
  children: React.ReactNode;
  resetKey?: string;
  onBack?: () => void;
}, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  componentDidUpdate(previous: Readonly<typeof this.props>): void {
    if (previous.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false });
  }
  render(): React.ReactNode {
    if (!this.state.failed) return this.props.children;
    return <div className="xn-m-recovery">
      <section className="xn-m-recovery__card" role="alert">
        <strong>{tr("界面暂时无法显示")}</strong>
        <p className="xn-m-note">{tr("已保存的会话和设置不会丢失。你可以重试或返回会话列表。")}</p>
        <div className="xn-m-card__actions">
          <button type="button" className="xn-m-primary" onClick={() => this.setState({ failed: false })}>{tr("重试")}</button>
          {this.props.onBack && <button type="button" onClick={() => { this.setState({ failed: false }); this.props.onBack?.(); }}>{tr("返回列表")}</button>}
        </div>
      </section>
    </div>;
  }
}

export function MobileControls({
  catalog,
  choices,
  sessionId,
  sessionPermission,
  catalogError,
  onRetryCatalog,
  onChange,
  onAuthBlock,
  onClose,
}: {
  catalog: ComposerCatalog | null;
  choices: MobileChoices | null;
  sessionId: string | null;
  sessionPermission?: PermissionMode | null;
  catalogError?: string;
  onRetryCatalog?: () => void;
  onChange(next: MobileChoices, confirmedYolo?: boolean): void;
  onAuthBlock?: (block: PhoneAuthBlock) => void;
  onClose(): void;
}): React.JSX.Element {
  useLocale();
  const [confirmYolo, setConfirmYolo] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const confirmRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (confirmYolo) confirmRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [confirmYolo]);

  useBackHandler(true, () => { onClose(); return true; });
  useBackHandler(confirmYolo, () => { setConfirmYolo(false); return true; });

  const models = catalog?.models.filter(model => model.configured) ?? [];
  const current = models.find(model => model.id === choices?.providerId && model.model === choices?.model);
  const activePermission: PermissionMode = sessionId && sessionPermission
    ? sessionPermission
    : (choices?.permission ?? "build");

  const apply = async (next: MobileChoices, part: "model" | "permission", confirmedYolo = false) => {
    if (saving) return;
    setError("");
    if (!sessionId) {
      onChange(next, confirmedYolo);
      return;
    }
    setSaving(true);
    try {
      if (part === "model") await setSessionModel(sessionId, next);
      else await setSessionPermission(sessionId, next.permission, confirmedYolo);
      onChange(next, confirmedYolo);
    } catch (cause) {
      const block = detectPhoneAuthBlock(cause);
      if (block && onAuthBlock) { onAuthBlock(block); return; }
      setError(localizeMobileError(cause));
    } finally {
      setSaving(false);
    }
  };

  const pickPermission = (mode: PermissionMode) => {
    if (!choices || saving) return;
    if (mode === "yolo" && activePermission !== "yolo") { setConfirmYolo(true); return; }
    setConfirmYolo(false);
    void apply({ ...choices, permission: mode }, "permission", false);
  };

  return <div className="xn-m-sheet" role="dialog" aria-modal="true" aria-label={tr("模型与权限")}>
    <button type="button" className="xn-m-sheet__scrim" aria-label={tr("关闭")} onClick={onClose} />
    <div className="xn-m-sheet__body">
      <header>
        <strong>{tr("模型与权限")}</strong>
        <button type="button" className="xn-m-chip" onClick={onClose}>{tr("完成")}</button>
      </header>
      {error && <p className="xn-m-error" role="alert">{error}</p>}
      {catalogError && <div className="xn-m-card xn-m-card--danger" role="alert">
        <p>{catalogError}</p>
        {onRetryCatalog && <div className="xn-m-card__actions">
          <button type="button" onClick={onRetryCatalog}>{tr("重试")}</button>
        </div>}
      </div>}
      <h3>{tr("模型")}</h3>
      {models.length === 0 ? <p className="xn-m-muted">{tr("电脑上还没有配置好的模型。")}</p> : <ul className="xn-m-options">
        {models.map(model => <li key={`${model.id}/${model.model}`}>
          <button type="button" disabled={saving || !choices} aria-pressed={model === current}
            onClick={() => choices && void apply({ ...choices, providerId: model.id, model: model.model, effort: model.reasoningLevels.includes(choices.effort) ? choices.effort : "" }, "model")}>
            <span>{model.name}</span><small>{model.supplierName ?? model.model}</small>
          </button>
        </li>)}
      </ul>}
      {current && (current.reasoningLevels.length > 0 || catalog?.persistentMode) && <>
        <h3>{tr("思考强度")}</h3>
        <div className="xn-m-segments">
          {["", ...current.reasoningLevels].map(level => <button key={level || "auto"} type="button" disabled={saving || !choices}
            aria-pressed={!choices?.persistent && (choices?.effort ?? "") === level}
            onClick={() => choices && void apply({ ...choices, effort: level, persistent: false }, "model")}>{reasoningEffortLabel(level || undefined)}</button>)}
          {catalog?.persistentMode && <button type="button" disabled={saving || !choices} aria-pressed={choices?.persistent === true}
            onClick={() => choices && void apply({ ...choices, effort: current.reasoningLevels.filter(level => !reasoningSliderIsOffLevel(level)).at(-1) ?? "", persistent: true }, "model")}>{tr("持续")}</button>}
        </div>
        {catalog?.persistentMode && choices?.persistent && <p className="xn-m-note">{tf("一直做到核验通过，最多 {0} 轮、{1} 分钟。", [catalog.persistentMode.rounds, catalog.persistentMode.minutes])}</p>}
      </>}
      <h3>{tr("权限")}</h3>
      <ul className="xn-m-options">
        {PERMISSIONS.map(([mode, label, hint]) => <li key={mode}>
          <button type="button" disabled={saving || !choices} aria-pressed={choices ? activePermission === mode : false}
            data-danger={mode === "yolo" || undefined} onClick={() => pickPermission(mode)}>
            <span>{tr(label)}</span><small>{tr(hint)}</small>
          </button>
        </li>)}
      </ul>
    </div>
    {confirmYolo && choices && <div className="xn-m-modal">
      <button type="button" className="xn-m-sheet__scrim" aria-label={tr("取消")} onClick={() => setConfirmYolo(false)} />
      <section ref={confirmRef} className="xn-m-card xn-m-card--danger xn-m-modal__card" role="alertdialog" aria-modal="true" aria-label={tr("切换到完全访问？")}>
        <strong>{tr("切换到完全访问？")}</strong>
        <p>{tr("完全访问会跳过全部工具审批与应用权限规则：Agent 可以直接改文件、运行命令、使用浏览器和已连接工具，可能造成文件丢失或执行非预期指令。你可以随时切回变更前确认。")}</p>
        <div className="xn-m-card__actions">
          <button type="button" className="xn-m-danger" disabled={saving}
            onClick={() => { setConfirmYolo(false); void apply({ ...choices, permission: "yolo" }, "permission", true); }}>{tr("确认完全访问")}</button>
          <button type="button" disabled={saving} onClick={() => setConfirmYolo(false)}>{tr("取消")}</button>
        </div>
      </section>
    </div>}
  </div>;
}
