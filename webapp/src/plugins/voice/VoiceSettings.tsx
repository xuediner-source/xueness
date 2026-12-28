/** The service that turns speech into text, its language, and a try with a short tone. */
import React from "react";
import { t as tr, tf, useLocale } from "../../i18n";
import { Select } from "../../ui/Select";
import { useModelOptions } from "../providers/ModelField";
import { failureText, ModelSource, SaveState, useSourceSettings } from "../providers/ModelSource";
import { SettingsGroup, SettingsRow } from "../settings/SettingsPrimitives";
import { readVoiceSettings, saveVoiceSettings, testVoice, type VoiceLanguage, type VoicePatch, type VoiceSettings as Settings, type VoiceTest } from "./voiceApi";

const LANGUAGES: readonly [VoiceLanguage, string][] = [["auto", "自动判断"], ["zh", "中文"], ["yue", "粤语"], ["en", "英语"], ["ms", "马来语"], ["ta", "淡米尔语"], ["ja", "日语"], ["ko", "韩语"], ["id", "印尼语"], ["th", "泰语"], ["vi", "越南语"], ["fr", "法语"], ["de", "德语"], ["es", "西班牙语"], ["pt", "葡萄牙语"], ["ru", "俄语"]];

const KINDS = ["transcription"] as const;
export function VoiceSettings({ enabled, disabled = false, onSaved }: { enabled: boolean; disabled?: boolean; onSaved?(): void }): React.JSX.Element {
  useLocale();
  const { options, setOptions, error: optionsError } = useModelOptions(enabled, KINDS);
  const { settings, saving, testing, tested, error, saved, save, test } = useSourceSettings<Settings, VoicePatch, VoiceTest>({ enabled,
    read: readVoiceSettings, save: saveVoiceSettings, test: testVoice, failed: text => ({ ok: false, error: text }), onSaved });
  if (!enabled) return <section className="xn-helper" data-testid="voice-settings"><p>{tr("实时语音已关闭；保存的设置仍会保留。")}</p></section>;
  const locked = disabled || saving || testing;
  return <section className="xn-helper" data-testid="voice-settings">
    <p>{tr("说话直接当成吩咐：测地线和系综的机器人都用这一条。打开麦克风以后一直听着，说完停一下就发出去；它正在做事时你一开口，它就停手听你说。")}</p>
    <p>{tr("录音只在你打开麦克风以后，一句一句发给下面这个服务，Xueness 不保存。")}</p>
    {error && <p className="xn-helper__error" role="alert">{error}</p>}
    {!settings ? !error && <p role="status">{tr("正在读取实时语音的设置…")}</p> : <>
      <ModelSource value={settings} label={tr("转写模型")} sourceLabel={tr("转写模型来自哪里")} offLabel={tr("未选择（不听）")} hint={tr("这里只列「模型设置」里保存的语音转文字模型，比如 Deepgram Nova-3。")}
        modelPlaceholder={tr("填服务商文档里转写用的模型名")} options={options} optionsError={optionsError} onOptions={setOptions} kinds={KINDS} removable locked={locked} onSave={save}>
        <div className="xn-try"><button type="button" disabled={locked} onClick={() => void test()}>{testing ? tr("正在试…") : tr("试一下接口")}</button>
          {tested ? <p role="status" data-ok={tested.ok}>{tested.ok ? tf("接口有回应（{0} 秒）。", [tested.seconds]) : failureText(tested)}</p> : <p>{tr("发半秒钟的提示音过去，看地址和密钥对不对。")}</p>}</div>
      </ModelSource>
      <SettingsGroup>
        <SettingsRow label={tr("说什么语言")} description={tr("混着说几种语言时选「自动判断」。")} control={<Select aria-label={tr("说什么语言")} value={settings.language} disabled={locked} onChange={event => void save({ language: event.target.value as VoiceLanguage })}>{LANGUAGES.map(([id, name]) => <option key={id} value={id}>{tr(name)}</option>)}</Select>} />
        <SettingsRow label={tr("边说边出字")} description={tr("说话时大约每秒多问一次转写服务，按量收费的服务用量会多一些。关掉后说完才出字，停手和打断不受影响。")} control={<input type="checkbox" role="switch" className="xn-settings-switch" aria-label={tr("边说边出字")} checked={settings.partial} disabled={locked} onChange={event => void save({ partial: event.currentTarget.checked })} />} />
      </SettingsGroup>
      <SaveState saving={saving} saved={saved} />
    </>}
  </section>;
}
export default VoiceSettings;
