/**
 * Trusted marketplace catalog and install (`bundled_plugins/extensions/marketplace.py`).
 *
 * With no `XUENESS_MARKETPLACE_URL`, the catalog is the official downloadable
 * plugins (`OFFICIAL_ROWS`); the four built-in adapters are never listed. A URL is fetched only
 * through the injected `fetchUrl` (the network plugin's public-HTTPS fetch).
 * Install writes the manifest disabled and never imports it.
 */
import { isDict, pyJsonLoads, pyStr, pyTypeName, PyAttributeError, PyValueError } from "@xueness/contracts";
import { isPyKeyError, isPyOSError, isPyValueError } from "@xueness/sessions";
import { uninstallPackage } from "./components.ts";
import { digest, installAll, loadManifests, validateDataManifest, type InstallResult } from "./sdk.ts";
import { validateManifestDocument, type ExtensionsReply } from "./validate.ts";
import { optionalArtifactByPackage, optionalInstalledArtifact, optionalLatestByPackage } from "@xueness/kernel";

/** Python `NetworkError`: marketplace does not turn this into a 400. */
export class NetworkError extends Error {
  override name = "NetworkError";
}

export interface FetchUrlResult {
  output: string;
  truncated: boolean;
}

/** Bundled package snapshots for optional integrations. */
export const MAGPIE_PACKAGE_ID = "xueness-magpie";
export const MONITOR_PACKAGE_ID = "xueness-model-monitor";
export const TAVERN_PACKAGE_ID = "xueness-tavern";
export const COLAB_PACKAGE_ID = "xueness-colab";
export const COMFYUI_PACKAGE_ID = "xueness-comfyui";
export const GEODESIC_PACKAGE_ID = "xueness-geodesic";
export const ENSEMBLE_PACKAGE_ID = "xueness-ensemble";
export const MAGPIE_MARKET_MANIFEST = { id: MAGPIE_PACKAGE_ID, version: "1.0.0", apiVersion: 1, builtin: "magpie", capabilities: [] as string[], enabled: false };
export const MONITOR_MARKET_MANIFEST = { id: MONITOR_PACKAGE_ID, version: "1.0.0", apiVersion: 1, builtin: "model_monitor", capabilities: [] as string[], enabled: false };
export const TAVERN_MARKET_MANIFEST = { id: TAVERN_PACKAGE_ID, version: "1.0.0", apiVersion: 1, builtin: "tavern", capabilities: [] as string[], enabled: false };
export const COLAB_MARKET_MANIFEST = { id: COLAB_PACKAGE_ID, version: "1.0.0", apiVersion: 1, builtin: "colab", capabilities: [] as string[], enabled: false };
export const COMFYUI_MARKET_MANIFEST = { id: COMFYUI_PACKAGE_ID, version: "1.0.0", apiVersion: 1, builtin: "comfyui", capabilities: [] as string[], enabled: false };
export const GEODESIC_MARKET_MANIFEST = { id: GEODESIC_PACKAGE_ID, version: "1.0.0", apiVersion: 1, builtin: "geodesic", capabilities: [] as string[], enabled: false };
export const ENSEMBLE_MARKET_MANIFEST = { id: ENSEMBLE_PACKAGE_ID, version: "1.0.0", apiVersion: 1, builtin: "ensemble", capabilities: [] as string[], enabled: false };

/** The official downloadable plugins, in the order the catalog lists them. */
const OFFICIAL_ROWS = [
  { manifest: MAGPIE_MARKET_MANIFEST, name: "Magpie 模型网关", description: "可选安装。原版 magpie 本机网关：统一管理 API 密钥、订阅登录账号与路由组，查看额度与用量，并在会话中使用它的模型；按平台下载，压缩包约 55 MB，解压安装约 100–140 MB。安装后还需在插件管理中启用。" },
  { manifest: MONITOR_MARKET_MANIFEST, name: "返回模型监测", description: "可选安装。随会话显示请求型号与上游返回型号，判断一致或不同；不自动发送额外请求。" },
  { manifest: TAVERN_MARKET_MANIFEST, name: "酒馆", description: "可选安装。SillyTavern 兼容的角色卡、世界书、预设与人设，在酒馆面板中进行角色扮演对话；安装后还需在插件管理中启用。" },
  { manifest: COLAB_MARKET_MANIFEST, name: "Google Colab 模型部署", description: "可选安装。直接连接 Google Colab（不需要 Colab CLI）：Agent 可创建 GPU/TPU 运行时、运行代码、传文件，按 GPU 档位排序推荐模型并一键部署 Ollama / vLLM / llama-server / Strata，经本机回环 SSH 隧道在会话中使用这些模型；需要本机已安装 ssh。使用 Colab 内部接口，Google 可能随时更改。安装后还需在插件管理中启用。" },
  { manifest: COMFYUI_MARKET_MANIFEST, name: "ComfyUI 画室", description: "可选安装。在自己的电脑上画图、做视频：用一句话说想要什么，由文本模型写提示词、选工作流、连节点，再交给本机的 ComfyUI 生成。可以接已经装好的 ComfyUI，也可以在引导下安装官方版本；模型文件另外下载，常用的一套约 12 GB 起，建议有独立显卡。安装后还需在插件管理中启用。" },
  { manifest: GEODESIC_MARKET_MANIFEST, name: "测地线", description: "可选安装。说一句想做的事，它就在你眼前的窗口里替你点、按、输入，浏览器里也行；付款、发送、删除、登录之前一定先问你，密码由你自己输。需要桌面版和「OS Computer Use」插件。安装后还需在插件管理中启用。" },
  { manifest: ENSEMBLE_MARKET_MANIFEST, name: "系综", description: "可选安装。自己的一组机器人，每个管一件事，各有说明、记忆、技能和定时任务；能做什么由你定，要你点头的都会停下来等你。对话就是普通的 Xueness 对话。安装后还需在插件管理中启用。" },
];

