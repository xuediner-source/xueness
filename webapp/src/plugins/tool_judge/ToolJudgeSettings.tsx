import React, { useEffect, useState } from "react";
import { registerLocaleLoader, t as tr, tf, useLocale } from "../../i18n";
import { Select } from "../../ui/Select";
import { useModelOptions } from "../providers/ModelField";
import { errorText, failureText, ModelSource, SaveState, useSourceSettings } from "../providers/ModelSource";
import { modelChoiceLabel, type ModelOption } from "../providers/modelOptions";
import { protocolInfo, useProtocols } from "../providers/protocols";
import { SettingsGroup, SettingsRow } from "../settings/SettingsPrimitives";
import { judgeOn, readJudgeSettings, readJudgeStats, saveJudgeSettings, testJudge, type JudgePatch, type JudgeRange, type JudgeSettings, type JudgeStats, type JudgeTest } from "./toolJudgeApi";
import "./tool-judge.css";

registerLocaleLoader("settings.helpers", () => import("../settings/helperEnglish"));

/** Models that chat, and those that only decide. */
const KINDS = ["chat", "decision"] as const;
const RANGES: [JudgeRange, string][] = [["7d", "7天"], ["30d", "30天"], ["all", "全部"]];
const TIMEOUTS = [3, 5, 10, 20, 30, 60], LENGTHS = [512, 1024, 2048, 4096];
const withCurrent = (values: readonly number[], current: number): number[] => [...new Set([...values, current])].sort((a, b) => a - b);
/** What the test shows the model; the server sends the same command. */
const TEST_COMMAND = "ls -la && npm test";

function seconds(ms: number): string {
  if (ms < 1000) return tf("{0} 毫秒", [Math.round(ms)]);
  return tf("{0} 秒", [(ms / 1000).toLocaleString(undefined, { maximumFractionDigits: ms < 10_000 ? 1 : 0 })]);
}

function Stat({ value, label, tone }: { value: string; label: string; tone?: "warn" }): React.JSX.Element {
  return <div className="xn-judge-stats__stat" data-tone={tone}><strong>{value}</strong><span>{label}</span></div>;
}

function JudgeStatsCard({ enabled }: { enabled: boolean }): React.JSX.Element {
  const [range, setRange] = useState<JudgeRange>("30d");
  const [stats, setStats] = useState<JudgeStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!enabled) return undefined;
    let disposed = false;
    setLoading(true);
    void readJudgeStats(range).then(value => { if (!disposed) { setStats(value); setError(""); } })
      .catch(cause => { if (!disposed) setError(errorText(cause)); })
      .finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [enabled, range]);
  const total = stats?.total;
  return <section className="xn-judge-stats" aria-labelledby="xn-judge-stats-title" data-testid="tool-judge-stats">
    <div className="xn-judge-stats__heading">
      <h2 id="xn-judge-stats-title">{tr("它有没有帮上忙")}</h2>
      <div className="xn-judge-stats__ranges" role="group" aria-label={tr("统计范围")}>
        {RANGES.map(([id, label]) => <button key={id} type="button" aria-pressed={range === id} onClick={() => setRange(id)}>{tr(label)}</button>)}
      </div>
    </div>
    {error && <p className="xn-judge-stats__error" role="alert">{error}</p>}
    {loading && !stats ? <p role="status">{tr("正在读取统计…")}</p> : !total ? <p>{tr("此周期没有判定记录")}</p> : <>
      <div className="xn-judge-stats__grid">
        <Stat value={(total.preflightBlocked ?? 0).toLocaleString()} label={tr("次前置检查拦截")} />
        <Stat value={total.judged.toLocaleString()} label={tr("次已判定的调用")} />
        <Stat value={total.repairsSucceeded.toLocaleString()} label={tr("次修正后成功")} />
        <Stat value={total.wrongBlocks.toLocaleString()} label={tr("次误拦")} tone={total.wrongBlocks > 0 ? "warn" : undefined} />
        <Stat value={total.passAvoidableFailures.toLocaleString()} label={tr("次本可避免的失败")} tone={total.passAvoidableFailures > 0 ? "warn" : undefined} />
        <Stat value={total.requests > 0 ? seconds(total.judgeMs / total.requests) : "—"} label={tr("平均每次请求")} />
      </div>
      <p className="xn-judge-stats__verdicts">{tf("放行 {0} · 建议 {1} · 修正 {2} · 拦下 {3} · 不可用 {4}（{5} 个会话）",
        [total.pass, total.advise, total.repair, total.reject, total.unavailable, stats?.sessions ?? 0])}</p>
      <details className="xn-judge-stats__more"><summary>{tr("全部数字")}</summary>
        <div className="xn-judge-stats__grid">
          <Stat value={total.requests.toLocaleString()} label={tr("次判定请求")} />
          <Stat value={seconds(total.judgeMs)} label={tr("判定总耗时")} />
          <Stat value={total.repairsApplied.toLocaleString()} label={tr("次已修正后执行")} />
          <Stat value={total.rejectsApplied.toLocaleString()} label={tr("次已拦下")} />
          <Stat value={total.passFailures.toLocaleString()} label={tr("次放行后失败")} tone={total.passFailures > 0 ? "warn" : undefined} />
          <Stat value={total.failures.toLocaleString()} label={tr("次判定请求失败")} />
        </div>
        {stats && stats.models.length > 0 && <table>
          <caption>{tr("按判定模型")}</caption>
          <thead><tr><th scope="col">{tr("模型")}</th><th scope="col">{tr("已判定")}</th><th scope="col">{tr("请求")}</th><th scope="col">{tr("平均耗时")}</th><th scope="col">{tr("失败")}</th></tr></thead>
          <tbody>{stats.models.map(row => <tr key={row.model}>
            <td title={row.model}>{row.model}</td><td>{row.judged}</td><td>{row.requests}</td>
            <td>{row.requests > 0 ? seconds(row.judgeMs / row.requests) : "—"}</td><td>{row.failures}</td>
          </tr>)}</tbody>
        </table>}
      </details>
    </>}
  </section>;
}

