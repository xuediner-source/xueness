import React, { useEffect, useState } from "react";
import { get, post } from "../../xuenessApi";
import { useLocale } from "../../i18n";
import { ConfirmActionDialog } from "../shared";
import { ChoiceCards } from "../providers/ModelSource";
import "./network.css";

export type SearchProvider = "brave" | "tavily" | "searxng";
type SearchService = Pick<NetworkSettingsValue, "searchEndpoint" | "hasSearchKey" | "hasSavedSearchKey" | "hasEnvironmentSearchKey" | "searchKeySource">;
export type NetworkSettingsValue = {
  searchProvider?: SearchProvider;
  searchServices?: Partial<Record<SearchProvider, SearchService>>;
  searchEndpoint: string;
  imageSearchEndpoint: string;
  dohEndpoint: string;
  searchMode: "service" | "model";
  searchModelEndpoint: string;
  searchModel: string;
  hasSearchKey: boolean;
  hasSavedSearchKey: boolean;
  hasEnvironmentSearchKey: boolean;
  searchKeySource: "saved" | "environment" | "none";
  hasSearchModelKey: boolean;
  hasSavedSearchModelKey: boolean;
};

export type NetworkDiagnostic = {
  ok: boolean;
  operation: "dns" | "search";
  host?: string;
  addressCount?: number;
  dnsSource?: "system" | "configured_doh" | "proxy";
  sourceType?: "search_service" | "search_model";
  message?: string;
  error?: string;
  error_code?: string;
  retryable?: boolean;
  user_reason?: string;
};

const DEFAULT_ENDPOINT = "https://api.search.brave.com/res/v1/web/search";
export const SEARCH_ENDPOINTS: Record<SearchProvider, string> = {
  brave: DEFAULT_ENDPOINT, tavily: "https://api.tavily.com/search", searxng: "",
};

export function selectedSearchService(settings: NetworkSettingsValue | null, provider: SearchProvider): SearchService | undefined {
  return settings?.searchServices?.[provider] ?? ((settings?.searchProvider ?? "brave") === provider ? settings ?? undefined : undefined);
}

export async function readNetworkSettings(enabled: boolean): Promise<NetworkSettingsValue | null> {
  if (!enabled) return null;
  const result = await get<{ settings: NetworkSettingsValue }>("/api/network/settings");
  if (!result.settings || typeof result.settings.searchEndpoint !== "string"
      || typeof result.settings.imageSearchEndpoint !== "string"
      || typeof result.settings.dohEndpoint !== "string"
      || typeof result.settings.searchMode !== "string"
      || typeof result.settings.searchModelEndpoint !== "string"
      || typeof result.settings.searchModel !== "string"
      || typeof result.settings.hasSearchKey !== "boolean"
      || typeof result.settings.hasSearchModelKey !== "boolean") {
    throw new Error("网络工具设置响应无效。");
  }
  return result.settings;
}

export async function saveNetworkSettings(values: {
  searchProvider?: SearchProvider;
  searchEndpoint: string;
  imageSearchEndpoint: string;
  dohEndpoint: string;
  searchMode: "service" | "model";
  searchModelEndpoint: string;
  searchModel: string;
  searchKey?: string;
  searchModelKey?: string;
}): Promise<NetworkSettingsValue> {
  const payload: Partial<typeof values> = { ...values };
  if (values.searchMode === "model" && !payload.searchEndpoint) delete payload.searchEndpoint;
  if (!payload.searchKey) delete payload.searchKey;
  if (!payload.searchModelKey) delete payload.searchModelKey;
  const result = await post<{ settings: NetworkSettingsValue }>("/api/network/settings", payload);
  return result.settings;
}

export async function clearSavedNetworkKey(searchProvider?: SearchProvider): Promise<NetworkSettingsValue> {
  const result = await post<{ settings: NetworkSettingsValue }>("/api/network/settings", { clearSearchKey: true,
    ...(searchProvider ? { searchProvider } : {}) });
  return result.settings;
}

