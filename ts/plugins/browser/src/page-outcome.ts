/**
 * Whether an opened page counts as working. A browser shows a 404 page or a page whose script
 * crashed as readily as a good one, so "it loaded" and "there is a screenshot" prove nothing.
 *
 * Opening a page fails when the server refused it (HTTP 400 and up). On this computer, where the
 * page is what is being built, it also fails on an uncaught error or a script or style that did
 * not load; public sites throw such errors all the time, so there they are only reported.
 */
import { pySlice } from "@xueness/contracts";
import { isLocalhostName } from "./url.ts";

type Row = Record<string, unknown>;
const OPENS: ReadonlySet<string> = new Set(["navigate", "navigate_back", "navigate_forward", "reload"]);
const row = (value: unknown): Row | null => value && typeof value === "object" && !Array.isArray(value) ? value as Row : null;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown, max: number): string => typeof value === "string" ? pySlice(value, max) : "";

export interface PageOutcome { status: number | null; redirectedFrom?: string; problems: string[]; passed: boolean }

export function pageOutcome(result: Row): PageOutcome | null {
  const seen = row(row(result.telemetry)?.document);
  if (!seen) return null;
  const status = Number.isInteger(seen.status) && Number(seen.status) > 0 ? Number(seen.status) : null, from = text(list(seen.redirects)[0], 300), problems: string[] = [];
  const more = (count: unknown, shown: number): string => Number(count) > shown ? ` (and ${Number(count) - shown} more)` : "";
  if (status !== null && status >= 400) problems.push(`HTTP ${status}${seen.statusText ? " " + text(seen.statusText, 80) : ""}`);
  const errors = list(seen.errors).slice(0, 3).map((item) => text(item, 200)), failed = list(seen.failed).map(row).filter((item) => item !== null).slice(0, 3);
  if (errors.length) problems.push(`uncaught page error: ${errors.join(" | ")}${more(seen.errorCount, errors.length)}`);
  if (failed.length) problems.push(`did not load: ${failed.map((item) => `${text(item.type, 20)} ${text(item.url, 200)} (${Number(item.status) ? "HTTP " + String(item.status) : text(item.reason, 80) || "failed"})`).join(", ")}${more(seen.failedCount, failed.length)}`);
  return { status, ...(from ? { redirectedFrom: from } : {}), problems, passed: !problems.length };
}

const local = (url: unknown): boolean => { try { return isLocalhostName(new URL(String(url)).hostname); } catch { return false; } };

/** Adds the outcome to a tool result and turns an opened page that does not work into a failure; its content stays readable. */
export function judgePage(action: string, result: Row): Row {
  const page = result.ok === true ? pageOutcome(result) : null;
  if (!page) return result;
  const facts: Row = { ...result, status: page.status, page };
  if (!OPENS.has(action) || !((page.status ?? 0) >= 400 || local(result.url) && !page.passed)) return facts;
  return { ...facts, ok: false, pageFailure: true, error: (page.status ?? 0) >= 400 ? page.problems[0]! : `the page opened with errors: ${page.problems.join("; ")}` };
}

/** The lines every page result carries. On a page the model knows (`same`) only what is wrong with it is said again. */
export function outcomeLines(result: Row, same = false): string[] {
  const page = row(result.page) as unknown as PageOutcome | null;
  if (!page || same && page.passed) return [];
  return [`HTTP: ${page.status ?? "unknown"}${page.redirectedFrom ? ` (redirected from ${page.redirectedFrom})` : ""}`,
    page.passed ? `Page check: no HTTP error, uncaught error or missing script so far; what the page shows is still yours to check.` : `Page check: FAILED - ${page.problems.join("; ")}`];
}
