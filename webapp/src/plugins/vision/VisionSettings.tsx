import React, { useEffect, useState } from "react";
import { t as tr, tf, useLocale } from "../../i18n";
import { SettingsGroup, SettingsRow } from "../settings/SettingsPrimitives";
import { Select } from "../../ui/Select";
import { ModelField, useModelOptions } from "../providers/ModelField";
import { readVisionSettings, saveVisionSettings, testVision, type VisionEndpoint, type VisionPatch, type VisionSettings as Settings, type VisionTest } from "./visionApi";
import "./vision.css";

const message = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);
/** Base addresses of services that speak the OpenAI protocol; the model name still comes from the service's own list. */
export const VISION_ADDRESSES = [
  { label: "阿里百炼", url: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
  { label: "智谱", url: "https://open.bigmodel.cn/api/paas/v4" },
  { label: "硅基流动", url: "https://api.siliconflow.cn/v1" },
  { label: "OpenAI", url: "https://api.openai.com/v1" },
  { label: "Ollama", url: "http://127.0.0.1:11434/v1" },
  { label: "LM Studio", url: "http://127.0.0.1:1234/v1" },
] as const;
const EMPTY: VisionEndpoint = { protocol: "openai", baseUrl: "", model: "" };

/** The user's own endpoint: saved together, because a half-filled one cannot answer. */
function EndpointForm({ stored, locked, onSave }: { stored: Settings["endpoint"]; locked: boolean; onSave(patch: VisionPatch): Promise<boolean> }): React.JSX.Element {
  const [draft, setDraft] = useState<VisionEndpoint>(stored ? { protocol: stored.protocol, baseUrl: stored.baseUrl, model: stored.model } : EMPTY);
  const [key, setKey] = useState("");
  const set = (patch: Partial<VisionEndpoint>) => setDraft(current => ({ ...current, ...patch }));
  const unchanged = !!stored && stored.protocol === draft.protocol && stored.baseUrl === draft.baseUrl.trim() && stored.model === draft.model.trim() && !key;
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (await onSave({ source: "endpoint", endpoint: draft, ...(key.trim() ? { apiKey: key.trim() } : {}) })) setKey("");
  };
  return <form className="xn-vision-settings__endpoint" onSubmit={event => void submit(event)}>
    <label><span>{tr("接口地址")}</span><input type="text" inputMode="url" value={draft.baseUrl} disabled={locked} required autoComplete="off" spellCheck={false} placeholder="https://example.com/v1"
      onChange={event => set({ baseUrl: event.currentTarget.value })} /></label>
    {draft.protocol === "openai" && <div className="xn-vision-settings__chips" role="group" aria-label={tr("常用地址")}>{VISION_ADDRESSES.map(item => <button key={item.url} type="button" aria-pressed={draft.baseUrl === item.url} disabled={locked} onClick={() => set({ baseUrl: item.url })}>{tr(item.label)}</button>)}</div>}
    <label><span>{tr("模型名")}</span><input type="text" value={draft.model} disabled={locked} required autoComplete="off" spellCheck={false} placeholder={tr("填服务商文档里支持图片的模型名")} onChange={event => set({ model: event.currentTarget.value })} /></label>
    <label><span>{tr("密钥")}</span><input type="password" value={key} disabled={locked} autoComplete="new-password" placeholder={stored?.hasKey ? tr("已保存，留空就不改") : tr("本机模型一般不用填")} onChange={event => setKey(event.currentTarget.value)} />
      <small>{tr("只存在这台电脑上，只发给上面这个地址，不会再显示出来。换了地址要重新填。")}</small></label>
    <label><span>{tr("协议")}</span><Select aria-label={tr("协议")} value={draft.protocol} disabled={locked} onChange={event => set({ protocol: event.target.value as VisionEndpoint["protocol"] })}>
      <option value="openai">{tr("OpenAI 兼容（多数服务和本机模型）")}</option><option value="anthropic">Anthropic</option></Select></label>
    <div className="xn-vision-settings__actions"><button type="submit" disabled={locked || unchanged}>{tr("保存接口")}</button>
      {stored?.hasKey && <button type="button" data-quiet="" disabled={locked} onClick={() => void onSave({ apiKey: null })}>{tr("删除密钥")}</button>}</div>
  </form>;
}

