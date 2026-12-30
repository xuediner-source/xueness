/**
 * What the main model borrows, on one page: a judge for tool calls, eyes for pictures, web search and ears.
 * Each card shows what is in use right now and opens that helper's own settings below. The settings
 * belong to their plugins; this page only reads their state and mounts them. A part that was opened
 * stays mounted, so half-typed values survive a look at the next card.
 */
import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { registerLocaleLoader, t as tr, tf, useLocale } from "../../i18n";
import { FeatureUnavailable } from "../shared";
import { hostOf, type SourceValue } from "../providers/ModelSource";
import { readJudgeSettings } from "../tool_judge/toolJudgeApi";
import { readVisionSettings } from "../vision/visionApi";
import { readVoiceSettings } from "../voice/voiceApi";
import "./helper-settings.css";

registerLocaleLoader("voice.talk", () => import("../voice/talkEnglish"));

const ToolJudgeSettings = lazy(() => import("../tool_judge/ToolJudgeSettings").then(module => ({ default: module.ToolJudgeSettings })));
const VisionSettings = lazy(() => import("../vision/VisionSettings").then(module => ({ default: module.VisionSettings })));
const VoiceSettings = lazy(() => import("../voice/VoiceSettings").then(module => ({ default: module.VoiceSettings })));
const NetworkSettings = lazy(() => import("../network/NetworkSettings").then(module => ({ default: module.NetworkSettings })));

export type HelperId = "tool_judge" | "vision" | "network" | "voice";
/** `part`: something is missing, or only the model-free half works. */
export type HelperState = { level: "on" | "part" | "off"; text: string };
const HELPERS: readonly { id: HelperId; title: string }[] = [{ id: "tool_judge", title: "工具调用判定" }, { id: "vision", title: "图片识别" }, { id: "network", title: "网络搜索" }, { id: "voice", title: "实时语音" }];
const SERVICES: Record<string, string> = { tavily: "Tavily", brave: "Brave Search", searxng: "SearXNG" };

function modelText({ source, profile, endpoint }: SourceValue): string {
  if (source === "endpoint") return endpoint ? `${endpoint.model} · ${hostOf(endpoint.baseUrl)}` : "";
  return profile ? profile.model || profile.providerId : "";
}

/** One line about what a helper would use if it were needed now. */
export async function readHelperState(id: HelperId): Promise<HelperState> {
  if (id === "network") {
    const { readNetworkSettings, selectedSearchService } = await import("../network/NetworkSettings");
    const settings = (await readNetworkSettings(true))!;
    if (settings.searchMode === "model") return settings.hasSearchModelKey ? { level: "on", text: settings.searchModel } : { level: "part", text: tr("还没填密钥") };
    const provider = settings.searchProvider ?? "brave", name = SERVICES[provider] ?? provider;
    const ready = provider === "searxng" ? !!settings.searchEndpoint : selectedSearchService(settings, provider)?.hasSearchKey;
    return ready ? { level: "on", text: name } : { level: "part", text: tf(provider === "searxng" ? "{0} · 还没填地址" : "{0} · 还没填密钥", [name]) };
  }
  if (id === "vision") {
    const text = modelText(await readVisionSettings());
    return text ? { level: "on", text } : { level: "off", text: tr("还没选模型") };
  }
  if (id === "voice") {
    const voice = await readVoiceSettings(), text = voice.system?.used ? tr("这台 Mac 自己识别") : modelText({ ...voice, source: voice.source === "profile" ? "profile" : "endpoint" });
    return text ? { level: "on", text } : { level: "off", text: tr("还没填转写服务") };
  }
  const judge = await readJudgeSettings(), text = modelText(judge);
  return text ? { level: "on", text } : judge.preflightEnabled ? { level: "part", text: tr("只做前置检查") } : { level: "off", text: tr("已关闭") };
}

