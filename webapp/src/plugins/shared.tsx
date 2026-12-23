import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t as tr } from "../i18n";
import { listPlugins, setPluginEnabled, type XuenessPlugin } from "../xuenessApi";
import { isImeComposingEvent, isModKeyPressed } from "../xuenessShortcutDisplay";

export function evaluatePendingQuestionKey(
  event: {
    key: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    keyCode?: number;
    isComposing?: boolean;
    nativeEvent?: { isComposing?: boolean; keyCode?: number };
    compositionActive?: boolean;
  },
  options: { platform?: string } = {},
): "submit" | null {
  if (isImeComposingEvent(event) || event.altKey || event.shiftKey) return null;
  if (event.key === "Enter" && isModKeyPressed(event, options.platform)) return "submit";
  return null;
}

type FocusRef = { current: HTMLElement | null };

/**
 * All plugin-owned modal dialogs share the same focus boundary behavior.
 * Keeping it here prevents each feature plugin from implementing a subtly
 * different keyboard trap or leaving focus behind after dismissal.
 */
export function useModalFocusScope({
  open,
  dialogRef,
  initialFocusRef,
  returnFocusTo,
}: {
  open: boolean;
  dialogRef: FocusRef;
  initialFocusRef?: FocusRef;
  returnFocusTo?: HTMLElement | null;
}): void {
  React.useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = returnFocusTo ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const focusable = () => Array.from(dialog.querySelectorAll<HTMLElement>(
      'a[href],button:not(:disabled):not([aria-disabled="true"]),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])',
    )).filter(element => element.getAttribute("aria-hidden") !== "true" && element.getClientRects().length > 0);
    const isTopmost = () => Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"]')).at(-1) === dialog;
    const focusInitial = () => (initialFocusRef?.current ?? focusable()[0] ?? dialog).focus({ preventScroll: true });
    const focusFrame = window.requestAnimationFrame(focusInitial);
    let refocusing = false;
    const keepFocusInside = (event: FocusEvent) => {
      if (refocusing || !isTopmost() || dialog.contains(event.target as Node)) return;
      refocusing = true;
      try {
        focusInitial();
      } finally {
        refocusing = false;
      }
    };
    const trapTab = (event: KeyboardEvent) => {
      if (!isTopmost() || event.key !== "Tab") return;
      const items = focusable();
      if (!items.length) {
        event.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }
      const index = items.indexOf(document.activeElement as HTMLElement);
      if (index < 0 || (event.shiftKey && index === 0)) {
        event.preventDefault();
        (event.shiftKey ? items.at(-1) : items[0])?.focus({ preventScroll: true });
      } else if (!event.shiftKey && index === items.length - 1) {
        event.preventDefault();
        items[0]?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("focusin", keepFocusInside, true);
    document.addEventListener("keydown", trapTab, true);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("focusin", keepFocusInside, true);
      document.removeEventListener("keydown", trapTab, true);
      window.requestAnimationFrame(() => {
        const remaining = Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"]')).at(-1);
        if (remaining && opener && !remaining.contains(opener)) return;
        if (opener?.isConnected) opener.focus({ preventScroll: true });
      });
    };
  }, [open, dialogRef, initialFocusRef, returnFocusTo]);
}

/**
 * Panel data that loads whenever `active` holds as `deps` change (each panel
 * passes its own trigger list). Errors keep the last value; nothing loads while
 * the panel or its plugin is off.
 */
export function usePanelResource<T>(
  active: boolean,
  load: () => Promise<{ ok: true; value: T } | { ok: false; error: string }>,
  initial: T,
  deps: React.DependencyList,
) {
  const mountedRef = React.useRef(true);
  const requestSeqRef = React.useRef(0);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, []);
  const [value, setValue] = React.useState<T>(initial);
  const [error, setError] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  React.useEffect(() => {
    const seq = ++requestSeqRef.current;
    let cancelled = false;
    if (!active) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void (async () => {
      try {
        const res = await load();
        if (cancelled || !mountedRef.current || seq !== requestSeqRef.current) return;
        setLoading(false);
        if (res.ok) {
          setValue(res.value);
          setError("");
        } else {
          setError(res.error);
        }
      } catch (reason) {
        if (cancelled || !mountedRef.current || seq !== requestSeqRef.current) return;
        setLoading(false);
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    })();
    return () => {
      cancelled = true;
      if (requestSeqRef.current === seq) requestSeqRef.current += 1;
    };
  }, deps);
  return { value, error, loading };
}

