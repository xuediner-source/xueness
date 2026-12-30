/**
 * Where a helper's model comes from: one Xueness already knows, or the user's own address, key and
 * model name. Image reading and the tool-call judge share it, so both are set up the same way.
 */
import React, { useEffect, useState } from "react";
import { getLocale, t as tr, tf } from "../../i18n";
import { Select } from "../../ui/Select";
import { ModelField } from "./ModelField";
import type { ModelOption } from "./modelOptions";
import { protocolOptions, ServiceChips } from "./ProtocolChoice";
import { FIRST_OF, placeAfterMove, placeOf, protocolInfo, said, useProtocols, type ModelKind } from "./protocols";
import "./model-source.css";

export type OwnEndpoint = { protocol: string; baseUrl: string; model: string };
/** The key itself never comes back; `hasKey` says one is stored for this address. */
export type StoredEndpoint = OwnEndpoint & { hasKey: boolean };
export type SourceValue = { source: "profile" | "endpoint"; profile: { providerId: string; model: string | null } | null; endpoint: StoredEndpoint | null };
/** `apiKey`: text stores it, null removes it, left out keeps the stored one. */
export type SourcePatch = Partial<Pick<SourceValue, "source" | "profile">> & { endpoint?: OwnEndpoint | null; apiKey?: string | null };

export const errorText = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);
export const hostOf = (address: string): string => { try { return new URL(address).host; } catch { return address; } };

export type FailedTest = { ok: false; error: string; refusal?: { kind: string; status: number | null; reason: string | null; pictures?: boolean } };
const REFUSALS: Record<string, string> = {
  key_missing: "还没有保存这个地址的密钥，请在密钥一栏填写后保存。", timeout: "等了太久没有回答。请检查地址，或确认本机模型已经启动。", denied: "接口拒绝了这个密钥，请检查密钥和模型权限。",
  not_found: "找不到这个地址或模型，请检查接口地址和模型名。", rejected: "接口不接受这个请求（HTTP {0}）。", limited: "接口说请求太多或额度用完了，稍后再试。", unreadable: "这个地址有回应，但不是模型接口该有的回答。请检查地址和协议是否填对。",
  failed: "接口出错了（HTTP {0}）。", unreachable: "连不上这个接口，请检查地址和网络。", silent: "模型没有给出回答，换一个模型试试。",
  unfinished: "它还没说出结论，{0} 个 token 就用完了，多半是会先思考的模型。把「回答最长」调大，或换一个不思考的小模型。",
  format: "它回答了，但没有按判定要求的格式回答，实际使用时会当作「不可用」直接放行。换一个更守格式的模型试试。",
};
/** Why a test failed, with the service's own words when it gave any. */
export function failureText({ error, refusal }: FailedTest): string {
  const known = refusal && REFUSALS[refusal.kind];
  if (!known) return error;
  return [tf(known, [refusal.status ?? ""]), refusal.pictures ? tr("这个模型可能不支持图片。") : "", refusal.reason ? tf("接口的说明：「{0}」", [refusal.reason]) : ""].filter(Boolean).join(getLocale() === "en" ? " " : "");
}

const CHAT: readonly ModelKind[] = ["chat"];
/** Two or more choices as cards; exactly one is on. */
export function ChoiceCards<T extends string>({ label, value, options, disabled, onChange }: {
  label: string; value: T; options: readonly { id: T; title: string; hint: string }[]; disabled?: boolean; onChange(next: T): void;
}): React.JSX.Element {
  const move = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step || disabled) return;
    event.preventDefault();
    const next = (options.findIndex(item => item.id === value) + step + options.length) % options.length;
    onChange(options[next]!.id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
  };
  return <div className="xn-choice-cards" role="radiogroup" aria-label={label} onKeyDown={move}>
    {options.map(item => <button key={item.id} type="button" role="radio" aria-checked={value === item.id} tabIndex={value === item.id ? 0 : -1} disabled={disabled} onClick={() => onChange(item.id)}>
      <strong>{item.title}</strong><small>{item.hint}</small></button>)}
  </div>;
}

/** The user's own endpoint: saved together, because a half-filled one cannot answer. */
function EndpointForm({ stored, locked, kinds, modelPlaceholder, removable, onSave }: { stored: StoredEndpoint | null; locked: boolean; kinds: readonly ModelKind[]; modelPlaceholder: string; removable?: boolean; onSave(patch: SourcePatch): Promise<boolean> }): React.JSX.Element {
  const [draft, setDraft] = useState<OwnEndpoint>(stored ? { protocol: stored.protocol, baseUrl: stored.baseUrl, model: stored.model } : { protocol: FIRST_OF[kinds[0]!], baseUrl: "", model: "" });
  const [key, setKey] = useState("");
  const rows = useProtocols(), protocol = protocolInfo(draft.protocol), hint = said(protocol.hint);
  const set = (patch: Partial<OwnEndpoint>) => setDraft(current => ({ ...current, ...patch }));
  const unchanged = !!stored && stored.protocol === draft.protocol && stored.baseUrl === draft.baseUrl.trim() && stored.model === draft.model.trim() && !key;
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (await onSave({ source: "endpoint", endpoint: draft, ...(key.trim() ? { apiKey: key.trim() } : {}) })) setKey("");
  };
  return <form className="xn-fields" onSubmit={event => void submit(event)}>
    <label><span>{tr("协议")}</span><Select aria-label={tr("协议")} value={draft.protocol} disabled={locked} onChange={event => { const id = event.target.value; set({ protocol: id, ...placeAfterMove(protocol, protocolInfo(id), draft) }); }}>{protocolOptions(rows, kinds)}</Select>
      {hint && <small>{hint}</small>}</label>
    <label><span>{tr("接口地址")}</span><input type="text" inputMode="url" value={draft.baseUrl} disabled={locked} required autoComplete="off" spellCheck={false} placeholder="https://example.com/v1"
      onChange={event => set({ baseUrl: event.currentTarget.value })} /></label>
    <ServiceChips services={protocol.services} address={draft.baseUrl} disabled={locked} onPick={service => set(placeOf(protocol, service, draft.model))} />
    <label><span>{tr("模型名")}</span><input type="text" value={draft.model} disabled={locked} required autoComplete="off" spellCheck={false} placeholder={modelPlaceholder} onChange={event => set({ model: event.currentTarget.value })} /></label>
    <label><span>{tr("密钥")}</span><input type="password" value={key} disabled={locked} autoComplete="new-password" placeholder={stored?.hasKey ? tr("已保存，留空就不改") : tr("本机模型一般不用填")} onChange={event => setKey(event.currentTarget.value)} />
      <small>{tr("只存在这台电脑上，只发给上面这个地址，不会再显示出来。换了地址要重新填。")}</small></label>
    <div className="xn-fields__actions"><button type="submit" disabled={locked || unchanged}>{tr("保存接口")}</button>
      {stored?.hasKey && <button type="button" data-quiet="" disabled={locked} onClick={() => void onSave({ apiKey: null })}>{tr("删除密钥")}</button>}
      {removable && stored && <button type="button" data-quiet="" disabled={locked} onClick={() => void onSave({ endpoint: null })}>{tr("不再使用")}</button>}</div>
  </form>;
}