const CORE_PACKAGES = new Set(["xueness-skills", "xueness-hooks", "xueness-mcp", "xueness-subagents"]);

export interface MarketplaceOptions {
  env?: NodeJS.ProcessEnv;
  fetchUrl?: (url: string) => FetchUrlResult;
}

function packageRow(stateDir: string, id: string, name: string, description: string, manifest: Record<string, unknown>): Record<string, unknown> {
  // The version is the newest trusted package's (this build's pin or the signed index), so a newer download is listed (and recorded) as that version.
  return { id, name, description, manifest: { ...structuredClone(manifest), version: optionalLatestByPackage(stateDir, id)?.version ?? optionalArtifactByPackage(id)?.version ?? manifest.version }, source: "GitHub" };
}

function remoteItems(url: string, fetchUrl: MarketplaceOptions["fetchUrl"]): unknown {
  // The host passes the network plugin's public-HTTPS fetch. A missing fetcher
  // is a NetworkError, which marketplace does not turn into a 400.
  if (!fetchUrl) throw new NetworkError("marketplace fetch unavailable");
  const raw = fetchUrl(url);
  if (!raw || typeof raw.output !== "string") throw new PyAttributeError(`'${pyTypeName(raw)}' object has no attribute 'get'`);
  if (raw.truncated) throw new PyValueError("marketplace catalog too large");
  const parsed = pyJsonLoads(raw.output, { lossless: true });
  if (!isDict(parsed)) throw new PyAttributeError(`'${pyTypeName(parsed)}' object has no attribute 'get'`);
  return parsed.items;
}

function loadRows(stateDir: string, url: string, fetchUrl: MarketplaceOptions["fetchUrl"]): unknown[] {
  const rows = url ? remoteItems(url, fetchUrl) : [];
  if (!Array.isArray(rows) || rows.length > 100) throw new PyValueError("invalid marketplace catalog");
  // A remote listing can neither replace the built-in adapters nor stand in for an official package.
  const official = new Set(OFFICIAL_ROWS.map((row) => row.manifest.id));
  const kept = rows.filter((row) => !isDict(row) || !CORE_PACKAGES.has(String(row.id)) && !official.has(String(row.id)));
  for (const row of OFFICIAL_ROWS) kept.push(packageRow(stateDir, row.manifest.id, row.name, row.description, row.manifest));
  return kept;
}

