import React, { useCallback, useEffect, useRef, useState } from "react";
import { get, post } from "../../xuenessApi";
import { t as tr } from "../../i18n";
import "../../styles/browser.css";
import { shouldDismissModalOnEscape, useModalFocusScope } from "../shared";
import { DesktopBrowserImport, browserRuntimeLabel, readBrowserRuntime, type BrowserRuntime } from './DesktopBrowserImport';

export type BrowserDataOperation = "cache" | "all";
export interface BrowserRuntimePolicySettings {
  headed: boolean;
  allowLocalhost: boolean;
  allowProxyFakeIp: boolean;
  allowEvaluate: boolean;
  viewportWidth: number;
  viewportHeight: number;
}

export async function readBrowserPolicySettings(): Promise<BrowserRuntimePolicySettings> {
  const result = await get<{ settings: BrowserRuntimePolicySettings }>("/api/browser/settings");
  return result.settings;
}

export async function updateBrowserPolicySetting(patch: Partial<BrowserRuntimePolicySettings>): Promise<BrowserRuntimePolicySettings> {
  const result = await post<{ ok: boolean; settings: BrowserRuntimePolicySettings }>("/api/browser/settings", patch);
  return result.settings;
}

export async function readBrowserProfilePresent(): Promise<boolean> {
  const result = await get<{ profilePresent: boolean }>("/api/browser/data");
  if (typeof result.profilePresent !== "boolean") throw new Error("Invalid browser profile response");
  return result.profilePresent;
}

export async function clearBrowserData(operation: BrowserDataOperation): Promise<void> {
  const payload = operation === "all" ? { operation, confirmed: true } : { operation };
  const result = await post<{ ok: boolean }>("/api/browser/data", payload);
  if (result.ok !== true) throw new Error("Browser data operation did not complete");
}

export interface BrowserSettingsProps {
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => Promise<void>;
  disabled?: boolean;
}

