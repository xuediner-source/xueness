import React, { useEffect, useState } from "react";
import { t as tr } from "../../i18n";
import { get } from "../../xuenessApi";
import { SimpleMarkdown } from "../../XuenessShell";
import { OperationStatus } from "../shared";

type Step = { id: string; status: string; summary: string; error: string; log: string };
type Run = { status?: string; nodes?: Record<string, { status?: string; summary?: string; error?: string }> };
const MAX_LOGS = 8, POLL_MS = 3000;
const ENDED = new Set(["completed", "failed", "cancelled", "paused", "awaiting_user", "draft"]);
/** The failures a person can do something about; the rest is shown as it is. */
const REASONS: Readonly<Record<string, string>> = {
  "no usable model; choose one for this step or save a default model": "没有可用的模型。给这个计划选一个模型，或先在模型菜单里设一个默认模型。",
  "node execution failed; inspect local configuration": "这一步没能运行。请检查模型是否可用、文件夹是否还在，然后再试一次。",
  "command denied in plan mode": "当前是只读模式，不能运行命令。",
  "providers plugin disabled": "模型供应商插件已经关闭。", "workflows plugin disabled": "工作流插件已经关闭。",
};
const reason = (error: string): string => Object.hasOwn(REASONS, error) ? tr(REASONS[error]!) : error;
const waiting = (status: string): boolean => ["", "pending", "queued", "running"].includes(status);

/** What a run answered: each step's closing words, or its output when it has none. Follows a run that is still going. */
export function AutomationRunResult({ workflowId }: { workflowId: string }): React.JSX.Element {
  const [state, setState] = useState<{ status: string; steps: Step[] | null; error: string }>({ status: "", steps: null, error: "" });
  useEffect(() => {
    const request = new AbortController(), base = `/api/workflows/${encodeURIComponent(workflowId)}`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (): Promise<void> => {
      try {
        const run = await get<Run>(base, request.signal), status = run.status ?? "";
        const steps = Object.entries(run.nodes ?? {}).map(([id, node]): Step => ({ id, status: node.status ?? "", summary: node.summary?.trim() ?? "", error: node.error?.trim() ?? "", log: "" }));
        await Promise.all(steps.filter((step) => !step.summary && !waiting(step.status)).slice(0, MAX_LOGS).map(async (step) => {
          step.log = (await get<{ output?: string }>(`${base}/logs/${encodeURIComponent(step.id)}`, request.signal).catch(() => null))?.output?.trim() ?? "";
        }));
        if (request.signal.aborted) return;
        setState({ status, steps, error: "" });
        if (!ENDED.has(status)) timer = setTimeout(() => void load(), POLL_MS);
      } catch (error) {
        if (!request.signal.aborted) setState({ status: "", steps: null, error: error instanceof Error ? error.message : String(error) });
      }
    };
    void load();
    return () => { request.abort(); clearTimeout(timer); };
  }, [workflowId]);
  if (state.error) return <p className="xn-automation__error-text" role="alert">{tr("读不到这次的结果：")}{state.error}</p>;
  if (!state.steps) return <p role="status">{tr("正在读取…")}</p>;
  return (
    <div className="xn-automation__result" data-testid="automation-result">
      <p className="xn-automation__result-status" role="status"><OperationStatus status={state.status} /></p>
      {state.steps.map((step) => (
        <section key={step.id}>
          {state.steps!.length > 1 && <h6>{step.id}</h6>}
          {step.error && <p className="xn-automation__error-text">{reason(step.error)}</p>}
          {step.summary ? <SimpleMarkdown text={step.summary} /> : step.log ? <pre>{step.log}</pre>
            : !step.error && <p>{waiting(step.status) ? tr("还在运行，结束后这里会显示结果。") : tr("这一步没有留下文字。")}</p>}
        </section>
      ))}
      {(state.status === "paused" || state.status === "awaiting_user") && <p>{tr("运行停下来了：有一步需要批准或回答，而无人值守时没有人能回应。可以把任务改成只读取和总结，再运行一次。")}</p>}
    </div>
  );
}