export type ModelSourceProps = {
  value: SourceValue;
  /** Names the pickers for a screen reader ("识图模型"). */
  label: string;
  sourceLabel: string;
  /** The empty choice of the known models. */
  offLabel: string;
  hint: string;
  modelPlaceholder: string;
  options: readonly ModelOption[];
  optionsError: string;
  onOptions(options: ModelOption[]): void;
  /** What can do the job; without it only models that chat. */
  kinds?: readonly ModelKind[];
  /** The endpoint can be given up again. */
  removable?: boolean;
  locked: boolean;
  onSave(patch: SourcePatch): Promise<boolean>;
  /** The try-it row; shown while the visible side is the one in use and is complete. */
  children?: React.ReactNode;
};

export function ModelSource({ value, label, sourceLabel, offLabel, hint, modelPlaceholder, options, optionsError, onOptions, kinds = CHAT, removable, locked, onSave, children }: ModelSourceProps): React.JSX.Element {
  const [source, setSource] = useState(value.source);
  useEffect(() => { setSource(value.source); }, [value.source]);
  const choose = (next: SourceValue["source"]) => {
    setSource(next);
    // Only a side that is ready takes over; an empty form changes nothing until it is saved.
    if (next !== value.source && (next === "profile" || value.endpoint)) void onSave({ source: next });
  };
  const ready = value.source === source && !!(source === "endpoint" ? value.endpoint : value.profile);
  return <div className="xn-model-source">
    <ChoiceCards label={sourceLabel} value={source} disabled={locked} onChange={choose} options={[
      { id: "profile", title: tr("已有的模型"), hint: tr("从「模型设置」和模型插件里选") },
      { id: "endpoint", title: tr("自己的接口"), hint: tr("填地址、密钥和模型名") },
    ]} />
    {source === "profile" ? <div className="xn-model-source__pick">
      <ModelField aria-label={label} value={value.profile?.providerId ?? ""} model={value.profile?.model} options={options} loadError={optionsError} kinds={kinds} onOptions={onOptions}
        disabled={locked} inheritLabel={offLabel} onChange={option => void onSave({ source: "profile", profile: option ? { providerId: option.providerId, model: option.model } : null })} />
      <small>{hint}</small>
    </div> : <EndpointForm key={value.endpoint ? `${value.endpoint.protocol} ${value.endpoint.baseUrl} ${value.endpoint.model}` : "new"} stored={value.endpoint} locked={locked} kinds={kinds} modelPlaceholder={modelPlaceholder} removable={removable} onSave={onSave} />}
    {ready && children}
  </div>;
}

/** Reading, saving and trying one helper's settings; `onSaved` lets the page around it refresh its overview. */
export function useSourceSettings<S extends Pick<SourceValue, "profile" | "endpoint">, P, R>({ enabled, read, save: write, test: probe, failed, onSaved }: {
  enabled: boolean; read(): Promise<S>; save(patch: P): Promise<S>; test(): Promise<R>; failed(error: string): R; onSaved?(): void;
}) {
  const [settings, setSettings] = useState<S | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState<R | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!enabled) { setSettings(null); return undefined; }
    let live = true;
    read().then(next => { if (live) { setSettings(next); setError(""); } }, cause => { if (live) setError(errorText(cause)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `read` is a module function
  }, [enabled]);
  const save = async (patch: P): Promise<boolean> => {
    if (saving) return false;
    setSaving(true); setError(""); setSaved(false); setTested(null);
    try { setSettings(await write(patch)); setSaved(true); onSaved?.(); return true; }
    catch (cause) { setError(errorText(cause)); return false; }
    finally { setSaving(false); }
  };
  const test = async () => {
    setTesting(true); setTested(null); setSaved(false);
    try { setTested(await probe()); } catch (cause) { setTested(failed(errorText(cause))); }
    finally { setTesting(false); }
  };
  return { settings, saving, testing, tested, error, saved, save, test };
}

/** "Saving…" and "Saved" in one place that keeps its height. */
export function SaveState({ saving, saved }: { saving: boolean; saved: boolean }): React.JSX.Element {
  return <p className="xn-model-source__state" role="status">{saving ? tr("正在保存…") : saved ? tr("已保存，下一次运行生效。") : ""}</p>;
}
