/**
 * Agent tools offered by a downloaded optional plugin package.
 *
 * The package exports `createAgentTools(options)` returning plain tool offers (name, description, schema, run).
 * The core manifest, not the package, pins every safety-relevant field: gate, mutating, concurrencySafe, readOnly,
 * destructive and the powers a tool needs. A downloaded package therefore cannot loosen what the Gate or the
 * scheduler treat a tool as, and a tool the manifest does not declare is dropped.
 */
import type { CapabilityDeclaration, JsonSchema } from "@xueness/contracts";
import { loadOptionalModule, optionalInstalled } from "./optional-packages.ts";

export interface OptionalToolEnv {
  cwd: string;
  roots: readonly string[];
  artifactsDir: string;
  signal?: AbortSignal;
  modelInput?: { image?: boolean; pdf?: boolean };
  /** The user chose full access for this run: the workspace folders are no limit. Set by the host only. */
  unrestricted?: boolean;
  /** The conversation, and the plugin's own tag on it (`plugin_refs`). Set by the host only. */
  session?: { id: string; ref: string | null };
  /** The host's own; a package is given `session` instead. */
  currentSession?: () => Record<string, unknown> | null;
}

export interface OptionalToolResult {
  ok: boolean;
  output: string;
  data?: unknown;
  error?: { code: string; message: string };
  media?: { mimeType: string; data: string; placeholder: string }[];
}

/** One tool as the package offers it. */
export interface OptionalAgentTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  subject?(input: Record<string, unknown>): string;
  subjectPaths?(input: Record<string, unknown>): string[];
  precheck?(input: Record<string, unknown>): OptionalToolResult | null;
  run(input: Record<string, unknown>, env: OptionalToolEnv): Promise<OptionalToolResult>;
}

/** Structurally the engine-tools `ToolDefinition`; the kernel does not depend on that package. */
export interface OptionalBridgedTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  gate: string;
  mutating: boolean;
  concurrencySafe: boolean;
  readOnly: boolean;
  destructive: boolean;
  requires: CapabilityDeclaration;
  subject?(input: Record<string, unknown>): string;
  subjectPaths?(input: Record<string, unknown>): string[];
  precheck?(input: Record<string, unknown>): OptionalToolResult | null;
  run(input: Record<string, unknown>, env: OptionalToolEnv): Promise<OptionalToolResult>;
}

export interface OptionalAgentToolsOptions {
  stateDir: string;
  id: string;
  manifest: { tools: readonly { name: string; gate: string; mutating: boolean; concurrencySafe: boolean }[]; capabilities: unknown };
  enabled(id: string): boolean;
  env: NodeJS.ProcessEnv;
  /** Whether these roots carry the host's full-access capability; the kernel does not know that package. */
  unrestricted?(roots: readonly string[]): boolean;
  exportName?: string;
}

/** A package learns which conversation calls it, and of the tags on that conversation only its own. */
function sessionFor(plugin: string, session: Record<string, unknown> | null | undefined): Pick<OptionalToolEnv, "session"> {
  if (typeof session?.id !== "string") return {};
  const refs = session.plugin_refs, ref = refs !== null && typeof refs === "object" ? (refs as Record<string, unknown>)[plugin] : null;
  return { session: { id: session.id, ref: typeof ref === "string" ? ref : null } };
}

const failure = (code: string, message: string): OptionalToolResult => ({ ok: false, output: message, error: { code, message } });

export function optionalAgentTools(options: OptionalAgentToolsOptions): OptionalBridgedTool[] {
  const { stateDir, id, manifest, enabled, env, unrestricted, exportName = "createAgentTools" } = options;
  const active = (): boolean => enabled(id) && optionalInstalled(stateDir, id);
  if (!active()) return [];
  let offered: OptionalAgentTool[];
  try {
    const create = (loadOptionalModule(stateDir, id) as Record<string, unknown>)[exportName];
    if (typeof create !== "function") return [];
    offered = create({ stateDir, enabled: () => enabled(id), installed: () => optionalInstalled(stateDir, id), env });
  } catch { return []; }
  if (!Array.isArray(offered)) return [];
  const tools: OptionalBridgedTool[] = [];
  for (const tool of offered) {
    const declared = manifest.tools.find((entry) => entry.name === tool?.name);
    const schema = tool?.inputSchema;
    if (!declared || typeof tool.description !== "string" || typeof tool.run !== "function") continue;
    if (typeof schema !== "object" || schema === null || (schema as { type?: unknown }).type !== "object") continue;
    tools.push({
      name: declared.name, description: tool.description, inputSchema: schema as JsonSchema,
      gate: declared.gate, mutating: declared.mutating, concurrencySafe: declared.concurrencySafe,
      // `readOnly` and `destructive` are not manifest fields yet: a concurrency-safe tool is the read-only one.
      readOnly: declared.concurrencySafe && !declared.mutating, destructive: false,
      requires: manifest.capabilities as CapabilityDeclaration,
      ...(typeof tool.subject === "function" ? { subject: (input: Record<string, unknown>) => tool.subject!(input) } : {}),
      ...(typeof tool.subjectPaths === "function" ? { subjectPaths: (input: Record<string, unknown>) => tool.subjectPaths!(input) } : {}),
      ...(typeof tool.precheck === "function" ? { precheck: (input: Record<string, unknown>) => tool.precheck!(input) } : {}),
      async run(input, toolEnv) {
        if (!active()) return failure("plugin_unavailable", `${id} plugin is disabled or not installed`);
        try {
          return await tool.run(input, {
            cwd: toolEnv.cwd, roots: toolEnv.roots, artifactsDir: toolEnv.artifactsDir,
            ...(toolEnv.signal ? { signal: toolEnv.signal } : {}),
            ...(toolEnv.modelInput ? { modelInput: toolEnv.modelInput } : {}),
            ...(unrestricted?.(toolEnv.roots) ? { unrestricted: true } : {}),
            ...sessionFor(id, toolEnv.currentSession?.()),
          });
        } catch (error) {
          return failure(toolEnv.signal?.aborted ? "cancelled" : "tool_failed", error instanceof Error ? error.message : String(error));
        }
      },
    });
  }
  return tools;
}