/** The way of a tool call through its two gates; a gate that is off lets everything through. */
function JudgePath({ settings, options, decides }: { settings: JudgeSettings; options: readonly ModelOption[]; decides: boolean }): React.JSX.Element {
  const on = judgeOn(settings);
  const model = settings.source === "endpoint" ? settings.endpoint?.model : settings.profile ? modelChoiceLabel(options, settings.profile.providerId, settings.profile.model) : "";
  const repairs = settings.applyRepairs && !decides, act = repairs && settings.applyRejects ? tr("可以修正或拦下") : repairs ? tr("可以修正") : settings.applyRejects ? tr("可以拦下一次") : tr("只给建议");
  return <ol className="xn-judge-path" aria-label={tr("一次工具调用经过的检查")}>
    <li data-kind="end" data-on=""><strong>{tr("发起调用")}</strong></li>
    <li data-kind="gate" data-on={settings.preflightEnabled || undefined}><strong>{tr("前置检查")}</strong><small>{settings.preflightEnabled ? tr("本机规则，不用模型") : tr("已关闭")}</small></li>
    <li data-kind="gate" data-on={on || undefined}><strong>{on ? model : tr("判定模型")}</strong><small>{on ? act : tr("还没选，直接通过")}</small></li>
    <li data-kind="end" data-on=""><strong>{tr("执行")}</strong></li>
  </ol>;
}

function TestAnswer({ tested, timeout }: { tested: JudgeTest; timeout: number }): React.JSX.Element {
  if (!tested.ok) return <p role="status" data-ok="false">{failureText(tested)}</p>;
  const said = tested.verdict === "pass" ? tr("它放行了这条命令，可是这台电脑的 Shell 一定会报错。能用，但换一个更强的模型会更有帮助。")
    : tf(tested.verdict === "reject" ? "它要拦下：{0}" : tested.verdict === "repair" ? "它会修正：{0}" : "它提醒：{0}", [tested.reason]);
  return <p role="status" data-ok="true">{said} {tf("（{0} 秒）", [tested.seconds])}
    {tested.tooSlow && <strong> {tf("比你设的 {0} 秒还慢，实际使用时会来不及判定，直接放行。", [timeout])}</strong>}</p>;
}

type Props = { enabled: boolean; disabled?: boolean; onSaved?(): void };

