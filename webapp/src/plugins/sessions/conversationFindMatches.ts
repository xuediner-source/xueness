/**
 * Conversation find (`ConversationFind`): the row keys and text matching the
 * workbench data layer needs at startup. The find bar and the DOM highlighting
 * stay in `ConversationFind.tsx`, which loads with the conversation view.
 */
import type { TimelineRow } from "../../xuenessWorkbench";

export type ConversationFindMatch = {
  rowKey: string;
  rowSeq: number;
  occurrence: number;
  identity: string;
};

function stringifySearchValue(value: unknown): string {
  if (typeof value === "string") return value.slice(0, 24_000);
  if (value === undefined || value === null) return "";
  try { return JSON.stringify(value).slice(0, 24_000); }
  catch { return ""; }
}

export function conversationFindRowKey(row: TimelineRow): string {
  if (row.kind === "subagent") return `subagent:${row.toolCallId}:${row.taskId}`;
  if (row.kind === "tool") return `tool:${row.toolCallId}`;
  if ((row.kind === "user" || row.kind === "assistant") && row.messageId) return `${row.kind}:${row.messageId}`;
  return `${row.kind}:${row.seq}`;
}

export function conversationFindText(row: TimelineRow): string {
  switch (row.kind) {
    case "subagent": return [row.label, row.agent, row.summary].filter(Boolean).join("\n");
    case "user": return (row.displayText ?? row.text).slice(0, 48_000);
    case "assistant": return [row.reasoning, row.displayText ?? row.text].filter(Boolean).join("\n").slice(0, 48_000);
    case "tool": return [row.subject, row.name, row.error, stringifySearchValue(row.input), stringifySearchValue(row.output)]
      .filter(Boolean).join("\n").slice(0, 48_000);
    case "completion": return row.summary.slice(0, 24_000);
    case "pending_question": return row.question.slice(0, 24_000);
    case "citation":
    case "preview":
    case "artifact": return [row.label, row.path].filter(Boolean).join("\n").slice(0, 2_000);
  }
}

export function buildConversationFindMatches(rows: TimelineRow[], query: string): ConversationFindMatch[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const matches: ConversationFindMatch[] = [];
  for (const row of rows) {
    const rowKey = conversationFindRowKey(row);
    const haystack = conversationFindText(row).toLocaleLowerCase();
    let occurrence = 0;
    for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) {
      matches.push({ rowKey, rowSeq: row.seq, occurrence, identity: `${rowKey}\u0000${occurrence}` });
      occurrence += 1;
    }
  }
  return matches;
}