export function ConfirmActionDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  busy = false,
  danger = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  busy?: boolean;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): React.JSX.Element | null {
  const dialogRef = useRef<HTMLElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();
  const descId = useId();
  useModalFocusScope({ open, dialogRef, initialFocusRef: cancelRef });
  if (!open) return null;
  const content = (
    <div
      className="xn-confirm-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <section
        ref={dialogRef}
        className="xn-confirm-dialog"
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          if (!shouldDismissModalOnEscape(event, busy)) { event.stopPropagation(); return; }
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }}
      >
        <h3 id={titleId} className="xn-confirm-dialog__title">{title}</h3>
        <p id={descId} className="xn-confirm-dialog__desc">{description}</p>
        <div className="xn-confirm-dialog__actions">
          <button ref={cancelRef} type="button" className="xn-confirm-dialog__btn" disabled={busy} onClick={onCancel}>{cancelLabel ?? tr("取消")}</button>
          <button
            type="button"
            className={danger ? "xn-confirm-dialog__btn xn-confirm-dialog__btn--danger" : "xn-confirm-dialog__btn xn-confirm-dialog__btn--primary"}
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel ?? tr("确认")}
          </button>
        </div>
      </section>
    </div>
  );
  return typeof document !== "undefined" && document.body ? createPortal(content, document.body) : content;
}

export function shouldDismissModalOnEscape(event: {
  key: string;
  isComposing?: boolean;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
  keyCode?: number;
  compositionActive?: boolean;
}, busy = false): boolean {
  if (event.key !== "Escape" || busy) return false;
  return !isImeComposingEvent(event);
}

const STATUS_LABELS: Record<string, string> = { created: '待执行', pending: '等待中', queued: '已排队', running: '运行中', pausing: '正在暂停', paused: '已暂停', stopping: '正在取消', cancelled: '已取消', completed: '已完成', failed: '失败', interrupted: '已中断', blocked: '受阻', closed: '已关闭' };
export function OperationStatus({ status }: { status: string }) { return <span className="xn-operation-status" data-status={status}><span aria-hidden="true" />{tr(STATUS_LABELS[status] || status)}</span>; }
export function OperationHeader({ icon, title, description }: { icon: React.ReactNode; title: string; description: string }) { return <header className="xn-operation-heading"><span className="xn-operation-heading__icon" aria-hidden="true">{icon}</span><div><h2>{title}</h2><p>{description}</p></div></header>; }

export function FeatureUnavailable({ feature, onManage }: { feature: string; onManage: () => void }) {
  return (
    <div className="xn-feature-unavailable" role="status">
      <h2>{tr("模块不可用：")}{feature}</h2>
      <p>{tr("此模块已停用或依赖未启用。可在插件管理中调整。")}</p>
      <button type="button" onClick={onManage}>{tr("打开插件管理")}</button>
    </div>
  );
}

/** In place of the workbench while Xueness's own service cannot be reached; `usePluginCatalog` keeps trying by itself. */
export function ServiceUnavailable({ detail, busy, onRetry }: { detail: string; busy: boolean; onRetry: () => void }) {
  return (
    <section className="xn-service-unavailable" role="status" data-testid="service-unavailable">
      <svg viewBox="0 0 240 40" aria-hidden="true" fill="none" stroke="currentColor">
        <path d="M8 20H92M148 20H232" strokeWidth="1.5" />
        <path d="M100 20H140" strokeWidth="2" strokeDasharray="1 6" strokeLinecap="round" />
        <circle cx="96" cy="20" r="4.5" fill="currentColor" stroke="none" />
        <circle cx="144" cy="20" r="4" strokeWidth="1.5" />
      </svg>
      <h2>{tr("连不上 Xueness 后台服务")}</h2>
      <p>{tr("会话和设置都还在这台电脑上。服务恢复后，这里会自动接上。")}</p>
      <button type="button" className="xn-btn xn-btn--md xn-btn--secondary" disabled={busy} onClick={onRetry}>{busy ? tr("正在连接…") : tr("现在重试")}</button>
      {detail && detail !== tr("连不上 Xueness 后台服务，请确认它还在运行。") && <small>{detail}</small>}
    </section>
  );
}

