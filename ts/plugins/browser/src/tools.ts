/**
 * The model's 25 browser tools over the shared multi-tab browser worker.
 * Every call is approved on its exact JSON subject (`exec` gate); page
 * evaluation remains off unless explicitly enabled in Browser settings.
 * Elements use aria refs (`e12`) or coordinates/selectors; mutating actions
 * wait for settled state (or open JS dialogs) and return what the page shows then.
 */
import { pySlice } from "@xueness/contracts";
import { failure, type ToolDefinition, type ToolEnv, type ToolResult } from "@xueness/engine-tools";
import { BATCH_DESCRIPTION, BATCH_TOOL, batchSchema, checkBatch } from "./batch.ts";
import { readBrowserPolicy } from "./policy.ts";
import { OwnTabs } from "./own-tabs.ts";
import { bindAgentTabSession } from "./tabs-state.ts";
import {
  ACTIONS,
  CHANGES,
  MUTATING,
  WORKER_ACTION,
  browserSubject,
  checkArguments,
  checkUploadPaths,
  schemaOf,
  toolDescription,
  type BrowserAction,
} from "./schemas.ts";
import { MAX_SCREENSHOT_PNG, NOTICE, b64Valid, doneLine, modelText, shapeResult } from "./format.ts";
import { judgePage, outcomeLines } from "./page-outcome.ts";
import { ShownPages } from "./shown-pages.ts";
import type { BrowserDriver } from "./worker.ts";

type Row = Record<string, unknown>;

export {
  ACTIONS,
  CHANGES,
  MAX_SCREENSHOT_PNG,
  MUTATING,
  NOTICE,
  WORKER_ACTION,
  b64Valid,
  browserSubject,
  checkArguments,
  checkUploadPaths,
  modelText,
  schemaOf,
  shapeResult,
  toolDescription,
  type BrowserAction,
};

const text = (value: unknown, max: number): string => (typeof value === "string" ? pySlice(value, max) : "");

/** Builds the worker JSON command for one tool call (`element` is approval-only UI text). */
export function workerCommand(action: BrowserAction, input: Row): Row {
  const { element: _element, ...rest } = input;
  const command: Row = { ...rest };
  if (action === "find") {
    delete command.text;
    command.query = String(input.text).trim();
  } else if (action === "fill_form") {
    command.fields = (input.fields as Row[]).map((field) => ({
      ref: field.ref,
      type: field.type,
      value: String(field.value),
    }));
  }
  command.action = WORKER_ACTION[action];
  command.source = "model";
  if (CHANGES.has(action)) command.after = "snapshot";
  if (action === "screenshot") command.maxPngBytes = MAX_SCREENSHOT_PNG;
  return command;
}

/** One call. A browser that stopped before it was asked is replaced; one that stopped answering is closed, and the model is told what that means. */
async function ask(start: () => Promise<BrowserDriver>, action: BrowserAction, command: Row): Promise<Row> {
  for (let again = false; ; again = true) {
    try { return await (await start()).call(command); }
    catch (error) {
      if (!again && action === "navigate" && (error as { notSent?: unknown }).notSent === true) continue;
      if (!/^browser worker (?:timed out|stopped|returned)/u.test((error as Error).message)) throw error;
      return { ok: false, error: "the page stopped answering, so the browser was restarted and its open tabs are gone. Open the page again with browser_navigate. If the same page stops answering again, it is stuck (for example in an endless script): say so instead of trying on" };
    }
  }
}

export interface BrowserToolsOptions {
  /** State directory whose persistent policy (`browser-settings.json`) applies. */
  stateDir?: string;
  /** The state directory's worker for this workspace, started on first use. */
  worker(root: string): Promise<BrowserDriver>;
}

/** What went wrong with the element itself: the page as it is now answers that better than another call. */
const LOOK_AGAIN = /covered by another|not visible|ref not found|no element fits|is disabled|is read-only|keeps moving|option not found|does not fit|did not change/u;