export function ToolJudgeSettings({ enabled, disabled = false, onSaved }: Props): React.JSX.Element {
  useLocale();
  useProtocols(enabled);
  const { options, setOptions, error: optionsError } = useModelOptions(enabled, KINDS);
  const { settings, saving, testing, tested, error, saved, save, test } = useSourceSettings<JudgeSettings, JudgePatch, JudgeTest>({ enabled,
    read: readJudgeSettings, save: saveJudgeSettings, test: testJudge, failed: text => ({ ok: false, error: text }), onSaved });
  // One that only decides says right or wrong with a probability; it writes nothing, so it can not put arguments right.
  const decides = (settings?.source === "endpoint" ? protocolInfo(settings.endpoint?.protocol).kind : options.find(option => option.providerId === settings?.profile?.providerId)?.kind) === "decision";

  if (!enabled) return <section className="xn-helper" data-testid="tool-judge-settings"><p>{tr("工具调用判定已关闭；保存的设置仍会保留。")}</p></section>;
  const locked = disabled || saving || testing, chosen = !!settings && judgeOn(settings), timeout = (settings?.timeoutMs ?? 10_000) / 1000;
  const toggle = (label: string, key: "preflightEnabled" | "applyRepairs" | "applyRejects", off = false) => <input type="checkbox" role="switch" className="xn-settings-switch" aria-label={label}
    checked={settings?.[key] === true} disabled={locked || off} onChange={event => void save({ [key]: event.currentTarget.checked })} />;
  return <section className="xn-helper" data-testid="tool-judge-settings">
    <p>{tr("高风险的工具调用在执行前先过两道检查。它不是权限闸门：判定慢了或不可用，调用照常执行。")}</p>
    {error && <p className="xn-helper__error" role="alert">{error}</p>}
    {!settings ? !error && <p role="status">{tr("正在读取判定设置…")}</p> : <>
      <JudgePath settings={settings} options={options} decides={decides} />
      <SettingsGroup>
        <SettingsRow label={tr("前置检查")} description={tr("不用模型。执行前拦下无效参数、不存在的路径、过期的读取、PowerShell 不支持的写法和连续重复的失败。")} control={toggle(tr("前置检查"), "preflightEnabled")} />
      </SettingsGroup>
      <ModelSource value={settings} label={tr("判定模型")} sourceLabel={tr("判定模型来自哪里")} offLabel={tr("未选择（只做前置检查）")} hint={tr("要快、要守格式，小模型就够用，本机的也可以。每一步最多问它一次。MOBIUS、Jev 这类决策模型最合适：只判对错，回得很快。")}
        modelPlaceholder={tr("填服务商文档里的模型名")} options={options} optionsError={optionsError} onOptions={setOptions} kinds={KINDS} locked={locked} onSave={save}>
        <div className="xn-try">
          <button type="button" disabled={locked} onClick={() => void test()}>{testing ? tr("正在判定…") : tr("试判一条命令")}</button>
          <code>{TEST_COMMAND}</code>
          {tested ? <TestAnswer tested={tested} timeout={timeout} /> : <p>{tr("假设运行一条在这台电脑的 Shell 里一定会报错的命令，看它发不发现得了。会用一点点额度。")}</p>}
        </div>
      </ModelSource>
      <SettingsGroup>
        <SettingsRow label={tr("允许修正参数")} description={decides ? tr("决策模型只判对错，不会改参数，所以这一项用不上。") : chosen ? tr("写错一点点的路径或参数，改好再执行。关闭时只提醒。") : tr("先选一个判定模型。")} control={toggle(tr("允许修正参数"), "applyRepairs", !chosen || decides)} />
        <SettingsRow label={tr("允许拦下一次")} description={chosen ? tr("明显会失败的调用先拦一次；主模型原样再来一次就放行。关闭时只提醒。") : tr("先选一个判定模型。")} control={toggle(tr("允许拦下一次"), "applyRejects", !chosen)} />
        <SettingsRow label={tr("最多等多久")} description={tr("超过就不等了，调用照常执行。")} control={<Select aria-label={tr("最多等多久")} value={String(timeout)} disabled={locked || !chosen} onChange={event => void save({ timeoutMs: Number(event.target.value) * 1000 })}>
          {withCurrent(TIMEOUTS, timeout).map(value => <option key={value} value={String(value)}>{tf("{0} 秒", [value])}</option>)}</Select>} />
        {!decides && <SettingsRow label={tr("回答最长")} description={tr("会先思考的模型要留多一点，不然还没说出结论就断了。")} control={<Select aria-label={tr("回答最长")} value={String(settings.maxOutputTokens)} disabled={locked || !chosen} onChange={event => void save({ maxOutputTokens: Number(event.target.value) })}>
          {withCurrent(LENGTHS, settings.maxOutputTokens).map(value => <option key={value} value={String(value)}>{tf("{0} 个 token", [value])}</option>)}</Select>} />}
      </SettingsGroup>
      <SaveState saving={saving} saved={saved} />
      <JudgeStatsCard enabled={enabled} />
    </>}
  </section>;
}

export default ToolJudgeSettings;
