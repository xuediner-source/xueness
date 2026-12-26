import type { AgentContext, AgentExtension } from "@xueness/agent";
import { PROBLEM_TEXT, type McpProblem } from "./problems.ts";
import type { McpActivityEvent, McpRuntimeBinding } from "./runtime.ts";

const MAX_QUEUED_EVENTS = 100;
const detach = new WeakMap<AgentContext, () => void>();
const queued = new WeakMap<AgentContext, McpActivityEvent[]>();

function enqueue(context: AgentContext, event: McpActivityEvent): void {
  const events = queued.get(context);
  if (!events) return;
  if (events.length === MAX_QUEUED_EVENTS) events.shift();
  events.push({ ...event });
}

function flush(context: AgentContext): void {
  const events = queued.get(context);
  if (!events) return;
  while (events.length) {
    context.emit({ ...events[0]! });
    events.shift();
  }
}

/** A connector that this run wanted and did not get, kept in the conversation for the page. */
export interface ConnectorFailure { id: string; problem: McpProblem }
function noteFailures(context: AgentContext, binding: McpRuntimeBinding): void {
  if (!context.session) return;
  const failures: ConnectorFailure[] = (binding.current?.snapshot().servers ?? []).filter((server) => server.status === "failed").map((server) => ({ id: server.serverId, problem: server.problem ?? "other" }));
  if (failures.length) context.session.connector_failures = failures; else delete context.session.connector_failures;
}

/** Binds activation-time and live MCP metadata events at durable run boundaries, and says which connectors are missing. */
export function mcpRuntimeExtension(binding: McpRuntimeBinding): AgentExtension {
  return {
    id: "mcp",
    capabilities: ["mcp.connections"],
    beforeRun(context) {
      detach.get(context)?.();
      queued.set(context, []);
      const port = binding.current;
      if (port) detach.set(context, port.onActivity((event) => enqueue(context, event)));
      flush(context);
      noteFailures(context, binding);
    },
    prepareRequest(context, request) {
      const failures = context.session.connector_failures;
      if (!Array.isArray(failures) || !failures.length) return request;
      const named = (failures as ConnectorFailure[]).map(({ id, problem }) => `${JSON.stringify(id)} (${PROBLEM_TEXT[problem] ?? PROBLEM_TEXT.other})`).join(", ");
      return { ...request, hostInstructions: [...request.hostInstructions ?? [], `Connectors that could not be reached in this run, so their tools are missing: ${named}. If the task needs one of them, say which one and why it is missing; do not act as if you had used it.`] };
    },
    beforeModelRequest: flush,
    toolResultRecorded: flush,
    settleRun: flush,
    close(context) {
      detach.get(context)?.();
      detach.delete(context);
      queued.delete(context);
    },
  };
}