/** Exposes all 25 gated `browser_*` tools for the agent loop. */
export function browserTools(options: BrowserToolsOptions): ToolDefinition<Row>[] {
  const pages = new ShownPages(), places = new OwnTabs(options.stateDir);
  const sessionOf = (env: ToolEnv): string => { const held = (env as { sessionId?: unknown }).sessionId; return typeof held === "string" ? held : ""; };
  /** The conversation or sub-agent a call comes from. */
  const ownerOf = (env: ToolEnv): string => sessionOf(env) || String(env.owner ?? "");
  const pageKey = (env: ToolEnv, result: Row): string => `${ownerOf(env)}\u0000${String(result.tabId ?? "")}`;

  /** The tree of a result as the model should read it: whole, or only what changed since this conversation saw the page. */
  function asShown(env: ToolEnv, result: Row, mayShorten: boolean): Row {
    if (typeof result.tree !== "string") return result;
    const { comparedTree, ...page } = result, key = pageKey(env, result), url = String(result.url ?? ""), samePage = mayShorten && pages.knows(key, url);
    const changes = pages.next(key, url, result.tree, mayShorten, typeof comparedTree === "string" ? comparedTree : undefined);
    return { ...page, ...(samePage ? { samePage } : {}), ...(changes ? { shownTree: changes.text } : {}) };
  }
  function bind(env: ToolEnv, result: Row): void {
    const sessionId = sessionOf(env);
    if (!options.stateDir || !sessionId || !(result.ok === true || result.pageFailure === true)) return;
    const opened = Array.isArray(result.openedTabs) ? result.openedTabs as Row[] : [];
    for (const id of [result.tabId, ...opened.map((tab) => tab?.tabId)]) if (typeof id === "string" && id) bindAgentTabSession(options.stateDir, id, sessionId);
  }
  const run = async (env: ToolEnv, action: BrowserAction, input: Row, more: Row = {}): Promise<Row> => {
    const owner = ownerOf(env), send = (as: BrowserAction, command: Row): Promise<Row> => ask(() => options.worker(env.cwd), as, command);
    if (!owner) return shapeResult(action, await send(action, { ...workerCommand(action, input), ...more }));
    const named = input.tabId !== undefined || action === "tabs" && input.op !== "close";
    const tabId = named ? undefined : await places.tabFor(owner, action, (command) => send("tabs", command));
    const result = await send(action, { ...workerCommand(action, input), owner, ...(tabId ? { tabId } : {}), ...more });
    places.note(owner, action, input, result);
    return shapeResult(action, action === "tabs" && Array.isArray(result.tabs) ? { ...result, tabs: places.marked(owner, result.tabs as Row[]) } : result);
  };
  /** The page after something failed on it, for the same answer. */
  async function pageNow(env: ToolEnv, input: Row): Promise<string> {
    const page = await run(env, "snapshot", input.tabId !== undefined ? { tabId: input.tabId } : {}).catch(() => null);
    if (page?.ok !== true) return "";
    asShown(env, page, false);
    return "\n" + modelText("snapshot", {}, page);
  }
  const failed = (result: Row, output: string): ToolResult => ({
    ok: false, output, data: result,
    error: { code: result.pageFailure === true ? "page_failed" : "execution_error", message: typeof result.error === "string" ? result.error : "browser action failed" },
  });

  const single = ACTIONS.map((action): ToolDefinition<Row> => ({
    name: "browser_" + action,
    description: toolDescription(action),
    inputSchema: schemaOf(action),
    gate: "exec",
    mutating: MUTATING.has(action),
    concurrencySafe: false,
    requires: {},
    subject: (input) => browserSubject({ action, ...input }),
    subjectKind: "text",
    async run(input, env): Promise<ToolResult> {
      const policy = options.stateDir ? readBrowserPolicy(options.stateDir) : undefined;
      checkArguments(action, input, policy);
      if (action === "screenshot" && env.modelInput?.image === false && !env.imageReader) {
        return failure(
          "browser_image_unsupported",
          "This model cannot see screenshots. Use browser_snapshot, browser_find or browser_inspect instead. If only a picture can answer, tell the user they can choose an image model in Settings > Helper models & search > Image reading.",
        );
      }
      const commandInput = action === "upload" ? { ...input, paths: checkUploadPaths(input.paths, env.cwd) } : input;
      const result = judgePage(action, await run(env, action, commandInput));
      bind(env, result);
      if (action === "screenshot" && result.ok === true) {
        const url = String(result.imageDataUrl);
        const mimeType = typeof result.mimeType === "string" ? result.mimeType : "image/png";
        const data = url.slice(url.indexOf(",") + 1);
        const placeholder = input.annotate === true ? "Annotated browser screenshot" : "Browser screenshot";
        return {
          ok: true,
          output: `[Attached ${mimeType}: ${placeholder}]\nPage: ${text(result.title, 500)}\nURL: ${text(result.url, 4096)}${outcomeLines(result).map((line) => "\n" + line).join("")}`,
          data: {
            ok: true,
            url: result.url,
            title: result.title,
            ...(result.page ? { status: result.status, page: result.page } : {}),
            mimeType,
            annotated: input.annotate === true,
            ...(result.tabId ? { tabId: result.tabId } : {}),
            ...(result.telemetry ? { telemetry: result.telemetry } : {}),
            untrusted: true,
          },
          media: [{ mimeType, data, placeholder }],
        };
      }
      if (result.ok === true) {
        // A part of the page or a shorter list of it is no view of the page to compare the next one with.
        const whole = CHANGES.has(action) || (action === "snapshot" && input.ref === undefined && input.interactive !== true);
        return { ok: true, output: modelText(action, input, whole ? asShown(env, result, CHANGES.has(action) && !["navigate", "reload"].includes(action)) : result), data: result };
      }
      const again = CHANGES.has(action) && LOOK_AGAIN.test(String(result.error)) ? await pageNow(env, input) : "";
      return failed(result, modelText(action, input, result) + again);
    },
  }));

  const batch: ToolDefinition<Row> = {
    name: BATCH_TOOL, description: BATCH_DESCRIPTION, inputSchema: batchSchema, gate: "exec", mutating: true, concurrencySafe: false, requires: {},
    subject: (input) => browserSubject({ action: "batch", ...input }), subjectKind: "text",
    async run(input, env): Promise<ToolResult> {
      const steps = checkBatch(input, options.stateDir ? readBrowserPolicy(options.stateDir) : undefined);
      const done: string[] = [], opened: unknown[] = [];
      for (const [index, step] of steps.entries()) {
        if (env.signal?.aborted) return failure("cancelled", `Stopped before step ${index + 1}; ${done.length} step(s) were done.`);
        const last = index === steps.length - 1;
        const result = judgePage(step.action, await run(env, step.action, step.input, last ? {} : { after: undefined, quick: true }));
        if (Array.isArray(result.openedTabs)) opened.push(...result.openedTabs);
        bind(env, result);
        const dialog = (result.telemetry as Row | undefined)?.pendingDialog as Row | undefined;
        if (result.ok !== true) {
          const said = modelText(step.action, step.input, result), again = result.pageFailure === true ? "" : await pageNow(env, input);
          return failed({ ...result, failedStep: index + 1, stepsDone: done.length }, [...done, `Step ${index + 1} of ${steps.length} failed. ${done.length ? `The ${done.length} before it were done; do not repeat them.` : "Nothing was done before it."}`, said].join("\n") + again);
        }
        done.push(`${index + 1}. ${doneLine(step.action, step.input)}`);
        // A question of the page stops it until it is answered.
        const stops = !last && dialog !== undefined && steps[index + 1]!.action !== "dialog";
        if (!last && !stops) continue;
        const shown = asShown(env, { ...result, ...(opened.length ? { openedTabs: opened } : {}) }, true), left = steps.length - index - 1;
        return { ok: true, output: [...done, ...(stops ? [`Stopped here: the page asks something first. ${left} step(s) were not done.`] : []), modelText("snapshot", {}, shown)].join("\n"), data: { ...result, stepsDone: done.length, ...(left ? { stepsLeft: left } : {}) } };
      }
      return failure("invalid_argument", "no steps");
    },
  };
  return [...single, batch];
}
