import { appendUserTurn, answerSession } from "@xueness/agent";
import { isDict, pyLen, pyStrip, pyUtcNow, PyValueError, uuid4Hex } from "@xueness/contracts";
import { ANSWER_LENGTH_ERROR, isPyOSError, isPyValueError, MAX_MESSAGE_CHARS, MESSAGE_LENGTH_ERROR, pyExceptionName, type Session } from "@xueness/sessions";
import { asksDetached, detachedAnswer } from "./command-settled.ts";
import { pendingDenials } from "./public-session.ts";
import { requestedSelection, selectionRecord, validateRun } from "./run-validation.ts";
import { runErrorResponse } from "./run-errors.ts";
import { recoverInterruptedRun } from "./run-recovery.ts";
import { runTurn, stopInterrupts } from "./run-turn.ts";
import { approveSession } from "./approvals.ts";
import { sessionBusy } from "./queue-http.ts";
import { PreparedRefusal } from "./prepared-input.ts";
import { claimSubSessionContinuation, recordSubSessionRun, subSessionLink, subSessionParentIssue, type SubSessionReceipt } from "./sub-sessions.ts";
import type { SessionReply } from "./http-api.ts";
import type { LifecycleOptions, Row, RunPolicy } from "./lifecycle-types.ts";
const SID = /^[0-9a-f]{32}$/;
const GUIDANCE = "Configure a model with `xueness providers save ID --base-url URL --model MODEL --key-env ENV`, or set XUENESS_API_BASE, XUENESS_MODEL, and XUENESS_API_KEY (Anthropic also accepts ANTHROPIC_API_KEY with XUENESS_PROVIDER=anthropic).";
function configurationError(error: unknown): string { const message = (error as Error).message || "model provider is not configured"; return message.includes(GUIDANCE) ? message : `${message.includes("XUENESS_MODEL and XUENESS_API_KEY must be set") ? "no model provider is configured" : message}. ${GUIDANCE}`; }
export function rejectLegacyFake(session: Session): void {
  const selection = isDict(session.model_selection) ? session.model_selection : {};
  const messages = Array.isArray(session.messages) ? session.messages : [];
  const demo = (id: unknown) => typeof id === "string" && (id === "demo-write" || id.startsWith("demo-read"));
  if (["fake", "demo", "offline"].includes(String(session.provider_mode)) || ["fake", "demo"].includes(String(selection.provider_id)) || messages.some((m) => isDict(m) && (demo(m.tool_call_id) || (Array.isArray(m.tool_calls) && m.tool_calls.some((c) => isDict(c) && demo(c.id)))))) throw new PyValueError("This session was run with the retired offline demo provider and cannot be resumed with a real model. Start a new session to continue with a configured model.");
}
export function ownsLifecycleRoute(method: string, parts: readonly string[]): boolean { return method === "POST" && parts.length === 4 && parts[0] === "api" && parts[1] === "sessions" && SID.test(parts[2]!) && ["run", "stop", "messages", "answer", "approvals"].includes(parts[3]!); }
export function createSessionLifecycleApi(options: LifecycleOptions) {
  const stopRequested = new Set<string>(), stopTargets = new Map<string, string>();
  const runners = new Map<string, ReturnType<LifecycleOptions["createRunner"]>>();
  const store = options.store;
  const externalRun = async (sid: string): Promise<boolean> => {
    if (options.running.has(sid)) return false;
    try { const lease = await store.lease(sid); await lease.release(); return false; }
    catch (e) { if (pyExceptionName(e) === "BlockingIOError") return true; throw e; }
  };
  /** A stop names a turn so that it can never hit a later one. The turn may end in the same moment; the run is then still at it until the next one begins. */
  const stopPending = (sid: string, session: Session): boolean => stopRequested.has(sid) || stopTargets.has(sid) && stopTargets.get(sid) === runTurn(session);
  const liveSession = (sid: string): Session | undefined => options.activeContext.get(sid)?.active_session as Session | undefined;
  /** The model request, the command and the tools of the run are given up at once; what has arrived is kept. */
  const requestStop = (sid: string, turnId?: string): void => {
    if (turnId) stopTargets.set(sid, turnId); else stopRequested.add(sid);
    const live = liveSession(sid);
    if (stopInterrupts(options.settings?.().general) && (!live || stopPending(sid, live))) runners.get(sid)?.cancel(sid);
  };
  const stop = async (sid: string, expectedTurn?: string | null): Promise<SessionReply> => {
    const fenced = expectedTurn !== undefined;
    if (options.compaction?.active(sid)) { options.compaction.cancel(sid); return [200, { id: sid, stopping: true, status: "compacting", cancelled_tasks: [] }]; }
    const staleTurn: SessionReply = [409, { error: "active turn changed; refresh before stopping", reasonCode: "stale_turn" }];
    let busy = false, recovered = false;
    let session: Session;
    try {
      // The run is in this process: its own object says what it is at, and a long journal need not be read first.
      const live = options.running.has(sid) ? liveSession(sid) ?? await store.load(sid) : null;
      if (live && options.running.has(sid)) {
        busy = true;
        session = live;
        // No turn named: right while none is active (the run is starting, or its answer is being checked).
        if (fenced && (expectedTurn === null ? !!session.active_turn_id : runTurn(session) !== expectedTurn)) return staleTurn;
      } else {
        const idle = await recoverInterruptedRun(store, sid, expectedTurn);
        if (!idle) return staleTurn;
        ({ session, recovered } = idle);
      }
    } catch (e) {
      if (pyExceptionName(e) === "BlockingIOError") return fenced ? staleTurn : sessionBusy();
      if (pyExceptionName(e) === "FileNotFoundError") return [404, { error: "session not found" }];
      if (isPyOSError(e) || isPyValueError(e)) return [500, { error: "cannot read or settle session" }];
      throw e;
    }
    if (busy) requestStop(sid, fenced && expectedTurn ? expectedTurn : undefined);
    const taskWorks = options.cancelTasks?.(sid) ?? [];
    const cancelled = taskWorks.filter((r) => r.outcome === "cancelled").map((r) => r.workId);
    const payload: Row = { id: sid, stopping: busy, status: session.status ?? null, cancelled_tasks: cancelled, ...(recovered ? { recovered: true } : {}) };
    const general = options.settings?.().general;
    if (isDict(general) && general.sessionsCancelReceiptEnabled === true) {
      const works = [{ workId: sid.slice(0, 80), kind: "session", outcome: busy ? "stop_requested" : recovered ? "cancelled" : "idle" }, ...taskWorks];
      const outcome = busy ? "stop_requested" : recovered || cancelled.length ? "cancelled" : taskWorks.some((r) => r.outcome === "rejected") ? "rejected" : "idle";
      Object.assign(payload, { schema: "xueness.cancel-receipt.v1", feature: "sessions.cancel_receipt", outcome, works, ...(outcome === "rejected" || outcome === "idle" ? { reason: outcome === "rejected" ? "not_running" : "nothing_running" } : {}) });
    }
    return [200, payload];
  };
  const autoContinueEnabled = () => {
    if (!options.enabled("sessions") || !options.enabled("providers") || !options.enabled("settings") || !options.allowReal) return false;
    const agent = options.settings?.().agent;
    return isDict(agent) && agent.autoContinueParent === true;
  };
  const finishChildRun = (child: Session) => {
    const receipt = recordSubSessionRun(options.stateDir, child, true);
    if (receipt && !options.running.has(receipt.parentId) && autoContinueEnabled()) {
      // The child's HTTP request finishes independently of the parent's model run.
      void run(receipt.parentId, {}, undefined, receipt).catch(() => { /* The report remains available for normal delivery. */ });
    }
  };
  const run = async (sid: string, data: Row, command?: { id: string; fingerprint: string }, receipt?: SubSessionReceipt): Promise<SessionReply | null> => {
    let validated: ReturnType<typeof validateRun>, selected: Row;
    try { validated = validateRun(data, options.knownTools?.() ?? ["read", "write", "edit", "list", "grep", "glob", "exec", "mcp", "task", "ask_user"]); selected = requestedSelection(data); }
    catch (e) { if (isPyValueError(e)) return [400, { error: (e as Error).message }]; throw e; }
    const providerName = data.provider ?? "real";
    if (providerName === "fake") return [400, { error: "the offline fake provider has been removed; configure a model provider" }];
    if (providerName === "real" && !options.enabled("providers")) return [403, { error: "plugin disabled or dependency unavailable: providers", plugin: "providers" }];
    if (providerName === "real" && !options.allowReal) return [403, { error: "real provider disabled by the host; set XUENESS_ALLOW_REAL=1 to enable it" }];
    if (providerName !== "real") return [400, { error: "provider must be 'real' when specified" }];
    if (options.running.has(sid)) return [409, { error: "session run already in progress" }];
    let session: Session;
    try { session = await store.load(sid); } catch (e) { if (isPyOSError(e) || isPyValueError(e)) return [404, { error: "session not found" }]; throw e; }
    if (receipt) {
      if (session.root !== receipt.root || subSessionParentIssue(session) || !["pending", "completed", "needs_review"].includes(String(session.status))
        || session.active_turn_id || session.pending_question || session.current_queue_item_id || pendingDenials(session, options).length
        || isDict(session.run_stop) && session.run_stop.code === "cancelled" || await externalRun(sid)) return null;
      const queue = await options.queueSnapshot?.(sid);
      if (Array.isArray(queue?.queued_messages) && queue.queued_messages.length) return null;
      validated.policy.mode = session.mode === "plan" ? "plan" : "build";
      if (session.permission_mode === "yolo") validated.permissionMode = "build";
    }
    try { rejectLegacyFake(session); } catch (e) { return [409, { error: (e as Error).message }]; }
    const permissionMode = validated.permissionMode ?? session.permission_mode ?? "build";
    if (!["build", "edit", "yolo", "plan", "guarded"].includes(String(permissionMode))) return [400, { error: "saved permission mode is invalid" }];
    if (permissionMode === "yolo" && (session.permission_mode ?? "build") !== "yolo" && !validated.acknowledgeYolo) return [428, { error: "confirm full access before escalating this session to yolo", error_code: "yolo_confirmation_required" }];
    if (options.supports && !options.supports(session, data)) return [409, { error: "this session needs a capability this host does not provide", code: "unsupported_run" }];
    if ((data.continue_queue || data.promotion_request_id || session.current_queue_item_id) && !options.runQueue) return [409, { error: "queued runs are unavailable in this host", code: "unsupported_run" }];
    const savedRemote = session.remote_connection;
    if (savedRemote !== undefined && savedRemote !== null) {
      if (!isDict(savedRemote) || typeof savedRemote.id !== "string" || typeof savedRemote.digest !== "string") return [409, { error: "saved remote session selection is invalid; start a new session" }];
      if (data.remote !== savedRemote.id) return [409, { error: "select the same remote connection bound to this session" }];
      try { if (!options.checkRemote) throw new PyValueError("remote plugin disabled or unavailable"); await options.checkRemote(savedRemote); }
      catch (e) { if (isPyValueError(e)) return [409, { error: (e as Error).message }]; throw e; }
    } else if (data.remote !== undefined && data.remote !== null) return [409, { error: "prepare this turn with the selected remote connection before running" }];
    const prior = isDict(session.model_selection) ? session.model_selection : {};
    const effective: Row = { provider_id: selected.provider_id ?? prior.provider_id ?? null, model: selected.model ?? prior.model ?? null, reasoning_effort: Object.hasOwn(selected, "reasoning_effort") ? selected.reasoning_effort : prior.reasoning_effort ?? null };
    const policy: RunPolicy = { ...validated.policy, permissionMode: permissionMode as RunPolicy["permissionMode"], selection: { providerId: effective.provider_id as string | null, model: effective.model as string | null, reasoningEffort: effective.reasoning_effort as string | null, runtimeProfile: data.runtime_profile as string | null } };
    const traceId = uuid4Hex().slice(0, 16);
    let provider: ReturnType<LifecycleOptions["resolveProvider"]>;
    try { provider = options.resolveProvider(policy.selection, sid); }
    catch (e) { return [400, { error: configurationError(e), error_code: "provider_configuration_error", trace_id: traceId }]; }
    const before = await options.beforeRun?.(session, data); if (before) return before;
    if (options.running.has(sid)) return [409, { error: "session run already in progress" }];
    if (receipt) {
      if (!autoContinueEnabled() || !claimSubSessionContinuation(options.stateDir, receipt)) return null;
      // A completed session would short-circuit the driver. Resume the same turn;
      // prepareRequest supplies the hidden report without inventing user input.
      session.status = "pending"; session.completion = null; delete session.completion_reference_repair;
    }
    options.running.add(sid); options.activeContext.set(sid, { model_selection: selectionRecord(effective), remote_connection: session.remote_connection ?? null, active_session: session, run_command_id: command?.id ?? null, stopping: () => stopPending(sid, session) });
    recordSubSessionRun(options.stateDir, session, false);
    try {
      const oldMode = session.permission_mode ?? "build";
      if (oldMode !== permissionMode) { const history = (session.permission_mode_history ??= []) as Row[]; history.push({ from: oldMode, to: permissionMode, at: pyUtcNow() }); session.permission_mode_history = history.slice(-50); }
      session.permission_mode = permissionMode;
      session.model_selection = selectionRecord(effective);
      if (policy.browser !== undefined) session.browser_enabled = policy.browser;
      if (!receipt) options.applyPersistent?.(session, data.persistent, !!(data.continue_queue || data.promotion_request_id));
      const runner = options.createRunner(session, provider, policy); runners.set(sid, runner);
      const invoke = (current: Session) => runner.run(current, { ...validated.options, shouldStop: () => { if (stopPending(sid, current)) { stopRequested.add(sid); return true; } return !!receipt && !options.enabled("sessions"); } });
      const out = options.runQueue ? await options.runQueue(session, policy, invoke) : await invoke(session);
      await options.afterRun?.(out);
      // A sub-session reports its outcome to its parent's sidecar (`sessions.sub_sessions`).
      finishChildRun(out);
      return [200, { id: out.id, status: out.status, steps: out.steps, mode: out.mode ?? policy.mode, completion: out.completion, pending: pendingDenials(out, options), pending_question: out.pending_question ?? null, todos: out.todos ?? [], hook_log: out.hook_log ?? [], plugin_refused: [], tasks: options.tasks?.(sid) ?? [] }];
    } catch (e) {
      if (pyExceptionName(e) === "BlockingIOError") return [409, { error: "session is in use by another process" }];
      if (subSessionLink(session)) {
        let settled: Session | null = null;
        try { settled = store.readJournal(sid); } catch { /* the in-memory copy stands in */ }
        finishChildRun(settled && settled.status !== "running" ? settled : { ...session, status: "failed" });
      }
      return runErrorResponse(e, traceId);
    }
    finally { runners.delete(sid); options.running.delete(sid); options.activeContext.delete(sid); stopRequested.delete(sid); stopTargets.delete(sid); }
  };
  const send = async (sid: string, data: Row, answer = false, command?: { id: string; fingerprint: string }): Promise<SessionReply | null> => {
    const text = answer ? data.answer ?? data.text ?? "" : data.text;
    if (!answer && (typeof text !== "string" || !pyStrip(text) || pyLen(text) > MAX_MESSAGE_CHARS)) return [400, { error: MESSAGE_LENGTH_ERROR }];
    if (!answer && Object.hasOwn(data, "prepared_token") && typeof data.prepared_token !== "string") return [400, { error: "prepared input invalid or expired" }];
    if (!answer) { try { requestedSelection(data); } catch (e) { return [400, { error: (e as Error).message }]; } }
    if (!answer && options.running.has(sid)) return [409, { error: "session run already in progress" }];
    let session: Session;
    try { session = await store.load(sid); } catch (e) { if (isPyOSError(e) || isPyValueError(e)) return [404, { error: "session not found" }]; throw e; }
    if (!answer && pendingDenials(session, options).length) return [409, { error: "resolve pending approvals before a new turn" }];
    if (!answer && options.queueSnapshot) { try { const q = await options.queueSnapshot(sid); if (Array.isArray(q.queued_messages) && q.queued_messages.length) return [409, { error: "run queued messages before sending a new turn" }]; } catch { return [500, { error: "cannot read message queue" }]; } }
    if (!answer && Object.hasOwn(data, "prepared_token") && !options.appendUserTurn) return [409, { error: "prepared input is unavailable in this host", code: "unsupported" }];
    try {
      const lease = await store.lease(sid);
      try {
        session = await store.load(sid);
        if (answer) { session = options.answerSession ? await options.answerSession(session, String(text)) : await answerSession(session, store, text as string); return [200, { id: session.id, status: session.status, pending_question: session.pending_question ?? null }]; }
        rejectLegacyFake(session);
        session = options.appendUserTurn ? await options.appendUserTurn(session, text as string, data, command) : await appendUserTurn(session, store, text as string);
        return [200, { id: session.id, status: session.status, steps: session.steps }];
      } finally { await lease.release(); }
    } catch (e) {
      if (e instanceof PreparedRefusal) return [e.status, e.body];
      const name = pyExceptionName(e);
      if (name === "BlockingIOError") return [409, { error: "session is in use by another process" }];
      if (name === "LookupError") return [409, { error: answer ? "session is not awaiting a user answer" : "session is not ready for a new turn" }];
      if (isPyValueError(e)) return [answer ? 400 : String((e as Error).message).includes("retired offline demo") ? 409 : 400, { error: answer ? ANSWER_LENGTH_ERROR : String((e as Error).message).toLowerCase().includes("prepared") || String((e as Error).message).includes("retired offline demo") ? (e as Error).message : configurationError(e) }];
      if (isPyOSError(e)) return [500, { error: answer ? "cannot save answer" : "cannot save message" }];
      throw e;
    }
  };
  return {
    owns: ownsLifecycleRoute, requestStop, stop, run, send,
    async dispatch(method: string, parts: string[], query: Row, data: unknown): Promise<SessionReply | null> {
      if (!ownsLifecycleRoute(method, parts)) return null;
      if (!options.enabled("sessions")) return [403, { error: "plugin disabled or dependency unavailable: sessions", plugin: "sessions", code: "plugin_disabled" }];
      if (!isDict(data)) return [400, { error: "invalid json body", code: "invalid_json" }];
      // Live state belongs to the process holding the operating-system lease.
      if (parts[3] === "stop") return stop(parts[2]!);
      if (await externalRun(parts[2]!)) return sessionBusy();
      if (parts[3] === "run") { const id = parts[2]!, work = run(id, data); return asksDetached(query) ? detachedAnswer(work, { id }, () => options.running.has(id)) : work; }
      if (parts[3] === "messages" || parts[3] === "answer") return send(parts[2]!, data, parts[3] === "answer");
      if (parts[3] === "approvals") return approveSession(options, parts[2]!, data);
      return null;
    },
  };
}
