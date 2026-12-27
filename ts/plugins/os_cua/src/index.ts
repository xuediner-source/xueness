/** Plugin-owned desktop adapter, tool admission and per-session evidence. */
import { definePlugin, type BundledPlugin, type Context } from "@xueness/kernel";
import manifest from "../manifest.json" with { type: "json" };
import type { DesktopControl } from "./control.ts";
import { EvidenceJournal } from "./journal.ts";
import { PermissionLedger, type LedgerState } from "./permissions.ts";
import { unwiredAdapter, type AdapterScope, type OsAdapterPort } from "./platform.ts";
import { createMacOsAdapter } from "./macos.ts";
import { createWindowsAdapter } from "./windows.ts";
import { osCuaTools } from "./tools.ts";

export { DesktopControl, type ControlPhase, type ControlState } from "./control.ts";
export { EvidenceJournal, DEFAULT_MAX_ENTRIES, type JournalEntry } from "./journal.ts";
export { PermissionLedger, DEFAULT_GRANT_TTL_MS, type GrantRecord, type LedgerState, type OsCuaScope } from "./permissions.ts";
export { ADAPTER_PLATFORMS, platformAdapter, unwiredAdapter, type AdapterAvailability, type AdapterInputAction, type AdapterScope, type DispatchStatus, type InputStrategy, type OsAccessStatus, type OsAdapterPort, type OsApp, type OsDisplay, type OsElementBrief, type OsInputAction, type OsInputOutcome, type OsOpenedApp, type OsPoint, type OsRegion, type OsRunningApp, type OsSnapshot, type OsSnapshotNode, type OsWindow, type PasteFormat, type ScreenCapture, type ScrollDirection, type SelectionType, type SnapshotFilter } from "./platform.ts";
export { ALLOWED_SECONDARY_ACTIONS, parseChord } from "./actions.ts";
export { changesBetween, RefBooks } from "./refs.ts";
export { ControllerSessionGuard, fingerprintNodes, FrameRegistry, ShownTreeLedger } from "./state.ts";
export { refusalHint } from "./view.ts";
export { checkInputAction, inputText, KEYS, normalizeKey, MAX_COORD, MAX_PNG_BASE64, MAX_SNAPSHOT_NODES, MAX_TEXT_CHARS, MAX_WINDOWS, NOTICE as OS_CUA_UNTRUSTED_NOTICE, osCuaTools, resolveAction, snapshotText, type OsCuaToolsOptions } from "./tools.ts";
export { createWindowsAdapter } from "./windows.ts";

/** This computer's adapter, for a plugin of the host that does not go through the chat's tools. */
export const createDesktopAdapter = (ctx: Context, enabled: () => boolean, scope: AdapterScope): OsAdapterPort => process.platform === "win32" ? createWindowsAdapter(ctx, enabled, scope) : createMacOsAdapter(ctx, enabled, scope);

export const OS_CUA_TOOL_NAMES: readonly string[] = Object.freeze(manifest.tools.map(({ name }) => name));

export interface OsCuaOptions {
  stateDir: string;
  adapter?: OsAdapterPort;
  grants?: LedgerState;
  now?: () => number;
  desktop?: {
    enabled(): boolean;
    session(): { id?: unknown; remote_connection?: unknown } | null;
    control?: DesktopControl;
  };
}

export function createOsCua(options: OsCuaOptions): BundledPlugin {
  const { desktop, now } = options;
  const ledger = desktop ? undefined : new PermissionLedger({ now });
  if (options.grants) ledger?.restore(options.grants, now?.());
  const journal = new EvidenceJournal({ now });
  return { manifest, plugin: definePlugin({ name: "os_cua", apply(ctx) {
    const adapter = options.adapter ?? (!desktop ? unwiredAdapter(process.platform) : process.platform === "win32" ? createWindowsAdapter(ctx, desktop.enabled) : createMacOsAdapter(ctx, desktop.enabled));
    for (const tool of osCuaTools({
      adapter: async () => adapter, ledger, journal, now, windowRequired: !!desktop, ...(desktop?.control ? { control: desktop.control } : {}),
      admit: desktop ? (env) => {
        const session = desktop.session();
        return desktop.enabled() && !!session && !session.remote_connection && !!env.owner && env.owner === session.id;
      } : undefined,
    })) ctx.tool(tool);
  } }) };
}

/** Catalog-only binding outside the managed desktop agent. */
export const osCua = createOsCua({ stateDir: "." });
