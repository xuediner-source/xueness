/**
 * The model's 24 browser tools over the shared multi-tab Playwright worker.
 * Every call is approved on its exact JSON subject (`exec` gate); page
 * evaluation remains off unless explicitly enabled in Browser settings.
 * Elements use aria refs (`e12`) or coordinates/selectors; mutating actions
 * wait for settled state (or open JS dialogs) and return an updated snapshot.
 */
import { pySlice } from "@xueness/contracts";
import { failure, type ToolDefinition, type ToolResult } from "@xueness/engine-tools";
import { readBrowserPolicy } from "./policy.ts";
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
import { MAX_SCREENSHOT_PNG, NOTICE, b64Valid, modelText, shapeResult } from "./format.ts";
import { judgePage, outcomeLines } from "./page-outcome.ts";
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

/** Exposes all 24 gated `browser_*` tools for the agent loop. */
export function browserTools(options: BrowserToolsOptions): ToolDefinition<Row>[] {
  return ACTIONS.map((action): ToolDefinition<Row> => ({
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
      let commandInput = input;
      if (action === "upload") {
        commandInput = { ...input, paths: checkUploadPaths(input.paths, env.cwd) };
      }
      const result = judgePage(action, shapeResult(action, await ask(() => options.worker(env.cwd), action, workerCommand(action, commandInput))));
      const sessionId = typeof (env as { sessionId?: unknown }).sessionId === "string" ? (env as { sessionId?: string }).sessionId : "";
      if (options.stateDir && sessionId && (result.ok === true || result.pageFailure === true)) {
        if (typeof result.tabId === "string" && result.tabId) bindAgentTabSession(options.stateDir, result.tabId, sessionId);
        if (Array.isArray(result.openedTabs)) {
          for (const opened of result.openedTabs) {
            if (opened && typeof opened === "object" && typeof (opened as Row).tabId === "string") {
              bindAgentTabSession(options.stateDir, (opened as Row).tabId as string, sessionId);
            }
          }
        }
      }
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
      const output = modelText(action, input, result);
      if (result.ok === true) return { ok: true, output, data: result };
      return {
        ok: false,
        output,
        data: result,
        error: { code: result.pageFailure === true ? "page_failed" : "execution_error", message: typeof result.error === "string" ? result.error : "browser action failed" },
      };
    },
  }));
}
