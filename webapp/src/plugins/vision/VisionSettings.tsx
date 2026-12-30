import React from "react";
import { registerLocaleLoader, t as tr, tf, useLocale } from "../../i18n";
import { SettingsGroup, SettingsRow } from "../settings/SettingsPrimitives";
import { useModelOptions } from "../providers/ModelField";
import { failureText, ModelSource, SaveState, useSourceSettings } from "../providers/ModelSource";
import { readVisionSettings, saveVisionSettings, testVision, type VisionPatch, type VisionSettings as Settings, type VisionTest } from "./visionApi";
import "./vision.css";

registerLocaleLoader("settings.helpers", () => import("../settings/helperEnglish"));

/** Choosing a model is what turns the feature on. */
export function VisionSettings({ enabled, disabled = false, onSaved }: { enabled: boolean; disabled?: boolean; onSaved?(): void }): React.JSX.Element {
  useLocale();
  const { options, setOptions, error: optionsError } = useModelOptions(enabled);
  const { settings, saving, testing, tested, error, saved, save, test } = useSourceSettings<Settings, VisionPatch, VisionTest>({ enabled,
    read: readVisionSettings, save: saveVisionSettings, test: testVision, failed: text => ({ ok: false, error: text }), onSaved });

  if (!enabled) return <section className="xn-helper" data-testid="vision-settings"><p>{tr("图片识别已关闭；保存的设置仍会保留。")}</p></section>;
  const locked = disabled || saving || testing;
  return <section className="xn-helper" data-testid="vision-settings">
    <p>{tr("截图、附件和工作区里的图片都能带着问题发过去，答案以文字交回主模型。")}</p>
    {error && <p className="xn-helper__error" role="alert">{error}</p>}
    {!settings ? !error && <p role="status">{tr("正在读取图片识别设置…")}</p> : <>
      <ModelSource value={settings} label={tr("识图模型")} sourceLabel={tr("识图模型来自哪里")} offLabel={tr("未选择（功能关闭）")} hint={tr("要选支持图片的模型，本机的也可以。")}
        modelPlaceholder={tr("填服务商文档里支持图片的模型名")} options={options} optionsError={optionsError} onOptions={setOptions} locked={locked} onSave={save}>
        <div className="xn-try">
          <button type="button" disabled={locked} onClick={() => void test()}>{testing ? tr("正在看图…") : tr("试看一张图")}</button>
          <span className="xn-vision-settings__swatch" role="img" aria-label={tr("左红右蓝的小图")} />
          {tested ? <p role="status" data-ok={tested.ok}>{tested.ok ? tf("它说：{0}（{1} 秒）", [tested.answer, tested.seconds]) : failureText(tested)}</p> : <p>{tr("把这张左红右蓝的小图发给它，看答得对不对。会用一点点额度。")}</p>}
        </div>
      </ModelSource>
      <SettingsGroup>
        <SettingsRow label={tr("每次发送图片前先问我")} description={tr("图片会离开 Xueness，交给所选模型的服务。完全访问模式不询问。")} control={<input type="checkbox" role="switch" className="xn-settings-switch" aria-label={tr("每次发送图片前先问我")}
          checked={settings.confirmBeforeSending} disabled={locked} onChange={event => void save({ confirmBeforeSending: event.currentTarget.checked })} />} />
        <SettingsRow label={tr("大图再分块放大")} description={tr("问文字、报错或界面时，长截图除了整张还会多发几块放大的局部，小字更准，用量也更多。")} control={<input type="checkbox" role="switch" className="xn-settings-switch" aria-label={tr("大图再分块放大")}
          checked={settings.splitLarge} disabled={locked} onChange={event => void save({ splitLarge: event.currentTarget.checked })} />} />
      </SettingsGroup>
      <SaveState saving={saving} saved={saved} />
    </>}
  </section>;
}

export default VisionSettings;