export async function clearSavedSearchModelKey(): Promise<NetworkSettingsValue> {
  const result = await post<{ settings: NetworkSettingsValue }>("/api/network/settings", { clearSearchModelKey: true });
  return result.settings;
}

export async function diagnoseNetwork(operation: "dns" | "search"): Promise<NetworkDiagnostic> {
  return post<NetworkDiagnostic>("/api/network/diagnostics", { operation });
}

type Props = { enabled: boolean; disabled?: boolean; onSaved?(): void };

export function NetworkSettings({ enabled, disabled = false, onSaved }: Props): React.JSX.Element {
  const locale = useLocale();
  const en = locale === "en";
  const tr = (zh: string, english: string) => en ? english : zh;
  const [settings, setSettings] = useState<NetworkSettingsValue | null>(null);
  const [searchEndpoint, setSearchEndpoint] = useState(DEFAULT_ENDPOINT);
  const [searchProvider, setSearchProvider] = useState<SearchProvider>("brave");
  const [imageSearchEndpoint, setImageSearchEndpoint] = useState("");
  const [dohEndpoint, setDohEndpoint] = useState("");
  const [searchMode, setSearchMode] = useState<"service" | "model">("service");
  const [searchModelEndpoint, setSearchModelEndpoint] = useState("");
  const [searchModel, setSearchModel] = useState("");
  const [searchKey, setSearchKey] = useState("");
  const [searchModelKey, setSearchModelKey] = useState("");
  const [loading, setLoading] = useState(enabled);
  const [saving, setSaving] = useState(false);
  const [diagnostic, setDiagnostic] = useState<"dns" | "search" | null>(null);
  const [confirmSearchDiagnostic, setConfirmSearchDiagnostic] = useState(false);
  const [result, setResult] = useState<NetworkDiagnostic | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [more, setMore] = useState(false);
  const selectedService = selectedSearchService(settings, searchProvider);
  const unsavedSelection = settings !== null && (searchProvider !== (settings.searchProvider ?? "brave")
    || searchMode !== settings.searchMode || searchEndpoint !== settings.searchEndpoint
    || imageSearchEndpoint !== settings.imageSearchEndpoint || dohEndpoint !== settings.dohEndpoint || searchModelEndpoint !== settings.searchModelEndpoint
    || searchModel !== settings.searchModel || Boolean(searchKey || searchModelKey));
  const searchReady = searchMode === "model" ? settings?.hasSearchModelKey
    : searchProvider === "searxng" ? Boolean(searchEndpoint) : selectedService?.hasSearchKey;

  useEffect(() => {
    let disposed = false;
    if (!enabled) {
      setSettings(null);
      setSearchKey("");
      setSearchModelKey("");
      setResult(null);
      setError("");
      setLoading(false);
      return () => { disposed = true; };
    }
    setLoading(true);
    void readNetworkSettings(enabled).then(value => {
      if (disposed || !value) return;
      setSettings(value);
      setSearchEndpoint(value.searchEndpoint);
      setSearchProvider(value.searchProvider ?? "brave");
      setImageSearchEndpoint(value.imageSearchEndpoint);
      setDohEndpoint(value.dohEndpoint);
      setSearchMode(value.searchMode);
      setSearchModelEndpoint(value.searchModelEndpoint);
      setSearchModel(value.searchModel);
      if (value.imageSearchEndpoint || value.dohEndpoint) setMore(true);
      setError("");
    }).catch(cause => {
      if (!disposed) setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [enabled]);

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!enabled || disabled || saving) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const updated = await saveNetworkSettings({ searchProvider, searchEndpoint, imageSearchEndpoint, dohEndpoint, searchMode,
        searchModelEndpoint, searchModel,
        ...(searchKey ? { searchKey } : {}), ...(searchModelKey ? { searchModelKey } : {}) });
      setSettings(updated);
      setSearchKey("");
      setSearchModelKey("");
      setNotice(tr("已保存", "Saved")); onSaved?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const clearModelKey = async () => {
    if (!enabled || disabled || saving || !settings?.hasSavedSearchModelKey) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const updated = await clearSavedSearchModelKey();
      setSettings(updated);
      setNotice(tr("密钥已删除", "Key removed")); onSaved?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const clearKey = async () => {
    if (!enabled || disabled || saving || !selectedService?.hasSavedSearchKey || unsavedSelection) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const updated = await clearSavedNetworkKey(searchProvider);
      setSettings(updated);
      setNotice(updated.hasEnvironmentSearchKey
        ? tr("密钥已删除；服务端环境变量仍会提供密钥。", "Key removed; the server environment variable still provides one.")
        : tr("密钥已删除", "Key removed"));
      onSaved?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const executeDiagnostic = async (operation: "dns" | "search") => {
    if (!enabled || disabled || saving || diagnostic !== null || unsavedSelection) return;
    setDiagnostic(operation);
    setError("");
    setNotice("");
    setResult(null);
    try {
      const checked = await diagnoseNetwork(operation);
      setResult(checked);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDiagnostic(null);
    }
  };

  const runDiagnostic = (operation: "dns" | "search") => {
    if (!enabled || disabled || saving || diagnostic !== null || unsavedSelection) return;
    if (operation === "search") { setConfirmSearchDiagnostic(true); return; }
    void executeDiagnostic(operation);
  };

  const locked = disabled || saving;
  const serviceKey = searchProvider !== "searxng" && <label>
    <span>{tr("搜索服务密钥", "Search service key")}</span>
    <input type="password" maxLength={4096} value={searchKey} disabled={locked}
      onChange={event => setSearchKey(event.currentTarget.value)} autoComplete="new-password"
      placeholder={selectedService?.hasSavedSearchKey
        ? tr("已保存，留空就不改", "Saved; leave blank to keep it")
        : selectedService?.hasEnvironmentSearchKey
          ? tr("由服务端环境变量提供", "Provided by the server environment")
          : tr("输入搜索服务提供的密钥", "Enter the key from the search service")} />
    <small>{tr("只存在这台电脑上，不会再显示出来。", "Stored on this computer only and never shown again.")}</small>
  </label>;
  return <section className="xn-helper" data-testid="network-settings">
    {!enabled ? <p>{tr("网络工具已关闭；保存的设置仍保留。", "Network tools are disabled; saved settings are retained.")}</p> : <>
      <p>{tr("模型需要查资料时用它上网搜索。主模型的设置不受影响。", "Used when a model needs to look something up. The main model's settings are not affected.")}</p>
      {error && <p className="xn-helper__error" role="alert">{error}</p>}
      {loading ? <p role="status">{tr("正在读取网络工具设置…", "Loading network settings…")}</p> : <>
        <form className="xn-model-source" onSubmit={event => void save(event)}>
          <ChoiceCards label={tr("搜索方式", "How to search")} value={searchMode} disabled={locked} onChange={next => { setSearchMode(next); setResult(null); setNotice(""); }} options={[
            { id: "service", title: tr("网页搜索服务", "Web search service"), hint: tr("Tavily、Brave 或自己的 SearXNG", "Tavily, Brave or your own SearXNG") },
            { id: "model", title: tr("会联网的模型", "A model that searches"), hint: tr("填地址、密钥和模型名", "Enter address, key and model name") },
          ]} />
          <div className="xn-fields">
            {searchMode === "service" ? <>
              <div className="xn-fields__chips xn-network-settings__services" role="radiogroup" aria-label={tr("搜索服务", "Search service")}>
                {([["tavily", "Tavily"], ["brave", "Brave Search"], ["searxng", "SearXNG"]] as const).map(([id, name]) => <button key={id} type="button" role="radio" aria-checked={searchProvider === id} disabled={locked}
                  onClick={() => { if (id === searchProvider) return; setSearchProvider(id); setSearchEndpoint(selectedSearchService(settings, id)?.searchEndpoint ?? SEARCH_ENDPOINTS[id]); setSearchKey(""); setResult(null); setNotice(""); }}>{name}</button>)}
              </div>
              {serviceKey}
              <label>
                <span>{tr("服务地址", "Service address")}</span>
                <input type="url" required maxLength={2048} value={searchEndpoint} disabled={locked} placeholder={searchProvider === "searxng" ? "https://example.com/search" : SEARCH_ENDPOINTS[searchProvider]}
                  onChange={event => setSearchEndpoint(event.currentTarget.value)} autoComplete="url" />
                <small>{searchProvider === "tavily"
                  ? tr("用基础搜索，每次最多 5 条结果。一般不用改。", "Basic search, up to 5 results each. Rarely needs changing.")
                  : searchProvider === "searxng"
                    ? tr("不需要密钥。填允许 JSON 输出的公网 HTTPS 实例，结尾是 /search。", "No key needed. A public HTTPS instance with JSON output enabled, ending in /search.")
                    : tr("兼容 Brave Web Search JSON 接口。一般不用改。", "Compatible with the Brave Web Search JSON API. Rarely needs changing.")}</small>
              </label>
            </> : <>
              <label>
                <span>{tr("接口地址", "Address")}</span>
                <input type="url" required maxLength={2048} value={searchModelEndpoint} disabled={locked} placeholder="https://example.com/v1/chat/completions"
                  onChange={event => setSearchModelEndpoint(event.currentTarget.value)} autoComplete="url" />
                <small>{tr("OpenAI 兼容的 Chat Completions 完整地址，只支持公网 HTTPS。", "The full OpenAI-compatible Chat Completions address; public HTTPS only.")}</small>
              </label>
              <label>
                <span>{tr("模型名", "Model name")}</span>
                <input type="text" required maxLength={200} value={searchModel} disabled={locked}
                  onChange={event => setSearchModel(event.currentTarget.value)} autoComplete="off" spellCheck={false} />
              </label>
              <label>
                <span>{tr("密钥", "Key")}</span>
                <input type="password" maxLength={4096} value={searchModelKey} disabled={locked}
                  onChange={event => setSearchModelKey(event.currentTarget.value)} autoComplete="new-password"
                  placeholder={settings?.hasSavedSearchModelKey ? tr("已保存，留空就不改", "Saved; leave blank to keep it") : ""} />
                <small>{tr("模型给出的摘要和来源会标明是模型说的：Xueness 无法确认它真的上网查过。", "Its summaries and sources are marked as the model's own words: Xueness cannot confirm that it really went online.")}</small>
              </label>
            </>}
            <details className="xn-network-settings__more" open={more} onToggle={event => setMore(event.currentTarget.open)}><summary>{tr("更多：图片搜索、VPN 解析", "More: image search, VPN resolving")}</summary>
              <div className="xn-fields">
                <label>
                  <span>{tr("图片搜索地址（可选）", "Image search address (optional)")}</span>
                  <input type="url" maxLength={2048} value={imageSearchEndpoint} disabled={locked}
                    onChange={event => setImageSearchEndpoint(event.currentTarget.value)} autoComplete="url" />
                  <small>{tr("用 Brave 兼容的服务和上面单独保存的 Brave 密钥；Tavily 的密钥不会发过去。", "Uses a Brave-compatible service and the Brave key saved separately; Tavily keys are never sent there.")}</small>
                </label>
                {searchMode === "model" && serviceKey}
                <label>
                  <span>{tr("VPN 环境的域名解析地址（可选）", "Resolver for VPN setups (optional)")}</span>
                  <input type="url" maxLength={2048} value={dohEndpoint} disabled={locked}
                    onChange={event => setDohEndpoint(event.currentTarget.value)} placeholder="https://cloudflare-dns.com/dns-query" />
                  <small>{tr("用 FakeIP 代理时不填也能用，网址由代理去连。填了以后，系统 DNS 全部返回 198.18.x.x 时会改用它查真实地址。要填公开、支持 application/dns-json 的服务。", "With a FakeIP proxy it works without this, the proxy connects. If set, it looks up the real address whenever every system DNS answer is 198.18.x.x. It must be public and support application/dns-json.")}</small>
                </label>
              </div>
            </details>
            <div className="xn-fields__actions">
              <button type="submit" disabled={locked || loading || !unsavedSelection} aria-busy={saving}>{saving ? tr("正在保存…", "Saving…") : tr("保存", "Save")}</button>
              {searchMode === "service" && selectedService?.hasSavedSearchKey && <button type="button" data-quiet="" disabled={locked || unsavedSelection} onClick={() => void clearKey()}>{tr("删除密钥", "Remove key")}</button>}
              {searchMode === "model" && settings?.hasSavedSearchModelKey && <button type="button" data-quiet="" disabled={locked} onClick={() => void clearModelKey()}>{tr("删除密钥", "Remove key")}</button>}
              {notice && <span className="xn-network-settings__notice" role="status">{notice}</span>}
            </div>
          </div>
          <div className="xn-try xn-network-settings__try">
            <div className="xn-network-settings__buttons">
              <button type="button" disabled={locked || diagnostic !== null || unsavedSelection || !searchReady} aria-busy={diagnostic === "search"} onClick={() => runDiagnostic("search")}>
                {diagnostic === "search" ? tr("正在搜索…", "Searching…") : tr("试搜一次", "Try one search")}</button>
              <button type="button" disabled={locked || diagnostic !== null || unsavedSelection} aria-busy={diagnostic === "dns"} onClick={() => runDiagnostic("dns")}>
                {diagnostic === "dns" ? tr("正在检查…", "Checking…") : tr("检查域名解析", "Check DNS")}</button>
            </div>
            {result ? <p role={result.ok ? "status" : "alert"} data-ok={result.ok}>{result.ok ? result.message : result.user_reason || result.error}
              {result.ok && <> · {result.operation === "dns" && <>{result.host}{result.dnsSource !== "proxy" && <> · {result.addressCount} {tr("个公网地址", "public address(es)")}</>} · </>}{result.dnsSource === "configured_doh" ? "DoH" : result.dnsSource === "proxy" ? tr("由代理连接（FakeIP）", "connected by the proxy (FakeIP)") : tr("系统 DNS", "system DNS")}{result.sourceType === "search_model" && ` · ${tr("没法确认它真的联网", "web access unverified")}`}</>}</p>
              : <p>{unsavedSelection ? tr("先保存，再试。", "Save first, then try.") : !searchReady ? tr("填好密钥才能试搜。", "Add a key to try a search.") : tr("试搜会发出一次真实的搜索，可能按服务商规则计费。", "This sends one real search; the provider may charge for it.")}</p>}
          </div>
        </form>
      </>}
    </>}
    <ConfirmActionDialog
      open={confirmSearchDiagnostic}
      title={tr("发送测试搜索", "Send test search")}
      description={searchMode === "model"
        ? tr("这会向独立搜索模型发送一次测试请求；服务商可能按其规则计费。模型联网能力不会因此得到验证。继续？",
          "This sends one test request to the separate search model; the provider may charge according to its plan. It does not verify web access. Continue?")
        : tr("这会向所选搜索服务发送一次测试搜索请求；服务商可能按其规则计费。继续？",
          "This sends one test search to the selected service; the provider may charge according to its plan. Continue?")}
      confirmLabel={tr("继续", "Continue")}
      cancelLabel={tr("取消", "Cancel")}
      busy={diagnostic !== null}
      onCancel={() => setConfirmSearchDiagnostic(false)}
      onConfirm={() => { setConfirmSearchDiagnostic(false); void executeDiagnostic("search"); }}
    />
  </section>;
}

export default NetworkSettings;