/** The server's plugin catalog: every feature asks `isPluginEffective` before it mounts or requests. */
const CATALOG_RETRY_MS = [1500, 3000, 6000, 12_000] as const;
export function usePluginCatalog() {
  const [pluginCatalog, setPluginCatalog] = useState<XuenessPlugin[]>([]);
  const [pluginCatalogLoading, setPluginCatalogLoading] = useState(true);
  const [pluginCatalogReady, setPluginCatalogReady] = useState(false);
  const [pluginCatalogError, setPluginCatalogError] = useState("");
  const isPluginEffective = useCallback(
    (id: string) => pluginCatalogReady && pluginCatalog.some((plugin) => plugin.id === id && plugin.effective),
    [pluginCatalog, pluginCatalogReady],
  );
  // In-flight and queued reads must consult the current catalog, not an old closure.
  const pluginEffectiveRef = useRef(isPluginEffective);
  pluginEffectiveRef.current = isPluginEffective;
  const isSessionsEffective = useCallback(() => pluginEffectiveRef.current("sessions"), []);
  const mountedRef = useRef(true);
  const catalogSeqRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      catalogSeqRef.current += 1;
    };
  }, []);

  const refreshPluginCatalog = useCallback(async () => {
    const seq = ++catalogSeqRef.current;
    setPluginCatalogLoading(true);
    try {
      const result = await listPlugins();
      if (!mountedRef.current || seq !== catalogSeqRef.current) return;
      setPluginCatalog(result.plugins);
      setPluginCatalogError("");
    } catch (reason) {
      if (!mountedRef.current || seq !== catalogSeqRef.current) return;
      setPluginCatalogError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mountedRef.current && seq === catalogSeqRef.current) {
        setPluginCatalogReady(true);
        setPluginCatalogLoading(false);
      }
    }
  }, []);
  const togglePlugin = useCallback(async (id: string, enabled: boolean) => {
    const seq = ++catalogSeqRef.current;
    try {
      const result = await setPluginEnabled(id, enabled);
      if (!mountedRef.current || seq !== catalogSeqRef.current) return;
      setPluginCatalog(result.plugins);
      setPluginCatalogError("");
      setPluginCatalogReady(true);
    } catch (reason) {
      if (mountedRef.current) {
        await refreshPluginCatalog();
      }
      throw reason;
    }
  }, [refreshPluginCatalog]);

  useEffect(() => {
    void refreshPluginCatalog();
  }, [refreshPluginCatalog]);

  // Without a catalog nothing can start, so a failed first read is repeated until the service answers.
  const serviceUnavailable = pluginCatalogReady && pluginCatalog.length === 0 && pluginCatalogError !== "";
  const catalogRetriesRef = useRef(0);
  useEffect(() => {
    if (!serviceUnavailable) { catalogRetriesRef.current = 0; return; }
    if (pluginCatalogLoading) return;
    const retry = () => { catalogRetriesRef.current += 1; void refreshPluginCatalog(); };
    const timer = window.setTimeout(retry, CATALOG_RETRY_MS[Math.min(catalogRetriesRef.current, CATALOG_RETRY_MS.length - 1)]);
    window.addEventListener("online", retry);
    return () => { window.clearTimeout(timer); window.removeEventListener("online", retry); };
  }, [serviceUnavailable, pluginCatalogLoading, refreshPluginCatalog]);

  return { pluginCatalog, pluginCatalogLoading, pluginCatalogReady, pluginCatalogError, serviceUnavailable, isPluginEffective, pluginEffectiveRef, isSessionsEffective, refreshPluginCatalog, togglePlugin };
}
