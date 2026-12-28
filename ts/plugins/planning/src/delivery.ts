/** Immutable delivery requirements and checks of actual bounded file content. */
import { existsSync } from "node:fs";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { isDict, isPyIntValue, pyEquals, pyLen, pyStr, pyStrip, pyTruthy, PyValueError } from "@xueness/contracts";
import { currentTurnToolIds } from "@xueness/agent";
import { currentRequestId, deliveryLapsed, markDelivered, markDelivery, readRegularBeneath, releaseDelivery, SEEDED_LABEL, type Session } from "@xueness/sessions";
import { findMarker, isDescription, missingHeadings } from "./delivery-content.ts";
import { explicitOutputPaths } from "./delivery-intent.ts";
export { explicitOutputPaths, requestsFileOutput } from "./delivery-intent.ts";
export type Row = Record<string, unknown>;
export const MAX_DELIVERY_ITEMS = 40, MAX_DELIVERY_BYTES = 2_000_000;
export const OFFICE_SUFFIXES = new Set([".docx", ".pptx", ".xlsx", ".pdf"]);
export interface DeliveryRequirement extends Row {
  id: string; label: string; path: string | null;
  /** Exact strings the file must hold (see delivery-content.ts). */
  contains: string[]; min_links: number;
  /** Section titles the document must have. */
  headings?: string[];
  /** Descriptions no string search can judge; reported, never counted as met or missing. */
  unchecked?: string[];
}
const textList = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 100 && value.every((s) => typeof s === "string" && !!pyStrip(s) && pyLen(s) <= 300);
/** Source links belong into texts people read. Asked of a code file, a model writes some address into a comment to pass its own check. */
const CODE_FILE = /\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|lua|sh|bash|ps1|bat|sql|s?css|less|json|ya?ml|toml|ini|svg|vue|svelte)$/iu;
export function normalizeDelivery(items: unknown): DeliveryRequirement[] {
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_DELIVERY_ITEMS) throw new PyValueError("delivery requirements must contain 1..40 items");
  const out: DeliveryRequirement[] = [], ids = new Set<string>();
  for (const item of items) {
    if (!isDict(item)) throw new PyValueError("invalid delivery requirement");
    const { id, label } = item, path = item.path ?? null, markers = Object.hasOwn(item, "contains") ? item.contains : [], links = Object.hasOwn(item, "min_links") ? item.min_links : 0;
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || ids.has(id)) throw new PyValueError("invalid or duplicate delivery id");
    if (typeof label !== "string" || !pyStrip(label) || pyLen(label) > 500) throw new PyValueError("invalid delivery label");
    if (path !== null && (typeof path !== "string" || !pyStrip(path) || pyLen(path) > 4096)) throw new PyValueError("invalid delivery path");
    if (!Array.isArray(markers) || markers.length > 100 || markers.some((s) => typeof s !== "string" || !pyStrip(s) || pyLen(s) > 300)) throw new PyValueError("invalid delivery markers");
    if (!isPyIntValue(links) || Number(links) < 0 || Number(links) > 100) throw new PyValueError("invalid minimum source links");
    const headings = item.headings ?? [], unchecked = item.unchecked ?? [];
    if (!textList(headings)) throw new PyValueError("invalid delivery headings");
    if (!textList(unchecked)) throw new PyValueError("invalid unchecked delivery notes");
    if (path === null && !markers.length && !headings.length && !Number(links)) throw new PyValueError("delivery must specify a path, at least one required content marker, or min_links >= 1");
    ids.add(id); out.push({ id, label: pyStrip(label), path, contains: (markers as string[]).map(pyStrip), min_links: path !== null && CODE_FILE.test(path) ? 0 : Number(links),
      ...headings.length ? { headings: headings.map(pyStrip) } : {}, ...unchecked.length ? { unchecked: unchecked.map(pyStrip) } : {} });
  }
  return out;
}
/** The host reads the workspace only. A file somewhere else could never pass, however well it was saved. */
function withinWorkspace(root: unknown, path: string): boolean {
  if (path.startsWith("~")) return false;
  if (typeof root !== "string" || !root) return true;
  const at = relative(resolve(root), resolve(root, path));
  return !!at && !isAbsolute(at) && at !== ".." && !at.startsWith("../") && !at.startsWith("..\\");
}
export function seedDelivery(session: Row): void {
  if (pyTruthy(session.delivery_seeded)) return;
  session.delivery_seeded = true;
  const task = Object.hasOwn(session, "task") ? session.task : "";
  if (typeof task !== "string") return;
  const paths = explicitOutputPaths(task).filter((path) => withinWorkspace(session.root, path));
  if (!Object.hasOwn(session, "delivery_requirements")) session.delivery_requirements = [];
  const current = session.delivery_requirements;
  if (!Array.isArray(current)) return;
  const ids = new Set(current.filter(isDict).map((item) => item.id).filter((id) => typeof id === "string")), seeded: string[] = []; let next = 1;
  for (const path of paths) {
    if (current.length >= MAX_DELIVERY_ITEMS) break;
    if (current.some((item) => isDict(item) && item.path === path)) continue;
    while (ids.has(`output_${next}`)) next++;
    const id = `output_${next++}`; ids.add(id); seeded.push(id);
    current.push({ id, label: SEEDED_LABEL + path, path, contains: [], min_links: 0 });
  }
  if (seeded.length) markDelivery(session, seeded, "task");
}
/** A description the model put into `contains` moves to `unchecked`; an item left with nothing to check is refused by the rules above. */
function withoutDescriptions(items: unknown): unknown {
  if (!Array.isArray(items)) return items;
  return items.map((item) => {
    if (!isDict(item) || !Array.isArray(item.contains)) return item;
    const prose = item.contains.filter((marker) => typeof marker === "string" && isDescription(marker));
    return prose.length ? { ...item, contains: item.contains.filter((marker) => !prose.includes(marker)), unchecked: [...Array.isArray(item.unchecked) ? item.unchecked : [], ...prose] } : item;
  });
}
export function planDelivery(session: Row | null, items: unknown): DeliveryRequirement[] {
  if (!session) throw new PyValueError("delivery plan needs a session");
  const incoming = normalizeDelivery(withoutDescriptions(items)), current = new Map((pyTruthy(session.delivery_requirements) ? normalizeDelivery(session.delivery_requirements) : []).map((item) => [item.id, item]));
  for (const item of incoming) { const old = current.get(item.id); if (old && !pyEquals(old, item)) throw new PyValueError("existing delivery requirement cannot be rewritten by the model"); current.set(item.id, item); }
  if (current.size > MAX_DELIVERY_ITEMS) throw new PyValueError("too many delivery requirements");
  session.delivery_requirements = [...current.values()]; markDelivery(session, incoming.map((item) => item.id), currentRequestId(session));
  return session.delivery_requirements as DeliveryRequirement[];
}
function hasHostname(candidate: string): boolean {
  const authority = candidate.replace(/^https?:\/\//, "").split(/[/?#]/, 1)[0]!;
  const at = authority.lastIndexOf("@");
  if (at > 0 && authority.slice(0, at) !== ":") return false;
  const host = authority.slice(at + 1);
  if (host.startsWith("[")) {
    const end = host.indexOf("]"), ip = host.slice(1, end);
    if (end < 0) return false;
    if (/^v[0-9a-f]+\..+/i.test(ip)) return true;
    try { return new URL(`http://[${ip}]/`).hostname.startsWith("["); } catch { return false; }
  }
  return !!host.split(":", 1)[0] && !/[\[\]]/.test(host);
}
export function deliveryLinkCount(text: string): number {
  return new Set([...text.matchAll(/https?:\/\/[^\s<>\[\]）)]+/g)].map((match) => match[0]).filter((candidate) => hasHostname(candidate.replace(/[.,;，。]+$/, "")))).size;
}
export interface DeliveryCheckOptions {
  enabled(id: string): boolean;
  canRead(path: string): boolean | Promise<boolean>;
  /** Supplied only by the enabled Office plugin; no parser may bypass its state. */
  officeText?: (raw: Buffer, suffix: string) => string | Promise<string>;
  /** Additional host-authorized output directories (such as session visualizations). */
  hostRoots?: readonly string[];
}
const activeDeliveryOptions = new WeakMap<Row, () => DeliveryCheckOptions>();
export function bindSessionDeliveryOptions(session: Row, provider: () => DeliveryCheckOptions): void { activeDeliveryOptions.set(session, provider); }
export function unbindSessionDeliveryOptions(session: Row): void { activeDeliveryOptions.delete(session); }
export function sessionDeliveryOptions(session: Row): DeliveryCheckOptions | null { return activeDeliveryOptions.get(session)?.() ?? null; }
/** `lapsed` collects requirements that no longer count: undone, or met before and removed since (see delivery-marks.ts). */
export async function checkDelivery(root: string, session: Row, summary: string, options: DeliveryCheckOptions, lapsed: string[] = []): Promise<Row> {
  const raw = session.delivery_requirements;
  if (!pyTruthy(raw)) return { status: "not_assessed", items: [], reason: "未登记交付清单，尚未检查任务内容是否齐全。" };
  let requirements: DeliveryRequirement[];
  try { requirements = normalizeDelivery(raw); } catch { return { status: "failed", items: [], reason: "交付清单无效，请由用户修正。" }; }
  const checked: Row[] = [], worked = currentTurnToolIds(session as Session).length > 0;
  for (const item of requirements) {
    let text = summary || "", gone = false; const missing: string[] = [], unchecked = [...item.unchecked ?? []], suffix = item.path === null ? "" : extname(item.path).toLowerCase();
    if (item.path !== null) {
      // One reason, the one that applies: a model told five possible causes tries the wrong ones.
      let why = "所需插件未启用，没有检查";
      try {
        const office = OFFICE_SUFFIXES.has(suffix);
        if (!options.enabled("files") || office && (!options.enabled("office") || !options.officeText)) throw new Error("plugin disabled or unavailable");
        if (!options.enabled("planning") || !options.enabled("files") || office && !options.enabled("office")) throw new Error("read refused");
        let read: ReturnType<typeof readRegularBeneath> = null;
        why = "文件还没有创建";
        for (const base of [root, ...(options.hostRoots ?? [])]) {
          const candidate = resolve(base, item.path), path = relative(resolve(base), candidate);
          if (!path || isAbsolute(path) || path === ".." || path.startsWith("../") || path.startsWith("..\\")) continue;
          if (!await options.canRead(base === root ? item.path : candidate)) { why = "没有读取这个文件的权限"; continue; }
          gone = !existsSync(candidate); if (!gone) why = "文件不可读取";
          read = readRegularBeneath(base, process.platform === "win32" ? path.replace(/\\/g, "/") : path, MAX_DELIVERY_BYTES + 1);
          if (read) break;
        }
        if (!read) throw new Error("unreadable delivery file");
        why = "文件超过 2 MB，没有检查内容";
        if (read.size > MAX_DELIVERY_BYTES || read.raw.length > MAX_DELIVERY_BYTES) throw new Error("unreadable delivery file");
        why = office ? "无法读出文档里的文字" : "不是 UTF-8 文本，无法检查内容";
        text = office ? await options.officeText!(read.raw, suffix) : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(read.raw);
      } catch { missing.push(why); text = ""; }
      if (!missing.length && /\.json$/i.test(item.path)) {
        try { JSON.parse(text.replace(/^\ufeff/, "")); } catch { missing.push("JSON 文件语法无效或内容为空"); }
      }
      if (!missing.length && !pyStrip(text.replace(/^\ufeff+/, "")) && /报告|资料|research|report/i.test(pyStr(session.task ?? "") + " " + item.label)) missing.push("报告文件为空");
    }
    for (const marker of item.contains) {
      const state = findMarker(text, marker, suffix);
      if (state === "comment") missing.push("只在注释里出现，不算完成：" + marker);
      // Lists from before the split may still hold descriptions; not finding one word for word proves nothing.
      else if (state === "missing") (isDescription(marker) ? unchecked : missing).push(isDescription(marker) ? marker : "缺少内容：" + marker);
    }
    for (const title of missingHeadings(text, item.headings ?? [], suffix)) missing.push("缺少章节：" + title);
    const count = deliveryLinkCount(text); if (count < item.min_links) missing.push(`来源链接不足：${count}/${item.min_links}`);
    if (missing.length && deliveryLapsed(session, item, gone, worked)) { lapsed.push(item.id); continue; }
    checked.push({ ...item, passed: !missing.length, missing, link_count: count, ...unchecked.length ? { unchecked } : {} });
  }
  if (!checked.length) return { status: "not_assessed", items: [], reason: "之前交付的文件后来被撤销、删除或移走了，不再检查。" };
  return { status: checked.every((item) => item.passed) ? "passed" : "failed", items: checked, scope: "文件存在、JSON语法、文本必需条目和链接数量；不证明完整程序行为、来源真实性或链接可达。" };
}
/** The check at the end of a turn: what was met is remembered, and what lapsed leaves the list for good. */
export async function finishDelivery(root: string, session: Row, summary: string, options: DeliveryCheckOptions): Promise<Row> {
  const lapsed: string[] = [], check = await checkDelivery(root, session, summary, options, lapsed);
  releaseDelivery(session, lapsed);
  markDelivered(session, (check.items as Row[]).filter((item) => item.passed === true).map((item) => item.id));
  return check;
}
