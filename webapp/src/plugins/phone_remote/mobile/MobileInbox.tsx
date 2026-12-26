/** A task that waits, answered from the first page: the request itself with its buttons, or a way to its question. */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { t as tr } from "../../../i18n";
import { approvePending, runSession } from "../../sessions/sessionWriteApi";
import type { PendingApproval } from "../../sessions/approvalTypes";
import type { ConversationSnapshot } from "../../sessions/workbenchTypes";
import { isPermissionMode } from "../../sessions/permissionModes";
import { isConnectionLost } from "../../sessions/sessionRequestErrors";
import { detectPhoneAuthBlock, formatMobileAgo, loadMobileSnapshot, localizeMobileError, runChoices, type MobileChoices, type PhoneAuthBlock } from "./mobileApi";
import { MobileApprovalCard } from "./MobileChatRows";
import { projectOf, statusLabel, taskTitle, waitsFor, type PhoneTask } from "./mobileOverview";

/** How a task goes on after an answer: with its own model and permission, not with what the phone picked for new ones. */
export function choicesOf(session: ConversationSnapshot["session"], phone: MobileChoices | null): MobileChoices | null {
  const own = session.model_selection, permission = isPermissionMode(session.permission_mode) ? session.permission_mode : phone?.permission ?? "build";
  if (own?.provider_id && own.model) return { providerId: own.provider_id, model: own.model, effort: own.reasoning_effort ?? "", permission };
  return phone ? { ...phone, permission } : null;
}

export function WaitingTask({ item, choices, onOpen, onAnswered, onAuthBlock }: {
  item: PhoneTask; choices: MobileChoices | null; onOpen(): void; onAnswered(): void; onAuthBlock(block: PhoneAuthBlock): void;
}): React.JSX.Element {
  const approval = waitsFor(item) === "approval";
  const [session, setSession] = useState<ConversationSnapshot["session"] | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const alive = useRef(true), block = useRef(onAuthBlock);
  block.current = onAuthBlock;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const refused = useCallback((cause: unknown) => {
    const why = detectPhoneAuthBlock(cause);
    if (why) block.current(why); else if (alive.current) setError(localizeMobileError(cause));
  }, []);
  useEffect(() => {
    if (!approval) return undefined;
    const controller = new AbortController();
    void loadMobileSnapshot(item.id, controller.signal).then(
      next => { if (!controller.signal.aborted) { setSession(next.session); setError(""); } },
      cause => { if (!controller.signal.aborted) refused(cause); });
    return () => controller.abort();
  }, [approval, item.id, item.updatedAt, refused]);

  const answer = async (request: PendingApproval, decision: "approve" | "reject", scope?: "session") => {
    if (busy || !session) return;
    setBusy(true); setError("");
    try {
      const result = await approvePending(item.id, request, undefined, decision, scope ? { scope } : {});
      if (!result.ok) { refused(result.error); return; }
      if (!result.resumed) {
        const next = choicesOf(session, choices);
        // Full access is confirmed inside the task, never from a list.
        if (!next || next.permission === "yolo") { onOpen(); return; }
        // The answer is given; how the run ends is told in the task.
        void runSession(item.id, runChoices(next)).then(run => { if (!run.ok && !isConnectionLost(run.error)) refused(run.error); }, refused);
      }
      if (alive.current) setSession(current => current && { ...current, pending: (current.pending ?? []).filter(entry => entry.tool_call_id !== request.tool_call_id) });
      onAnswered();
    } catch (cause) { refused(cause); } finally { if (alive.current) setBusy(false); }
  };

  const open = (session?.pending ?? []).filter(entry => !entry.granted);
  return <article className="xn-m-waiting" data-testid="mobile-waiting">
    <button type="button" className="xn-m-waiting__task" onClick={onOpen}>
      <span><strong>{taskTitle(item)}</strong><small>{[projectOf(item).name, formatMobileAgo(item.updatedAt)].filter(Boolean).join(" · ")}</small></span>
      <ChevronRight size={18} aria-hidden="true" />
    </button>
    {approval && open.map(entry => <MobileApprovalCard key={entry.tool_call_id} item={entry} busy={busy} onAnswer={(decision, scope) => void answer(entry, decision, scope)} />)}
    {approval && !session && !error && <p className="xn-m-note" role="status">{tr("正在读取请求…")}</p>}
    {!approval && <div className="xn-m-waiting__ask"><span>{statusLabel(item)}</span><button type="button" className="xn-m-primary" onClick={onOpen}>{tr("去回答")}</button></div>}
    {error && <p className="xn-m-error" role="alert">{error}</p>}
  </article>;
}