/** A gate with a gap, a lens with its focus, waves reaching three stations, a string that swings between two ends. */
function Figure({ id }: { id: HelperId }): React.JSX.Element {
  return <svg className="xn-helper-card__figure" viewBox="0 0 64 36" aria-hidden="true">
    {id === "tool_judge" ? <><path d="M2 18h60" strokeDasharray="2 4" /><path d="M24 3v10M24 23v10M42 3v10M42 23v10" data-strong="" /><circle cx="9" cy="18" r="3" data-dot="" /></>
      : id === "vision" ? <><path d="M2 8h26L56 18M2 28h26L56 18M2 18h54" /><path d="M28 3c5 9 5 21 0 30c-5-9-5-21 0-30z" data-strong="" /><circle cx="56" cy="18" r="3" data-dot="" /></>
        : id === "voice" ? <><path d="M4 18C14 2 20 2 32 18S50 34 60 18" data-strong="" /><path d="M4 18C14 10 20 10 32 18S50 26 60 18M4 18h56" /><circle cx="4" cy="18" r="3" data-dot="" /><circle cx="60" cy="18" r="3" data-dot="" /></>
        : <><path d="M18 10a11 11 0 0 1 0 16M26 5a19 19 0 0 1 0 26M34 1a27 27 0 0 1 0 34" /><circle cx="10" cy="18" r="3" data-dot="" /><path d="M54 6h6M56 18h6M54 30h6" data-strong="" /></>}
  </svg>;
}

let lastOpen: HelperId | null = null;
/** The next time this page opens it shows this helper. */
export function showHelper(id: HelperId): void { lastOpen = id; }

export function HelperSettings({ isPluginEffective, disabled, onManagePlugins }: { isPluginEffective(id: string): boolean; disabled: boolean; onManagePlugins(): void }): React.JSX.Element {
  useLocale();
  const [open, setOpen] = useState<HelperId>(lastOpen ?? "tool_judge");
  const [visited, setVisited] = useState<readonly HelperId[]>([open]);
  const [states, setStates] = useState<Partial<Record<HelperId, HelperState>>>({});
  const live = useRef(true);
  const effective = HELPERS.map(item => isPluginEffective(item.id)).join();
  const refresh = useCallback((id: HelperId) => {
    readHelperState(id).then(state => { if (live.current) setStates(current => ({ ...current, [id]: state })); },
      () => { if (live.current) setStates(current => ({ ...current, [id]: { level: "part", text: tr("读不到设置") } })); });
  }, []);
  useEffect(() => {
    live.current = true;
    for (const { id } of HELPERS) if (isPluginEffective(id)) refresh(id);
    return () => { live.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `effective` is what `isPluginEffective` says for these four
  }, [effective, refresh]);
  const select = (id: HelperId) => { lastOpen = id; setOpen(id); setVisited(current => current.includes(id) ? current : [...current, id]); };
  const move = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const at = HELPERS.findIndex(item => item.id === open);
    const next = event.key === "ArrowRight" ? (at + 1) % HELPERS.length : event.key === "ArrowLeft" ? (at - 1 + HELPERS.length) % HELPERS.length : event.key === "Home" ? 0 : event.key === "End" ? HELPERS.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault(); select(HELPERS[next]!.id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]")[next]?.focus();
  };
  const body = (id: HelperId, title: string) => {
    if (!isPluginEffective(id)) return <FeatureUnavailable feature={title} onManage={onManagePlugins} />;
    const props = { enabled: true, disabled, onSaved: () => refresh(id) };
    return id === "tool_judge" ? <ToolJudgeSettings {...props} /> : id === "vision" ? <VisionSettings {...props} /> : id === "voice" ? <VoiceSettings {...props} /> : <NetworkSettings {...props} />;
  };
  return <div className="xn-helpers" data-testid="helper-settings">
    <div className="xn-helpers__cards" role="tablist" aria-label={tr("主模型的帮手")} onKeyDown={move}>
      {HELPERS.map(({ id, title }) => {
        const state: HelperState | undefined = isPluginEffective(id) ? states[id] : { level: "off", text: tr("插件已关闭") };
        return <button key={id} type="button" role="tab" id={`xn-helper-tab-${id}`} aria-controls={`xn-helper-panel-${id}`} aria-selected={open === id} tabIndex={open === id ? 0 : -1}
          className="xn-helper-card" data-level={state?.level ?? "off"} onClick={() => select(id)}>
          <Figure id={id} /><strong>{tr(title)}</strong><span title={state?.text}>{state?.text ?? "…"}</span>
        </button>;
      })}
    </div>
    {HELPERS.map(({ id, title }) => <div key={id} role="tabpanel" id={`xn-helper-panel-${id}`} aria-labelledby={`xn-helper-tab-${id}`} hidden={open !== id}>
      {visited.includes(id) && <Suspense fallback={<p role="status" className="xn-view-loading">{tr("正在加载界面…")}</p>}>{body(id, tr(title))}</Suspense>}
    </div>)}
  </div>;
}

export default HelperSettings;
