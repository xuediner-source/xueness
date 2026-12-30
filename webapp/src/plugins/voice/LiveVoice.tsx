/**
 * The button for live voice, and beside it, while it listens, the sound as a wave on a string and the words as they come.
 * Pressed once it stays on: no button before a sentence and none after it. Leaving the page switches it off.
 */
import React, { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { Mic, MicOff } from "lucide-react";
import { registerLocaleLoader, t as tr, useLocale } from "../../i18n";
import { current, recent, start, stop, subscribe, type VoiceEar, type VoiceNow } from "./microphone";
import "./voice.css";

registerLocaleLoader("voice.talk", () => import("./talkEnglish"));

export interface LiveVoiceProps extends VoiceEar {
  /** What the button says when it is off; the thing that is spoken to. */
  label?: string;
  disabled?: boolean;
  className?: string;
  /** Opens the settings of the transcription service. */
  onSettings?(): void;
  /** Another way to speak, offered while no service is entered. */
  instead?: { label: string; run(): void };
}

/** A string between two fixed ends that swings as loudly as somebody speaks. */
function Wave(): React.JSX.Element {
  useSyncExternalStore(subscribe, () => recent().at(-1) ?? 0, () => 0);
  const values = recent(), width = 96, points = values.map((value, at) => { const x = at / (values.length - 1), ends = Math.sin(Math.PI * x); return `${(x * width).toFixed(1)},${(9 - Math.sin(x * Math.PI * 9) * ends * value * 8).toFixed(1)}`; });
  return <svg className="xn-voice__wave" viewBox={`0 0 ${width} 18`} width={width} height={18} aria-hidden="true"><polyline points={points.join(" ")} /><circle cx="0" cy="9" r="1.6" /><circle cx={width} cy="9" r="1.6" /></svg>;
}

const stateText = ({ state, heard }: VoiceNow): string => heard || (state === "starting" ? tr("正在打开麦克风…") : state === "speaking" ? tr("在听你说…") : state === "writing" ? tr("正在写成字…") : tr("在听。直接说，说完停一下就行"));
function troubleText({ code, text }: NonNullable<VoiceNow["trouble"]>): string {
  if (code === "none") return tr("还没有填转写服务，填好以后就能直接说话。");
  if (code === "denied") return tr("麦克风用不了。请在系统的隐私设置里允许 Xueness 使用麦克风。");
  if (code === "missing") return tr("没有找到麦克风。");
  if (code === "closed") return tr("麦克风断开了。");
  return text || tr("转写服务没有回答。");
}

export function LiveVoice({ label, disabled = false, className, onSettings, instead, onSpeaking, onText }: LiveVoiceProps): React.JSX.Element {
  useLocale();
  const id = useId(), now = useSyncExternalStore(subscribe, current, current), ear = useRef<VoiceEar>({ onText }), pressed = useRef(false);
  ear.current = { onText, ...(onSpeaking ? { onSpeaking } : {}) };
  useEffect(() => () => stop(id), [id]);
  useEffect(() => { if (disabled) stop(id); }, [disabled, id]);
  const on = now.owner === id && now.state !== "off", trouble = pressed.current && now.owner === null ? now.trouble : on ? now.trouble : null, name = on ? tr("停止实时语音") : label ?? tr("实时语音");
  return <span className={["xn-voice", className].filter(Boolean).join(" ")} data-state={on ? now.state : "off"}>
    {on && <span className="xn-voice__line"><Wave /><span role="status" aria-live="polite">{trouble ? troubleText(trouble) : stateText(now)}</span></span>}
    {!on && trouble && <span className="xn-voice__line" role="alert"><span>{troubleText(trouble)}</span>{trouble.code !== "missing" && trouble.code !== "denied" && onSettings && <button type="button" className="xn-voice__link" onClick={onSettings}>{tr("去设置")}</button>}
      {trouble.code === "none" && instead && <button type="button" className="xn-voice__link" onClick={() => { pressed.current = false; stop(); instead.run(); }}>{instead.label}</button>}</span>}
    <button type="button" className="xn-voice__button" aria-pressed={on} disabled={disabled} title={name} aria-label={name} onClick={() => { pressed.current = true; if (on) stop(id); else void start(id, () => ear.current); }}>
      {on ? <MicOff size={16} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}</button>
  </span>;
}
export default LiveVoice;
