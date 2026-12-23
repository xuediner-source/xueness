/** Settings → 蜂群: who runs on which model, and how large and how long a new swarm may be. Saved as it is changed. */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Minus, Plus, X } from "lucide-react";
import { t as tr, tf, useLocale } from "../../i18n";
import { NumberInput } from "../../ui/NumberInput";
import { ModelField, useModelOptions } from "../providers/ModelField";
import { modelChoiceLabel, type ModelOption } from "../providers/modelOptions";
import { SwarmPlanFigure } from "./SwarmPlanFigure";
import { readSwarmSettings, saveSwarmSettings, type SwarmLimits, type SwarmModelChoice, type SwarmSettingsValue } from "./swarmApi";
import "./swarm.css";

type LimitKey = Exclude<keyof SwarmLimits, "maxActive">;
const LIMITS: { key: LimitKey; label: string; hint: string; min: number; max: number; step: number }[] = [
  { key: "maxMembers", label: "每个蜂群最多成员数", hint: "包含一名协调者。成员越多，同时占用的模型额度或显存越多。", min: 2, max: 6, step: 1 },
  { key: "memberMaxTurns", label: "每个成员最多轮次", hint: "被叫醒一次算一轮，用完就停。", min: 1, max: 40, step: 1 },
  { key: "memberMaxSteps", label: "成员每轮最多步数", hint: "一步是一次模型调用。", min: 5, max: 64, step: 1 },
  { key: "nudgeLimit", label: "全员停下时提醒协调者的次数", hint: "提醒用完还没动静，蜂群会标为停滞，等你处理。", min: 0, max: 10, step: 1 },
  { key: "wallMinutes", label: "总时长上限（分钟）", hint: "到时会停下，已有的改动保留。", min: 5, max: 480, step: 5 },
];
const MAX_WORKER_MODELS = 6;
const SAVE_AFTER_MS = 450;
const choiceOf = (option: ModelOption | null): SwarmModelChoice | null => option ? { providerId: option.providerId, model: option.model } : null;

function Row({ title, hint, children, wide = false }: { title: string; hint: string; children: React.ReactNode; wide?: boolean }): React.JSX.Element {
  return <div className="xn-setting-row xn-swarm-settings__row" data-wide={wide || undefined}><div className="xn-setting-copy"><h3>{title}</h3><p>{hint}</p></div><div className="xn-setting-control">{children}</div></div>;
}

