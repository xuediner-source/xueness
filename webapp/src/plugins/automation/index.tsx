import React, { useEffect, useRef, useState, type FormEvent } from "react";
import {
  approveAutomation,
  createAutomation,
  deleteAutomation,
  listAutomations,
  runAutomation,
  updateAutomation,
  type AutomationRecord,
} from "../../xuenessApi";
import { t as tr, tf } from "../../i18n";
import { OffPeakTasks } from "./OffPeakTasks";
import {
  automationDraftFromRecord,
  completeDraft,
  cronFromScheduleDraft,
  emptyAutomationDraft,
  isQuickDraft,
  planPowers,
  quickNode,
  validateAutomationDraft,
  workflowNodesForApi,
  type AutomationDraft,
} from "./automationModel";
import { AutomationCard } from "./AutomationCard";
import { AutomationDetail } from "./AutomationDetail";
import { AutomationForm } from "./AutomationForm";
import { AutomationQuickForm } from "./AutomationQuickForm";
import { AUTOMATION_STARTERS, draftFromStarter } from "./automationStarters";
import { describeCronSchedule } from "./automationModel";
import { formatCommandArgv } from "../../xuenessWorkbench";
import "../../styles/automation.css";

import { shouldDismissModalOnEscape, useModalFocusScope } from "../shared";

export { AutomationCard } from "./AutomationCard";
export { AutomationDetail } from "./AutomationDetail";

type ConfirmAction = { kind: "approve" | "delete" | "run"; record: AutomationRecord };

function errorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text === "real provider disabled by host" ? tr("这台服务器没有开放模型请求，所以不能批准使用模型的计划。") : text;
}

/** What the plan will be allowed to do, in the words of the person approving it. */
function ApprovalFacts({ record, allowReal, onAllowReal }: { record: AutomationRecord; allowReal: boolean; onAllowReal: (allowed: boolean) => void }): React.JSX.Element {
  const { model, writes, commands } = planPowers(record);
  return <>
    <ul className="xn-automation__facts">
      <li>{describeCronSchedule(record.schedule, tr, tf)} · {record.timezone}</li>
      <li><code>{record.workflow.root}</code></li>
      {commands.map((argv, index) => <li key={index}>{tr("运行命令：")}<code>{formatCommandArgv(argv)}</code></li>)}
      {model && <li>{writes ? tr("可以改动这个文件夹里的文件；需要批准的命令不会执行。") : tr("只读取文件，不会改动。")}</li>}
    </ul>
    {model && <label className="xn-automation__checkbox">
      <input type="checkbox" checked={allowReal} onChange={(event) => onAllowReal(event.target.checked)} />
      {tr("允许使用模型，每次运行都会产生用量")}
    </label>}
    {model && !allowReal && <p>{tr("不允许使用模型的话，这个计划每次都会失败。")}</p>}
  </>;
}

