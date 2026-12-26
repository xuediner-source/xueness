/**
 * Function names on the wire. Several services take only letters, digits, `_` and `-`, at most 64 of them, and refuse
 * the whole request because of one other name, also one in an old message. Tools keep their registered name everywhere
 * else (a connector's `mcp__weather__查天气`, `mcp__files__files.read`): it is swapped when a request leaves and
 * swapped back when the answer arrives. Text protocols (JSON tool mode) have no such rule and are left alone.
 */
import { createHash } from "node:crypto";
import { isDict } from "@xueness/contracts";
import type { AgentContext, AgentExtension, ModelRequest, Row } from "../types.ts";
import { internalToolName } from "./names.ts";

const WIRE = /^[A-Za-z0-9_-]{1,64}$/, MAX = 64, DIGEST = 8, FAMILY = "mcp__";
const plain = (text: string): string => text.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "tool";

/** The same registered name always gives the same wire name; the digest keeps two of them apart. */
export function wireName(name: string): string {
  if (WIRE.test(name)) return name;
  const cut = name.startsWith(FAMILY) ? name.indexOf("__", FAMILY.length) : -1;
  const base = cut < 0 ? plain(name) : `${FAMILY}${plain(name.slice(FAMILY.length, cut))}__${plain(name.slice(cut + 2))}`;
  return `${base.slice(0, MAX - DIGEST - 1).replace(/_+$/, "")}_${createHash("sha256").update(name).digest("hex").slice(0, DIGEST)}`;
}

const swapped = new WeakMap<Row, Map<string, string>>();
/** The registered name behind a name the model used in this conversation. */
export function registeredName(session: Row, name: string): string { return swapped.get(session)?.get(name) ?? name; }

/** The Xueness tool behind any name that a request offers. */
export const offeredToolName = (session: Row, shown: string): string => internalToolName(registeredName(session, shown));

const byText = (context: AgentContext): boolean => context.provider.toolCalling === "json";
function outgoing(context: AgentContext, name: unknown): string | null {
  if (typeof name !== "string" || !name) return null;
  const wire = wireName(name);
  if (wire === name) return null;
  let known = swapped.get(context.session);
  if (!known) swapped.set(context.session, known = new Map());
  known.set(wire, name);
  return wire;
}
/** What people call the tool, where the wire name no longer says it. */
const spoken = (name: string): string => { const cut = name.startsWith(FAMILY) ? name.indexOf("__", FAMILY.length) : -1; return cut < 0 ? name : name.slice(cut + 2); };

/** Runs after everything that names tools in a request. */
export function wireNamesOut(): AgentExtension {
  return { id: "sessions", capabilities: [], prepareRequest(context, request): ModelRequest {
    if (byText(context)) return request;
    const tools = request.tools.map((tool) => {
      const fn = isDict(tool.function) ? tool.function : null, wire = outgoing(context, fn?.name);
      return fn && wire ? { ...tool, function: { ...fn, name: wire, description: `${spoken(String(fn.name))}: ${String(fn.description ?? "")}` } } : tool;
    });
    const messages = request.messages.map((message) => {
      if (message.role === "assistant" && Array.isArray(message.tool_calls)) {
        let changed = false;
        const calls = message.tool_calls.map((call: unknown) => {
          const fn = isDict(call) && isDict(call.function) ? call.function : null, wire = outgoing(context, fn?.name);
          if (!fn || !wire) return call;
          changed = true; return { ...call as Row, function: { ...fn, name: wire } };
        });
        return changed ? { ...message, tool_calls: calls } : message;
      }
      const wire = message.role === "tool" ? outgoing(context, message.name) : null;
      return wire ? { ...message, name: wire } : message;
    });
    return { ...request, tools, messages };
  } };
}
/** Runs before anything that looks at the calls of an answer. */
export function wireNamesIn(): AgentExtension {
  return { id: "sessions", capabilities: [], afterModelResponse(context, response): Row {
    if (!Array.isArray(response.tool_calls) || !swapped.has(context.session)) return response;
    return { ...response, tool_calls: response.tool_calls.map((call: unknown) => {
      const fn = isDict(call) && isDict(call.function) ? call.function : null, name = typeof fn?.name === "string" ? registeredName(context.session, fn.name) : "";
      return fn && name && name !== fn.name ? { ...call as Row, function: { ...fn, name } } : call;
    }) };
  } };
}