/** Choosing a model is what turns the feature on. */
export function VisionSettings({ enabled, disabled = false }: { enabled: boolean; disabled?: boolean }): React.JSX.Element {
  useLocale();
  const { options, setOptions, error: optionsError } = useModelOptions(enabled);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [source, setSource] = useState<Settings["source"]>("profile");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState<VisionTest | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!enabled) { setSettings(null); return undefined; }
    let live = true;
    readVisionSettings().then(next => { if (live) { setSettings(next); setSource(next.source); setError(""); } }, cause => { if (live) setError(message(cause)); });
    return () => { live = false; };
  }, [enabled]);

  const save = async (patch: VisionPatch): Promise<boolean> => {
    if (saving) return false;
    setSaving(true); setError(""); setSaved(false); setTested(null);
    try { setSettings(await saveVisionSettings(patch)); setSaved(true); return true; }
    catch (cause) { setError(message(cause)); return false; }
    finally { setSaving(false); }
  };
  const test = async () => {
    setTesting(true); setTested(null); setSaved(false);
    try { setTested(await testVision()); } catch (cause) { setTested({ ok: false, error: message(cause) }); }
    finally { setTesting(false); }
  };
  const choose = (next: Settings["source"]) => {
    setSource(next); setTested(null); setSaved(false);
    // Only a side that is ready takes over; an empty form changes nothing until it is saved.
    if (next !== settings?.source && (next === "profile" || settings?.endpoint)) void save({ source: next });
  };

  if (!enabled) return <section className="xn-vision-settings" data-testid="vision-settings"><p>{tr("图片识别已关闭；保存的设置仍会保留。")}</p></section>;
  const locked = disabled || saving || testing;
  const ready = !!settings && settings.source === source && !!(source === "endpoint" ? settings.endpoint : settings.profile);
  return <section className="xn-vision-settings" data-testid="vision-settings">
    <p>{tr("截图、附件和工作区里的图片都能带着问题发过去，答案以文字交回主模型。")}</p>
    {error && <p className="xn-vision-settings__feedback is-error" role="alert">{error}</p>}
    {!settings ? !error && <p role="status">{tr("正在读取图片识别设置…")}</p> : <>
      <div className="xn-vision-settings__form">
        <div className="xn-vision-settings__source" role="radiogroup" aria-label={tr("识图模型来自哪里")}>
          {([["profile", "已有的模型", "从「模型设置」和模型插件里选"], ["endpoint", "自己的接口", "填地址、密钥和模型名"]] as const).map(([id, label, hint]) =>
            <button key={id} type="button" role="radio" aria-checked={source === id} disabled={locked} onClick={() => choose(id)}><strong>{tr(label)}</strong><small>{tr(hint)}</small></button>)}
        </div>
        {source === "profile" ? <div className="xn-vision-settings__model">
          <ModelField aria-label={tr("识图模型")} value={settings.profile?.providerId ?? ""} model={settings.profile?.model} options={options} loadError={optionsError} onOptions={setOptions}
            disabled={locked} inheritLabel={tr("未选择（功能关闭）")}
            onChange={option => void save({ source: "profile", profile: option ? { providerId: option.providerId, model: option.model } : null })} />
          <small>{tr("要选支持图片的模型，本机的也可以。")}</small>
        </div> : <EndpointForm key={settings.endpoint ? `${settings.endpoint.protocol} ${settings.endpoint.baseUrl} ${settings.endpoint.model}` : "new"} stored={settings.endpoint} locked={locked} onSave={save} />}
        {ready && <div className="xn-vision-settings__test">
          <button type="button" disabled={locked} onClick={() => void test()}>{testing ? tr("正在看图…") : tr("试看一张图")}</button>
          <span className="xn-vision-settings__swatch" role="img" aria-label={tr("左红右蓝的小图")} />
          {tested ? <p role="status" data-ok={tested.ok}>{tested.ok ? tf("它说：{0}（{1} 秒）", [tested.answer, tested.seconds]) : tested.error}</p> : <p>{tr("把这张左红右蓝的小图发给它，看答得对不对。会用一点点额度。")}</p>}
        </div>}
      </div>
      <SettingsGroup>
        <SettingsRow label={tr("每次发送图片前先问我")} description={tr("图片会离开 Xueness，交给所选模型的服务。完全访问模式不询问。")} control={<input type="checkbox" role="switch" className="xn-settings-switch" aria-label={tr("每次发送图片前先问我")}
          checked={settings.confirmBeforeSending} disabled={locked} onChange={event => void save({ confirmBeforeSending: event.currentTarget.checked })} />} />
        <SettingsRow label={tr("大图再分块放大")} description={tr("问文字、报错或界面时，长截图除了整张还会多发几块放大的局部，小字更准，用量也更多。")} control={<input type="checkbox" role="switch" className="xn-settings-switch" aria-label={tr("大图再分块放大")}
          checked={settings.splitLarge} disabled={locked} onChange={event => void save({ splitLarge: event.currentTarget.checked })} />} />
      </SettingsGroup>
      <p className="xn-vision-settings__state" role="status">{saving ? tr("正在保存…") : saved ? tr("已保存，下一次运行生效。") : ""}</p>
    </>}
  </section>;
}

export default VisionSettings;
