/**
 * MCP resource store only (Python `resources.dispatch` for kind `mcp`).
 * OAuth and `/api/mcp/check` are a separate handler. Elicitation, catalogs
 * and `/api/workflows` stay unowned here.
 */
import { isDict } from "@xueness/contracts";
import { realish, resourceDispatch } from "@xueness/sessions";
import { validateRuntimeMcpServers } from "./config.ts";
import { validName, type Row } from "./names.ts";
import { McpTransportError } from "./rpc.ts";

export interface McpResourcesHttpOptions {
  stateDir: string | null;
  enabled(id: string): boolean;
}
type Reply = [number, unknown];
type Query = Record<string, readonly string[] | undefined>;
export const MCP_RESOURCE_ROUTES = ["GET /api/resources/mcp", "POST /api/resources/mcp", "PUT /api/resources/mcp", "PATCH /api/resources/mcp/:id", "DELETE /api/resources/mcp/:id"];
const verb = (method: string): string => method.toUpperCase();
const META_STRINGS = new Set(["createdAt", "updatedAt", "name", "description", "sourcePackage", "sourceFile", "xuenessPackage", "packageId"]);
const META_BOOLEANS = new Set(["createOnly", "apps", "reviewRequired"]);

/** `code` names what is wrong with the address, so that the page can say it in the reader's language. */
type Issue = string | { error: string; code: string };
function validateItem(id: unknown, raw: unknown, existing?: Row | null): Issue | null {
  if (!validName(id)) return "invalid resource id";
  if (!isDict(raw)) return "MCP server must be a JSON object";
  const candidate: Row = {};
  if (existing) {
    for (const [key, value] of Object.entries(existing)) {
      if (!META_STRINGS.has(key) && !META_BOOLEANS.has(key)) candidate[key] = value;
    }
  }
  for (const [key, value] of Object.entries(raw)) {
    if (META_STRINGS.has(key)) {
      if (typeof value !== "string" || value.includes("\0")) return `invalid MCP server field: ${key}`;
      continue;
    }
    if (META_BOOLEANS.has(key)) {
      if (typeof value !== "boolean") return `invalid MCP server field: ${key}`;
      continue;
    }
    candidate[key] = value;
  }
  if (Object.hasOwn(raw, "id") && raw.id !== id) return "id in body must match the path";
  candidate.id = id;
  try { validateRuntimeMcpServers({ [id]: candidate }); return null; }
  catch (error) {
    if (error instanceof McpTransportError) return { error: error.message, code: "mcp_" + error.problem };
    return error instanceof Error ? error.message : "invalid MCP server configuration";
  }
}

function validateWrite(stateDir: string, method: string, p: readonly string[], data: unknown): Issue | null {
  const v = verb(method);
  if (v === "POST") {
    if (!isDict(data)) return "body must be a JSON object";
    return validateItem(data.id, data);
  }
  if (v === "PUT") {
    if (!isDict(data) || !Array.isArray(data.items)) return "items must be an array";
    for (const item of data.items) {
      if (!isDict(item)) return "each item must be a JSON object";
      const issue = validateItem(item.id, item);
      if (issue) return issue;
    }
    return null;
  }
  if (v === "PATCH" && p.length === 4) {
    if (!isDict(data)) return "body must be a JSON object";
    const list = resourceDispatch(stateDir, "GET", ["api", "resources", "mcp"], {});
    const items = list && list[0] === 200 && isDict(list[1]) && Array.isArray(list[1].items) ? list[1].items : [];
    const existing = items.find((item) => isDict(item) && item.id === p[3]) as Row | undefined;
    return validateItem(p[3], data, existing ?? null);
  }
  return null;
}

export function createMcpResourcesHttp(o: McpResourcesHttpOptions) {
  const owns = (method: string, p: readonly string[]): boolean => p[0] === "api" && p[1] === "resources" && p[2] === "mcp"
    && (p.length === 3 && ["GET", "POST", "PUT"].includes(verb(method)) || p.length === 4 && ["PATCH", "DELETE"].includes(verb(method)));
  return {
    routes: MCP_RESOURCE_ROUTES,
    owns,
    /** Stored server documents keep Python's exact numbers. */
    lossless: (method: string, p: readonly string[]): boolean => owns(method, p),
    dispatch(method: string, p: string[], _query: Query, data: unknown): Reply | null {
      if (!owns(method, p)) return null;
      if (!o.enabled("mcp")) return [403, { error: "plugin disabled or dependency unavailable: mcp", plugin: "mcp" }];
      if (o.stateDir == null) return [400, { error: "state_dir missing from context" }];
      const stateDir = realish(o.stateDir);
      const issue = validateWrite(stateDir, method, p, data);
      if (issue) return [400, typeof issue === "string" ? { error: issue } : issue];
      return resourceDispatch(stateDir, method, p, data);
    },
  };
}