/** `marketplace.catalog`. Throws `PyValueError` on a bad listing and `NetworkError` when fetch is missing. */
export function marketplaceCatalog(stateDir: string, options: MarketplaceOptions = {}): Record<string, unknown>[] {
  const env = options.env ?? process.env;
  const url = env.XUENESS_MARKETPLACE_URL ?? "";
  const rows = loadRows(stateDir, url, options.fetchUrl);
  const installed = new Map(loadManifests(stateDir).map((item) => [item.id, item]));
  const output: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const ids = new Set<unknown>(rows.filter(isDict).map((row) => row.id));
  for (const row of rows) {
    if (!isDict(row)) throw new PyValueError("invalid marketplace item");
    const [manifest, errors] = validateDataManifest(row.manifest);
    if (errors.length || !manifest || row.id !== manifest.id || seen.has(manifest.id)) throw new PyValueError("invalid marketplace manifest");
    // Remote marketplace manifests must satisfy the full manifest/component contract (no executable fields or unvalidated hooks).
    if (optionalArtifactByPackage(manifest.id) === null) {
      const [docErrors] = validateManifestDocument(row.manifest, ids);
      if (docErrors.length) throw new PyValueError("invalid marketplace manifest");
    }
    seen.add(manifest.id);
    const itemDigest = digest(row.manifest);
    const declared = Object.hasOwn(row, "sha256") ? row.sha256 : itemDigest;
    if (declared !== itemDigest) throw new PyValueError("marketplace digest mismatch");
    const current = installed.get(manifest.id);
    // Official downloadable plugins are exactly the packages the kernel trusts; nothing else may claim that delivery.
    const reserved = optionalArtifactByPackage(manifest.id) !== null;
    const latest = reserved ? optionalLatestByPackage(stateDir, manifest.id) : null;
    const payload = reserved ? optionalInstalledArtifact(stateDir, manifest.builtin) : null;
    // Recorded as installed but no trusted package is intact (say, the version an older application pinned before
    // the index that lists it arrived): it is offered as an update, which downloads the newest package again.
    const repair = reserved && current !== undefined && payload === null;
    output.push({
      id: manifest.id,
      name: pyStr(row.name ?? manifest.id).slice(0, 120),
      description: pyStr(row.description ?? "").slice(0, 500),
      version: manifest.version,
      sha256: latest?.sha256 ?? itemDigest,
      installedVersion: reserved ? (payload?.version ?? (repair ? String(current!.version) : null)) : current ? current.version : null,
      manifest: row.manifest,
      source: reserved ? (row.source ?? null) : (url || "bundled"),
      ...(reserved ? { delivery: "official", downloadBytes: latest?.bytes ?? 0, ...(repair ? { needsRepair: true } : {}) } : {}),
    });
  }
  return output;
}

function versionParts(value: string): number[] {
  return value.split(".").map((part) => {
    if (!/^\d+$/.test(part)) throw new PyValueError("invalid version");
    return Number(part);
  });
}

export function versionAtMost(left: string, right: string): boolean {
  const a = versionParts(left);
  const b = versionParts(right);
  const count = Math.min(a.length, b.length);
  for (let index = 0; index < count; index += 1) if (a[index] !== b[index]) return a[index]! < b[index]!;
  return a.length <= b.length;
}

/** `marketplace.install`. The written manifest is forced `enabled: false`. */
export function installPackage(stateDir: string, id: string, expected: unknown, update: boolean, options: MarketplaceOptions = {}): InstallResult {
  if (optionalArtifactByPackage(id) !== null) throw new PyValueError("official plugins must be downloaded and verified before installation");
  const item = marketplaceCatalog(stateDir, options).find((row) => row.id === id);
  if (!item || expected !== item.sha256) throw new PyValueError("catalog changed; review the package again");
  const installed = item.installedVersion;
  if (Boolean(installed) !== update) throw new PyValueError("use update for an installed package");
  if (update && versionAtMost(String(item.version), String(installed))) throw new PyValueError("no newer version available");
  const manifest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(item.manifest as Record<string, unknown>)) if (key !== "enabled") manifest[key] = value;
  manifest.enabled = false;
  const result = installAll(stateDir, [manifest]);
  if (!result.ok) throw new PyValueError("manifest installation failed");
  return result;
}

const caught = (error: unknown): boolean => isPyValueError(error) || isPyOSError(error) || isPyKeyError(error);

/** Marketplace routes. Unknown paths under the prefix are 405, not "not mine". */
export function dispatchMarketplace(method: string, parts: readonly string[], data: unknown, stateDir: string, options: MarketplaceOptions = {}): ExtensionsReply | null {
  if (parts[0] !== "api" || parts[1] !== "plugins" || parts[2] !== "marketplace") return null;
  try {
    if (parts.length === 3 && method === "GET") return [200, { marketplace: marketplaceCatalog(stateDir, options) }];
    if (parts.length === 5 && method === "POST" && parts[4] === "uninstall") {
      const result = uninstallPackage(stateDir, parts[3] ?? "");
      if (!result.ok) return [400, { error: result.error ?? "uninstall failed" }];
      return [200, { ...result, marketplace: marketplaceCatalog(stateDir, options) }];
    }
    if (parts.length === 5 && method === "POST" && (parts[4] === "install" || parts[4] === "update")) {
      if (!isDict(data)) throw new PyAttributeError(`'${pyTypeName(data)}' object has no attribute 'get'`);
      const result = installPackage(stateDir, parts[3] ?? "", data.sha256, parts[4] === "update", options);
      return [200, { ...result, marketplace: marketplaceCatalog(stateDir, options) }];
    }
    return [405, { error: "method not allowed" }];
  } catch (error) {
    if (caught(error)) return [400, { error: "marketplace validation or installation failed" }];
    throw error;
  }
}