export function BrowserSettings({ enabled, onEnabledChange, disabled = false }: BrowserSettingsProps): React.JSX.Element {
  const [togglePending, setTogglePending] = useState(false);
  const [importPending, setImportPending] = useState(false);
  const [runtime, setRuntime] = useState<BrowserRuntime | null>(null);
  const [policy, setPolicy] = useState<BrowserRuntimePolicySettings | null>(null);
  const [policyPending, setPolicyPending] = useState<keyof BrowserRuntimePolicySettings | null>(null);
  const [operationPending, setOperationPending] = useState<BrowserDataOperation | null>(null);
  const [profilePresent, setProfilePresent] = useState<boolean | null>(null);
  const [profileLoading, setProfileLoading] = useState(enabled);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const allDataButtonRef = useRef<HTMLButtonElement | null>(null);
  const focusReturnRef = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null);
  const profileRequestId = useRef(0);
  useEffect(() => {
    setRuntime(null);
    if (!enabled) return;
    const controller = new AbortController();
    void readBrowserRuntime(controller.signal).then(value => { if (!controller.signal.aborted) setRuntime(value); })
      .catch(() => { if (!controller.signal.aborted) setRuntime({ available: false, browser: null, reason: 'runtime_missing', desktop: false, importEnabled: false }); });
    return () => controller.abort();
  }, [enabled]);
  const imported = useCallback((cleanupPending: boolean) => {
    profileRequestId.current += 1; setProfilePresent(true); setProfileLoading(false);
    setNotice(tr(cleanupPending ? 'Chrome 资料已导入，但旧资料暂未清理，请在浏览器数据中清除。' : 'Chrome 资料已导入。部分站点可能需要重新登录。')); setError('');
  }, []);

  useEffect(() => {
    const requestId = ++profileRequestId.current;
    if (!enabled) {
      setProfilePresent(null);
      setProfileLoading(false);
      setPolicy(null);
      setError("");
      return;
    }
    let current = true;
    setProfileLoading(true);
    void readBrowserPolicySettings()
      .then((settings) => { if (current && requestId === profileRequestId.current) setPolicy(settings); })
      .catch(() => {});
    void readBrowserProfilePresent()
      .then((present) => { if (current && requestId === profileRequestId.current) setProfilePresent(present); })
      .catch((cause: unknown) => { if (current && requestId === profileRequestId.current) setError(cause instanceof Error ? cause.message : String(cause)); })
      .finally(() => { if (current && requestId === profileRequestId.current) setProfileLoading(false); });
    return () => { current = false; };
  }, [enabled]);

  useModalFocusScope({ open: confirmClearAll, dialogRef, initialFocusRef: cancelButtonRef, returnFocusTo: focusReturnRef.current });

  const changeEnabled = async () => {
    if (disabled || togglePending || importPending || operationPending !== null) return;
    setTogglePending(true);
    setError("");
    setNotice("");
    try {
      await onEnabledChange(!enabled);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setTogglePending(false);
    }
  };

  const togglePolicyFlag = async (key: "headed" | "allowLocalhost" | "allowProxyFakeIp" | "allowEvaluate") => {
    if (!enabled || disabled || !policy || policyPending || togglePending || importPending || operationPending !== null) return;
    const next = !policy[key];
    setPolicyPending(key);
    setError("");
    setNotice("");
    try {
      const updated = await updateBrowserPolicySetting({ [key]: next });
      setPolicy(updated);
      setNotice(tr("浏览器运行策略已更新；若后台工作进程曾运行，将在下次调用时自动应用。"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPolicyPending(null);
    }
  };

  const runDataOperation = async (operation: BrowserDataOperation) => {
    if (!enabled || disabled || togglePending || importPending || operationPending !== null) return;
    setOperationPending(operation);
    setError("");
    setNotice("");
    try {
      await clearBrowserData(operation);
      if (operation === "all") {
        profileRequestId.current += 1;
        setProfilePresent(false);
      }
      setNotice(operation === "cache" ? tr("缓存已清理。") : tr("浏览器数据已清理。"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setOperationPending(null);
    }
  };

  const openClearAll = () => {
    if (!enabled || disabled || togglePending || importPending || operationPending !== null) return;
    focusReturnRef.current = allDataButtonRef.current;
    setConfirmClearAll(true);
  };

  const confirmAll = () => {
    setConfirmClearAll(false);
    void runDataOperation("all");
  };

  const profileLabel = !enabled
    ? tr("浏览器控制已关闭")
    : profileLoading
      ? tr("正在读取…")
      : profilePresent === true
        ? tr("已有浏览器资料")
        : profilePresent === false
          ? tr("尚无浏览器资料")
          : tr("浏览器资料状态未知");

  return (
    <section className="xn-browser-settings" data-testid="browser-settings">
      {error && <p className="xn-browser-settings__feedback is-error" role="alert">{tr("浏览器设置失败：")}{error}</p>}
      {notice && <p className="xn-browser-settings__feedback is-success" role="status">{notice}</p>}

      <section className="xn-browser-settings__group" aria-label={tr("浏览器控制")}>
        <div className="xn-browser-settings__card">
          <div className="xn-browser-settings__row">
            <div className="xn-browser-settings__row-copy">
              <div className="xn-browser-settings__control-heading">
                <h5>{tr("启用浏览器控制")}</h5>
                <button
                  type="button"
                  role="switch"
                  aria-label={tr("启用浏览器控制")}
                  aria-describedby="xn-browser-control-description"
                  aria-checked={enabled}
                  aria-busy={togglePending}
                  className={`xn-browser-settings__switch${enabled ? " is-on" : ""}`}
                  disabled={disabled || togglePending || importPending || operationPending !== null}
                  onClick={() => void changeEnabled()}
                ><span /></button>
              </div>
              <p id="xn-browser-control-description">{tr("允许任务使用浏览器控制工具。")}</p>
              {enabled && <p className="xn-browser-settings__runtime" role="status" data-testid="browser-runtime-status">{browserRuntimeLabel(runtime, enabled)}</p>}
            </div>
          </div>
          <DesktopBrowserImport enabled={enabled} disabled={disabled || togglePending || operationPending !== null} runtime={runtime} onImported={imported} onPendingChange={setImportPending} />
        </div>
      </section>

      {enabled && policy && (
        <section className="xn-browser-settings__group" aria-labelledby="xn-browser-policy-title">
          <div className="xn-browser-settings__group-heading">
            <div>
              <h4 id="xn-browser-policy-title">{tr("浏览器安全与运行时策略")}</h4>
              <p>{tr("按状态目录持久保存；严格隐私限制默认关闭，需明确授权后启用。")}</p>
            </div>
          </div>
          <div className="xn-browser-settings__card">
            {([
              ["headed", tr("显示可视化浏览器窗口（有头模式）"), tr("弹出真实的 Chrome/Edge 窗口，方便直观观察或手动登录；关闭时使用后台无头模式。")],
              ["allowLocalhost", tr("允许访问本机开发服务（localhost / 127.0.0.1）"), tr("放行本机回环地址，便于在本地调试和验收 Web 应用；其他内网/私网 IP 仍保持禁止。")],
              ["allowProxyFakeIp", tr("兼容系统代理 FakeIP（198.18.0.0/15）"), tr("https 网页在 FakeIP 代理下本来就能打开，不用开这个。打开以后，没有加密的 http 网页和内网名字也放行。")],
              ["allowEvaluate", tr("允许页面脚本执行（browser_evaluate）"), tr("仅调试复杂页面状态时开启；默认拒绝模型执行任意页面脚本。")],
            ] as const).map(([key, title, desc]) => (
              <div className="xn-browser-settings__row" key={key}>
                <div className="xn-browser-settings__row-copy">
                  <div className="xn-browser-settings__control-heading">
                    <h5>{title}</h5>
                    <button
                      type="button"
                      role="switch"
                      aria-label={title}
                      aria-checked={policy[key]}
                      aria-busy={policyPending === key}
                      className={`xn-browser-settings__switch${policy[key] ? " is-on" : ""}`}
                      disabled={disabled || policyPending !== null || togglePending || importPending || operationPending !== null}
                      onClick={() => void togglePolicyFlag(key)}
                    ><span /></button>
                  </div>
                  <p>{desc}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="xn-browser-settings__group" aria-labelledby="xn-browser-data-title">
        <div className="xn-browser-settings__group-heading">
          <div>
            <h4 id="xn-browser-data-title">{tr("浏览器数据")}</h4>
            <p>{tr("管理此服务的受管理浏览器资料；不会访问个人 Chrome 资料。")}</p>
          </div>
          <span
            className={`xn-browser-settings__profile-state${profilePresent ? " is-present" : ""}`}
            data-testid="browser-profile-status"
            aria-live="polite"
          >{profileLabel}</span>
        </div>
        <div className="xn-browser-settings__card">
          <div className="xn-browser-settings__row">
            <div className="xn-browser-settings__row-copy">
              <h5>{tr("清理缓存")}</h5>
              <p>{tr("移除受管理浏览器的缓存；不会影响个人 Chrome 资料。")}</p>
            </div>
            <button
              type="button"
              data-testid="browser-clear-cache"
              disabled={disabled || !enabled || togglePending || importPending || operationPending !== null}
              aria-busy={operationPending === "cache"}
              onClick={() => void runDataOperation("cache")}
            >{operationPending === "cache" ? tr("正在清理…") : tr("清理缓存")}</button>
          </div>
          <div className="xn-browser-settings__row">
            <div className="xn-browser-settings__row-copy">
              <h5>{tr("清除所有浏览器数据")}</h5>
              <p>{tr("移除缓存和当前服务的受管理浏览器资料，不会更改个人 Chrome 资料。此操作无法撤销。")}</p>
            </div>
            <button
              ref={allDataButtonRef}
              type="button"
              data-testid="browser-clear-all"
              disabled={disabled || !enabled || togglePending || importPending}
              aria-disabled={operationPending !== null}
              aria-busy={operationPending === "all"}
              className="is-destructive"
              onClick={openClearAll}
            >{operationPending === "all" ? tr("正在清理…") : tr("清除所有数据")}</button>
          </div>
        </div>
      </section>

      {confirmClearAll && (
        <div className="xn-browser-settings__backdrop">
          <div
            ref={dialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="xn-browser-clear-title"
            aria-describedby="xn-browser-clear-description"
            tabIndex={-1}
            onKeyDown={event => {
              if (event.key !== "Escape") return;
              event.stopPropagation();
              if (shouldDismissModalOnEscape(event, operationPending !== null)) { event.preventDefault(); setConfirmClearAll(false); }
            }}
            className="xn-browser-settings__dialog"
          >
            <h4 id="xn-browser-clear-title">{tr("清除所有浏览器数据？")}</h4>
            <p id="xn-browser-clear-description">{tr("这会移除缓存和当前服务受管理浏览器中的所有资料，不会影响个人 Chrome 资料。此操作无法撤销。")}</p>
            <div className="xn-browser-settings__dialog-actions">
              <button ref={cancelButtonRef} type="button" disabled={operationPending !== null} onClick={() => setConfirmClearAll(false)}>{tr("取消")}</button>
              <button ref={confirmButtonRef} type="button" disabled={operationPending !== null} className="is-destructive" onClick={confirmAll}>{tr("清除所有数据")}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export default BrowserSettings;