export function XuenessAutomationsPanel({
  offPeakEnabled = false, embedded = false,
}: {
  /** 闲时任务区块只在 automation 插件生效时渲染；默认关闭，容器传入实际归属。
   * `embedded`: inside a settings page that already shows the title, so only the actions stay. */
  offPeakEnabled?: boolean; embedded?: boolean;
}): React.JSX.Element {
  const [items, setItems] = useState<AutomationRecord[]>([]);
  const [form, setForm] = useState<AutomationDraft>(() => emptyAutomationDraft());
  const [editing, setEditing] = useState<string | null>(null);
  /** The short form asks for one task; the detailed one shows every step. */
  const [formOpen, setFormOpen] = useState<"quick" | "detailed" | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmAction | null>(null);
  const [allowReal, setAllowReal] = useState(false);
  const confirmDialogRef = useRef<HTMLElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const mountedRef = useRef(true);
  useModalFocusScope({ open: confirm !== null, dialogRef: confirmDialogRef, initialFocusRef: confirmCancelRef });

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const res = await listAutomations();
      if (!mountedRef.current) return;
      setItems(res.automations);
      setError("");
    } catch (cause) {
      if (mountedRef.current) setError(errorMessage(cause));
    } finally {
      if (mountedRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  };
  useEffect(() => { void refresh(); }, []);

  const mutate = async <T,>(operation: () => Promise<T>, after?: (value: T) => void) => {
    setBusy(true);
    setError("");
    try {
      const value = await operation();
      if (!mountedRef.current) return;
      await refresh();
      if (!mountedRef.current) return;
      after?.(value);
    } catch (cause) {
      if (mountedRef.current) setError(errorMessage(cause));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const resetForm = () => {
    setForm(emptyAutomationDraft());
    setEditing(null);
    setFormOpen(null);
  };

  const begin = (draft: AutomationDraft, id: string | null) => {
    setForm(draft);
    setEditing(id);
    setDetailId(null);
    setError("");
    setFormOpen(isQuickDraft(draft) ? "quick" : "detailed");
  };
  const beginCreate = () => begin({ ...emptyAutomationDraft(), nodes: [quickNode()] }, null);
  const beginEdit = (record: AutomationRecord) => begin(automationDraftFromRecord(record), record.id);
  /** A plan runs only after approval, so saving one leads straight to it. */
  const askApproval = (record: AutomationRecord) => { setAllowReal(planPowers(record).model); setConfirm({ kind: "approve", record }); };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const draft = completeDraft(form), validation = validateAutomationDraft(draft);
    if (validation) {
      setError(tr(validation));
      return;
    }
    const data = {
      name: draft.name.trim(),
      schedule: cronFromScheduleDraft(draft.schedule),
      timezone: draft.timezone.trim(),
      enabled: draft.enabled,
      workflow: {
        root: draft.root.trim(),
        name: draft.workflowName.trim(),
        nodes: workflowNodesForApi(draft.nodes),
        concurrency: draft.concurrency,
      },
    };
    await mutate(
      () => editing ? updateAutomation(editing, data) : createAutomation(data),
      ({ automation }) => {
        resetForm();
        setDetailId(null);
        if (!automation.approved) askApproval(automation);
      },
    );
  };

  const selected = items.find((item) => item.id === detailId) ?? null;
  const enabledCount = items.filter((item) => item.enabled).length;
  const approvalCount = items.filter((item) => !item.approved).length;

  const confirmAction = async () => {
    if (!confirm) return;
    const current = confirm;
    setConfirm(null);
    if (current.kind === "delete") {
      await mutate(() => deleteAutomation(current.record.id), () => {
        if (detailId === current.record.id) setDetailId(null);
      });
    } else if (current.kind === "approve") {
      await mutate(() => approveAutomation(current.record.id, allowReal));
    } else {
      await mutate(() => runAutomation(current.record.id), () => setDetailId(current.record.id));
    }
  };

  return (
    <section className="xn-automation" data-testid="automations-panel" data-embedded={embedded || undefined} aria-labelledby={embedded ? undefined : "xn-automation-title"} aria-label={embedded ? tr("自动化") : undefined}>
      <header className="xn-automation__header">
        {embedded ? <p className="xn-automation__lede">{tr("管理定时计划、工作流步骤、审批状态和运行记录。当前支持定时触发。")}</p> : <div>
          <span className="xn-automation__eyebrow">{tr("本地计划")}</span>
          <h3 id="xn-automation-title">{tr("自动化")}</h3>
          <p>{tr("管理定时计划、工作流步骤、审批状态和运行记录。当前支持定时触发。")}</p>
        </div>}
        <div className="xn-automation__header-actions">
          <button type="button" disabled={busy || refreshing} onClick={() => void refresh()} aria-busy={refreshing}>
            {refreshing ? tr("正在刷新…") : tr("刷新")}
          </button>
          <button type="button" className="xn-automation__button--primary" disabled={busy} onClick={beginCreate}>{tr("新建定时计划")}</button>
        </div>
      </header>

      {(loading || items.length > 0) && <div className="xn-automation__overview" role="group" aria-label={tr("计划概览")} data-testid="automation-overview">
        <div className="xn-automation__metric"><span>{tr("计划总数")}</span><strong>{loading ? "—" : items.length}</strong></div>
        <div className="xn-automation__metric"><span>{tr("已启用")}</span><strong>{loading ? "—" : enabledCount}</strong></div>
        <div className="xn-automation__metric"><span>{tr("待审批")}</span><strong>{loading ? "—" : approvalCount}</strong></div>
      </div>}

      {error && <p className="xn-automation__error" role="alert">{tr("自动化操作失败：")}{error}</p>}

      {formOpen === "quick" && <AutomationQuickForm key={editing ?? "new"} draft={form} setDraft={setForm} editing={Boolean(editing)} busy={busy}
        onSubmit={(event) => void save(event)} onCancel={resetForm} onDetailed={() => setFormOpen("detailed")} />}
      {formOpen === "detailed" && (
        <AutomationForm
          draft={form}
          setDraft={setForm}
          editing={Boolean(editing)}
          busy={busy}
          onSubmit={(event) => void save(event)}
          onCancel={resetForm}
        />
      )}

      {selected ? (
        <AutomationDetail
          record={selected}
          busy={busy}
          onBack={() => setDetailId(null)}
          onEdit={() => beginEdit(selected)}
          onApprove={() => askApproval(selected)}
          onRun={() => setConfirm({ kind: "run", record: selected })}
          onDelete={() => setConfirm({ kind: "delete", record: selected })}
        />
      ) : (
        <>
        {(items.length > 0 || !formOpen) && <section className="xn-automation__list-section" aria-labelledby="xn-automation-list-title">
          <div className="xn-automation__section-heading">
            <h4 id="xn-automation-list-title">{tr("定时计划")} <span>{loading ? "—" : items.length}</span></h4>
          </div>
          {loading && items.length === 0 ? (
            <div className="xn-automation__empty xn-automation__loading" role="status" aria-live="polite">
              <span className="xn-automation__loading-mark" aria-hidden="true" />
              <span>{tr("正在加载计划…")}</span>
            </div>
          ) : items.length === 0 ? (
            <div className="xn-automation__starters" data-testid="automation-starters">
              <p>{tr("让助手按时替你看一眼项目。选一个开始，再改成你要的样子：")}</p>
              <ul>{AUTOMATION_STARTERS.map((starter) => { const draft = draftFromStarter(starter, tr); return (
                <li key={starter.id}><button type="button" onClick={() => begin(draft, null)}>
                  <em>{describeCronSchedule(cronFromScheduleDraft(draft.schedule), tr, tf)}</em>
                  <strong>{tr(starter.name)}</strong><span>{tr(starter.what)}</span>
                </button></li>
              ); })}</ul>
            </div>
          ) : (
            <div className="xn-automation__list">
              {items.map((record) => (
                <AutomationCard
                  key={record.id}
                  record={record}
                  busy={busy}
                  onOpen={() => setDetailId(record.id)}
                  onEdit={() => beginEdit(record)}
                  onApprove={() => askApproval(record)}
                  onRun={() => setConfirm({ kind: "run", record })}
                  onDelete={() => setConfirm({ kind: "delete", record })}
                />
              ))}
            </div>
          )}
        </section>}
        <OffPeakTasks enabled={offPeakEnabled} />
        </>
      )}

      {confirm && (
        <div className="xn-automation__backdrop">
          <section ref={confirmDialogRef} tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby="xn-automation-confirm-title" aria-describedby="xn-automation-confirm-description" onKeyDown={event => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            if (shouldDismissModalOnEscape(event, busy)) { event.preventDefault(); setConfirm(null); }
          }}>
            <h3 id="xn-automation-confirm-title">
              {confirm.kind === "delete" ? tr("删除自动化") : confirm.kind === "approve" ? tr("批准定时计划") : tr("立即运行")}
            </h3>
            <p id="xn-automation-confirm-description">
              {confirm.kind === "delete"
                ? tr("删除此计划及其保留的运行记录？")
                : confirm.kind === "approve"
                  ? tr("批准后，到时间就会自动运行，不再逐次询问。计划一改动，就要重新批准。")
                  : tr("这会创建一次运行记录。未经批准的计划会进入待审批状态。")}
            </p>
            <strong>{confirm.record.name}</strong>
            {confirm.kind === "approve" && <ApprovalFacts record={confirm.record} allowReal={allowReal} onAllowReal={setAllowReal} />}
            <div className="xn-automation__dialog-actions">
              <button ref={confirmCancelRef} type="button" disabled={busy} onClick={() => setConfirm(null)}>{confirm.kind === "approve" ? tr("先不批准") : tr("取消")}</button>
              <button type="button" className={confirm.kind === "delete" ? "xn-automation__button--danger" : "xn-automation__button--primary"} disabled={busy} onClick={() => void confirmAction()}>{confirm.kind === "delete" ? tr("删除") : confirm.kind === "approve" ? tr("批准") : tr("立即运行")}</button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
