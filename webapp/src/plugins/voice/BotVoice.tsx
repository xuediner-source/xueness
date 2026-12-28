/**
 * Speaking to a bot in its conversation. A sentence is sent as it is; while the bot still works on the last one, that round
 * is stopped and the new words come first. "Stop" stops it. If Geodesic works for the bot, its hands rest while one speaks.
 */
import React, { useEffect, useRef } from "react";
import { t as tr, tf } from "../../i18n";
import { post } from "../../xuenessApi";
import { voiceFor } from "./voiceFor";

const STOP = /^(?:停|停下(?:来)?|停止|别做了|不要做了|别动(?:了)?|取消|算了|stop|cancel|never mind)[。.!！\s]*$/iu;
export function BotVoice({ name, running, settling, geodesic, disabled, onSend, onKeep, onStop, onOpenSettings }: {
  name: string; running: boolean; /** The old round is being stopped, or a message is on its way: wait with the next one. */ settling: boolean;
  /** Geodesic is on, so it may be what works right now. */ geodesic: boolean; disabled: boolean;
  onSend(text: string, now: boolean): unknown; /** It could not be sent: the words go where they can be seen and sent again. */ onKeep(text: string): void;
  onStop(): unknown; onOpenSettings(): void;
}): React.JSX.Element {
  const held = useRef<string[]>([]);
  const hush = (on: boolean): void => { if (geodesic && running) void post("/api/geodesic/listen", { on }).catch(() => undefined); };
  const send = async (text: string): Promise<void> => {
    try { if (await onSend(text, running) === false) onKeep(text); } catch { onKeep(text); } finally { hush(false); }
  };
  const say = (text: string): void => {
    if (STOP.test(text) && (running || held.current.length)) { held.current = []; void onStop(); }
    else if (settling) held.current.push(text);
    else void send(text);
  };
  useEffect(() => { if (!settling && held.current.length) void send(held.current.splice(0).join(" ")); }, [settling]); // eslint-disable-line react-hooks/exhaustive-deps
  return <>{voiceFor(onOpenSettings)({ label: tf("跟 {0} 说话", [name]) || tr("实时语音"), disabled, onSpeaking: hush, onText: say })}</>;
}
