/** The service that turns speech into text, its language, and a try with a short tone. */
import React, { useState } from "react";
import { t as tr, tf, useLocale } from "../../i18n";
import { Select } from "../../ui/Select";
import { failureText, SaveState, useSourceSettings, type SourceValue } from "../providers/ModelSource";
import { SettingsGroup, SettingsRow } from "../settings/SettingsPrimitives";
import { readVoiceSettings, saveVoiceSettings, testVoice, type VoiceLanguage, type VoicePatch, type VoiceSettings as Settings, type VoiceTest } from "./voiceApi";

/** Services known to speak this interface, with a model of theirs that writes Chinese and English. */
const SERVICES = [
  { label: "硅基流动", baseUrl: "https://api.siliconflow.cn/v1", model: "FunAudioLLM/SenseVoiceSmall" },
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe" },
  { label: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo" },
  { label: "本机 Whisper", baseUrl: "http://127.0.0.1:8178/v1", model: "whisper-1" },
] as const;
const LANGUAGES: readonly [VoiceLanguage, string][] = [["auto", "自动判断"], ["zh", "中文"], ["yue", "粤语"], ["en", "英语"], ["ms", "马来语"], ["ta", "淡米尔语"], ["ja", "日语"], ["ko", "韩语"], ["id", "印尼语"], ["th", "泰语"], ["vi", "越南语"], ["fr", "法语"], ["de", "德语"], ["es", "西班牙语"], ["pt", "葡萄牙语"], ["ru", "俄语"]];

function ServiceForm({ stored, locked, onSave }: { stored: Settings["endpoint"]; locked: boolean; onSave(patch: VoicePatch): Promise<boolean> }): React.JSX.Element {
  const [baseUrl, setBaseUrl] = useState(stored?.baseUrl ?? ""), [model, setModel] = useState(stored?.model ?? ""), [key, setKey] = useState("");
  const unchanged = !!stored && stored.baseUrl === baseUrl.trim() && stored.model === model.trim() && !key;
  const submit = async (event: React.FormEvent) => { event.preventDefault(); if (await onSave({ endpoint: { baseUrl, model }, ...(key.trim() ? { apiKey: key.trim() } : {}) })) setKey(""); };
  return <form className="xn-fields" onSubmit={event => void submit(event)}>
    <div className="xn-fields__chips" role="group" aria-label={tr("常用服务")}>{SERVICES.map(item => <button key={item.baseUrl} type="button" aria-pressed={baseUrl === item.baseUrl} disabled={locked} onClick={() => { setBaseUrl(item.baseUrl); setModel(item.model); }}>{tr(item.label)}</button>)}</div>
    <label><span>{tr("接口地址")}</span><input type="text" inputMode="url" value={baseUrl} disabled={locked} required autoComplete="off" spellCheck={false} placeholder="https://example.com/v1" onChange={event => setBaseUrl(event.currentTarget.value)} />
      <small>{tr("要支持 OpenAI 的语音转文字接口（/audio/transcriptions）。")}</small></label>
    <label><span>{tr("模型名")}</span><input type="text" value={model} disabled={locked} required autoComplete="off" spellCheck={false} placeholder={tr("填服务商文档里转写用的模型名")} onChange={event => setModel(event.currentTarget.value)} /></label>
    <label><span>{tr("密钥")}</span><input type="password" value={key} disabled={locked} autoComplete="new-password" placeholder={stored?.hasKey ? tr("已保存，留空就不改") : tr("本机模型一般不用填")} onChange={event => setKey(event.currentTarget.value)} />
      <small>{tr("只存在这台电脑上，只发给上面这个地址，不会再显示出来。换了地址要重新填。")}</small></label>
    <div className="xn-fields__actions"><button type="submit" disabled={locked || unchanged}>{tr("保存接口")}</button>
      {stored?.hasKey && <button type="button" data-quiet="" disabled={locked} onClick={() => void onSave({ apiKey: null })}>{tr("删除密钥")}</button>}
      {stored && <button type="button" data-quiet="" disabled={locked} onClick={() => void onSave({ endpoint: null })}>{tr("不再使用")}</button>}</div>
  </form>;
}

export function VoiceSettings({ enabled, disabled = false, onSaved }: { enabled: boolean; disabled?: boolean; onSaved?(): void }): React.JSX.Element {
  useLocale();
  // The shared hook wants a source; voice has only one.
  const { settings, saving, testing, tested, error, saved, save, test } = useSourceSettings<Settings & Pick<SourceValue, "source" | "profile">, VoicePatch, VoiceTest>({ enabled,
    read: async () => ({ ...await readVoiceSettings(), source: "endpoint", profile: null }), save: async patch => ({ ...await saveVoiceSettings(patch), source: "endpoint", profile: null }), test: testVoice, failed: text => ({ ok: false, error: text }), onSaved });
  if (!enabled) return <section className="xn-helper" data-testid="voice-settings"><p>{tr("实时语音已关闭；保存的设置仍会保留。")}</p></section>;
  const locked = disabled || saving || testing;
  return <section className="xn-helper" data-testid="voice-settings">
    <p>{tr("说话直接当成吩咐：测地线和系综的机器人都用这一条。打开麦克风以后一直听着，说完停一下就发出去；它正在做事时你一开口，它就停手听你说。")}</p>
    <p>{tr("录音只在你打开麦克风以后，一句一句发给下面这个服务，Xueness 不保存。")}</p>
    {error && <p className="xn-helper__error" role="alert">{error}</p>}
    {!settings ? !error && <p role="status">{tr("正在读取实时语音的设置…")}</p> : <>
      <ServiceForm key={settings.endpoint ? `${settings.endpoint.baseUrl} ${settings.endpoint.model}` : "new"} stored={settings.endpoint} locked={locked} onSave={save} />
      {settings.endpoint && <div className="xn-try"><button type="button" disabled={locked} onClick={() => void test()}>{testing ? tr("正在试…") : tr("试一下接口")}</button>
        {tested ? <p role="status" data-ok={tested.ok}>{tested.ok ? tf("接口有回应（{0} 秒）。", [tested.seconds]) : failureText(tested)}</p> : <p>{tr("发半秒钟的提示音过去，看地址和密钥对不对。")}</p>}</div>}
      <SettingsGroup>
        <SettingsRow label={tr("说什么语言")} description={tr("混着说几种语言时选「自动判断」。")} control={<Select aria-label={tr("说什么语言")} value={settings.language} disabled={locked} onChange={event => void save({ language: event.target.value as VoiceLanguage })}>{LANGUAGES.map(([id, name]) => <option key={id} value={id}>{tr(name)}</option>)}</Select>} />
        <SettingsRow label={tr("边说边出字")} description={tr("说话时大约每秒多问一次转写服务，按量收费的服务用量会多一些。关掉后说完才出字，停手和打断不受影响。")} control={<input type="checkbox" role="switch" className="xn-settings-switch" aria-label={tr("边说边出字")} checked={settings.partial} disabled={locked} onChange={event => void save({ partial: event.currentTarget.checked })} />} />
      </SettingsGroup>
      <SaveState saving={saving} saved={saved} />
    </>}
  </section>;
}
export default VoiceSettings;
