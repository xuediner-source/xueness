import React from "react";
import { t as tr, tf } from "../../i18n";
import { Select } from "../../ui/Select";
import "../../styles/subagent-settings.css";

/** Choices for one child's wall-clock budget, in seconds (backend accepts 60–3600). */
export const SUBAGENT_WALL_CHOICES = [120, 300, 600, 1200, 1800, 3600] as const;
export const SUBAGENT_WALL_DEFAULT = 600;

export function subagentWallChoice(value: unknown): number {
  return typeof value === "number" && (SUBAGENT_WALL_CHOICES as readonly number[]).includes(value) ? value : SUBAGENT_WALL_DEFAULT;
}

/** Choices for one child's model steps (backend accepts 2–40). */
export const SUBAGENT_STEP_CHOICES = [4, 8, 12, 20, 30] as const;
// Owner decision 2026-12-01: 4 steps only covered reading about four files; the default is 12.
export const SUBAGENT_STEPS_DEFAULT = 12;
export function subagentStepChoice(value: unknown): number {
  return typeof value === "number" && (SUBAGENT_STEP_CHOICES as readonly number[]).includes(value) ? value : SUBAGENT_STEPS_DEFAULT;
}

/**
 * Whether the model may delegate at all, and how long one child may run. Both
 * used to live elsewhere or nowhere: the switch sat under 扩展与维护 → Agent 访问
 * (off by default), and the budget was a fixed 120 s that slow models could not
 * finish in. The switch stays off by default; this page only makes it findable.
 */
export function SubagentRunSettings({ allowed, wallSeconds, steps, disabled = false, onAllowedChange, onWallSecondsChange, onStepsChange }: {
  allowed: boolean;
  wallSeconds: unknown;
  steps: unknown;
  disabled?: boolean;
  onAllowedChange(allowed: boolean): void;
  onWallSecondsChange(seconds: number): void;
  onStepsChange(steps: number): void;
}): React.JSX.Element {
  const choice = subagentWallChoice(wallSeconds);
  const stepChoice = subagentStepChoice(steps);
  return <div className="xn-subagent-run-settings" data-testid="subagent-run-settings">
    <div className="xn-subagent-settings__experiment">
      <div>
        <strong>{tr("允许模型启动子代理")}</strong>
        <p>{allowed ? tr("模型可以把独立的只读调研交给子代理并行处理。")
          : tr("当前关闭：模型看不到子代理工具，下面配置的子智能体不会被使用。")}</p>
      </div>
      <input type="checkbox" role="switch" className="xn-settings-switch" aria-label={tr("允许模型启动子代理")}
        data-testid="subagent-allow-switch" checked={allowed} disabled={disabled}
        onChange={event => onAllowedChange(event.currentTarget.checked)} />
    </div>
    <div className="xn-subagent-settings__experiment">
      <div>
        <strong>{tr("单个子代理最长运行时间")}</strong>
        <p>{tr("到时子代理会停下并交回已有进展，可以继续。慢模型（每次调用 30 秒以上）建议 10 分钟或更长。")}</p>
      </div>
      <Select aria-label={tr("单个子代理最长运行时间")} data-testid="subagent-wall-select" value={String(choice)} disabled={disabled}
        onChange={event => onWallSecondsChange(Number(event.target.value))}>
        {SUBAGENT_WALL_CHOICES.map(seconds => <option key={seconds} value={String(seconds)}>
          {seconds < 3600 ? tf("{0} 分钟", [seconds / 60]) : tr("1 小时")}</option>)}
      </Select>
    </div>
    <div className="xn-subagent-settings__experiment">
      <div>
        <strong>{tr("单个子代理最多模型步数")}</strong>
        <p>{tr("每一步是一次模型调用（可以包含多个工具调用）。到达上限同样会停下并交回进展。")}</p>
      </div>
      <Select aria-label={tr("单个子代理最多模型步数")} data-testid="subagent-steps-select" value={String(stepChoice)} disabled={disabled}
        onChange={event => onStepsChange(Number(event.target.value))}>
        {SUBAGENT_STEP_CHOICES.map(count => <option key={count} value={String(count)}>{tf("{0} 步", [count])}</option>)}
      </Select>
    </div>
  </div>;
}