export function SwarmSettings({ enabled, disabled = false }: { enabled: boolean; disabled?: boolean }): React.JSX.Element {
  useLocale();
  const { options, setOptions, error: optionsError } = useModelOptions(enabled);
  const [settings, setSettings] = useState<SwarmSettingsValue | null>(null);
  const [error, setError] = useState("");
  const [state, setState] = useState<"" | "saving" | "saved">("");
  const pending = useRef<Partial<SwarmSettingsValue>>({}), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), live = useRef(true);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const patch = pending.current;
    pending.current = {};
    if (!Object.keys(patch).length) return;
    try {
      const saved = await saveSwarmSettings(patch);
      // Newer edits stay on screen; they are saved next.
      if (live.current) { setSettings({ ...saved, ...pending.current }); setState(Object.keys(pending.current).length ? "saving" : "saved"); }
    } catch (cause) { if (live.current) { setError(cause instanceof Error ? cause.message : String(cause)); setState(""); } }
  }, []);
  useEffect(() => {
    live.current = true;
    if (!enabled) { setSettings(null); return undefined; }
    void readSwarmSettings().then(value => { if (live.current) { setSettings(value); setError(""); } }, cause => { if (live.current) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { live.current = false; void flush(); };
  }, [enabled, flush]);

  const change = (patch: Partial<SwarmSettingsValue>) => {
    setSettings(current => current && { ...current, ...patch });
    pending.current = { ...pending.current, ...patch };
    setError(""); setState("saving");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), SAVE_AFTER_MS);
  };
  if (!enabled) return <p>{tr("蜂群插件已关闭。")}</p>;
  if (!settings) return <section className="xn-swarm-settings" data-testid="swarm-settings">{error ? <p className="xn-swarm-error" role="alert">{error}</p> : <p role="status">{tr("正在读取蜂群设置…")}</p>}</section>;

  const same = tr("与对话相同");
  const nameOf = (choice: SwarmModelChoice | null | undefined): string => choice ? modelChoiceLabel(options, choice.providerId, choice.model) : same;
  const field = (label: string, value: SwarmModelChoice | null, pick: (choice: SwarmModelChoice | null) => void) =>
    <ModelField aria-label={label} value={value?.providerId ?? ""} model={value?.model} options={options} loadError={optionsError} onOptions={setOptions} disabled={disabled} inheritLabel={same} onChange={option => pick(choiceOf(option))} />;
  const workers: (SwarmModelChoice | null)[] = settings.workerModels.length ? settings.workerModels : [null];
  const setWorker = (index: number, choice: SwarmModelChoice | null) => change({ workerModels: workers.map((item, at) => at === index ? choice : item).filter((item): item is SwarmModelChoice => item !== null) });
  const spare = options.find(option => !settings.workerModels.some(item => item.providerId === option.providerId && item.model === option.model)) ?? options[0];
  const chosen = settings.coordinatorModel || settings.workerModels.length || settings.verifierModel;

  return <section className="xn-swarm-settings" data-testid="swarm-settings">
    <p>{tr("模型提出蜂群计划，你批准一次；之后每个成员只能写自己的路径、只能运行列出的命令。这里的设置对之后新启动的蜂群生效。")}</p>
    <SwarmPlanFigure settings={settings} nameOf={nameOf} />
    {error && <p className="xn-swarm-error" role="alert">{error}</p>}

    <h2>{tr("成员用什么模型")}</h2>
    <div className="xn-settings-group">
      <Row wide title={tr("协调者")} hint={tr("拆任务、分派、收尾。选你最信得过的模型。")}>{field(tr("协调者的模型"), settings.coordinatorModel, coordinatorModel => change({ coordinatorModel }))}</Row>
      <Row wide title={tr("工作者")} hint={workers.length > 1 ? tr("按顺序分给每个工作者，用完一圈从头再来。") : tr("真正写代码的成员。可以加几个模型，轮流分给不同的工作者。")}>
        <div className="xn-swarm-settings__pool">
          {workers.map((choice, index) => <div key={index}>
            {field(workers.length > 1 ? tf("第 {0} 个工作者的模型", [index + 1]) : tr("工作者的模型"), choice, next => setWorker(index, next))}
            {workers.length > 1 && <button type="button" className="xn-swarm-settings__icon" disabled={disabled} aria-label={tf("去掉第 {0} 个模型", [index + 1])} title={tr("去掉")}
              onClick={() => change({ workerModels: settings.workerModels.filter((_, at) => at !== index) })}><X size={14} aria-hidden="true" /></button>}
          </div>)}
          {settings.workerModels.length > 0 && settings.workerModels.length < MAX_WORKER_MODELS && spare && <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" disabled={disabled}
            onClick={() => change({ workerModels: [...settings.workerModels, choiceOf(spare)!] })}><Plus size={13} aria-hidden="true" />{tr("再加一个模型")}</button>}
        </div>
      </Row>
      <Row wide title={tr("验证者")} hint={tr("检查结果。用和工作者不同的模型，更容易看出问题。")}>{field(tr("验证者的模型"), settings.verifierModel, verifierModel => change({ verifierModel }))}</Row>
      <Row title={tr("允许计划另选模型")} hint={chosen ? tr("关闭时一律用你上面选的；打开后，计划可以为个别成员换模型，批准时你会看到。") : tr("上面还没指定模型，计划本来就可以自己选。")}>
        <input type="checkbox" role="switch" className="xn-settings-switch" aria-label={tr("允许计划另选模型")} checked={settings.planMayChooseModels} disabled={disabled || !chosen}
          onChange={event => change({ planMayChooseModels: event.currentTarget.checked })} />
      </Row>
    </div>

    <h2>{tr("规模与时长")}</h2>
    <div className="xn-settings-group">
      <Row title={tr("同时运行的成员数")} hint={tr("自动时，本机模型一次跑 1 个，接口一次跑 2 个。")}>
        <div className="xn-swarm-settings__segments" role="group" aria-label={tr("同时运行的成员数")}>{[null, 1, 2, 3, 4].map(count =>
          <button key={count ?? "auto"} type="button" aria-pressed={settings.maxActive === count} disabled={disabled} onClick={() => change({ maxActive: count })}>{count ?? tr("自动")}</button>)}</div>
      </Row>
      {LIMITS.map(limit => { const value = settings[limit.key], set = (next: number) => change({ [limit.key]: Math.max(limit.min, Math.min(limit.max, next)) }); return <Row key={limit.key} title={tr(limit.label)} hint={tr(limit.hint)}>
        <div className="xn-swarm-settings__stepper">
          <button type="button" className="xn-swarm-settings__icon" disabled={disabled || value <= limit.min} aria-label={tf("减少{0}", [tr(limit.label)])} onClick={() => set(value - limit.step)}><Minus size={14} aria-hidden="true" /></button>
          <NumberInput label={tr(limit.label)} min={limit.min} max={limit.max} value={value} disabled={disabled} onChange={set} />
          <button type="button" className="xn-swarm-settings__icon" disabled={disabled || value >= limit.max} aria-label={tf("增加{0}", [tr(limit.label)])} onClick={() => set(value + limit.step)}><Plus size={14} aria-hidden="true" /></button>
        </div>
      </Row>; })}
    </div>
    <p className="xn-swarm-settings__state" role="status">{state === "saving" ? tr("正在保存…") : state === "saved" ? tr("已保存，新启动的蜂群会使用它们。") : ""}</p>
  </section>;
}

export default SwarmSettings;
