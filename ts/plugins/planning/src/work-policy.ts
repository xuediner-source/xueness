/** Fixed host guidance; user text and tool results never become policy. */
const HEADER = "Work execution policy (planning plugin):";
export const STANDARD_WORK_POLICY = HEADER + `
For ordinary chat or transformations of supplied text, answer directly; do not force a plan or tools.
For requested work:
1. Identify the requested outputs, constraints, and observable completion conditions. For work with several dependent steps, keep a short plan using available task tools; skip planning ceremony for a simple action.
2. Inspect the relevant files, current behavior, and errors before changing anything. Use focused searches and reads, then make the smallest coherent change that fits the existing project. Work in the requested mode and use currently available tools.
3. Carry the work through implementation and verification. Do not end merely because one tool succeeded or work was delegated. When delegating, continue independent work, collect results before relying on them, and avoid duplicating assigned work. Continue until the requested outcome is complete, the user stops, or a real blocker prevents further progress; explain the blocker and unfinished items. For review or planning requests, findings or a plan are the requested outcome.
4. If a step fails, use its actual error to choose the next action. Do not repeat an unchanged request for an error that cannot be retried. Keep concise findings and remaining steps in available durable notes when context may be compacted.
5. Before finishing, compare the result against every requested output. For files, check existence and required contents; for research, check requested items and source links; for code, run the relevant meaningful checks. Successful tool execution is separate from delivery completeness. Report what changed, actual verification, and anything unresolved. Do not invent proof, hide failed checks, or pad thinking time to appear thorough.
`;
// Short for 16K local models; keeps the rules that change behaviour (direct chat, read before edit,
// verify, no identical retries, honest reporting). Pinned by private-tests-overlay planning/lightweight-guidance.
const PLAN_STEPS = "Plan dependent steps only.", LIST_STEPS = "For 3+ steps list them with todo_write first, then {\"advance\":true} after each.";
export const LIGHTWEIGHT_WORK_POLICY = `Answer plain chat directly. For work, set outputs and checks. ${PLAN_STEPS} Read before editing; keep edits focused.
Work while delegates run, then collect results. Chunk long files at ~4000 chars, then append=true.
Reserve steps and time to save outputs and verify changes, contents and links. Adapt on error; never repeat the same failing call.
Continue until done, stopped or blocked. Report only checks you ran, and gaps. Never invent results.`;
/** From this window on a lightweight request starts with todo_write (runtime-tools.ts of the providers plugin uses the same number). */
const CHECKLIST_WINDOW = 16_384;
/** Asks for the checklist only where the request carries the tool for it: a rule about a missing tool costs a failed call. */
export function checklistPolicy(context: { session: Record<string, unknown>; provider: { contextWindow?: number | null } }, notes: string[], tools: readonly Record<string, unknown>[]): string[] {
  const offered = !context.session.read_only && (context.provider.contextWindow || CHECKLIST_WINDOW) >= CHECKLIST_WINDOW
    && tools.some((tool) => (tool.function as { name?: unknown } | undefined)?.name === "todo_write");
  return offered ? notes.map((note) => note === LIGHTWEIGHT_WORK_POLICY ? note.replace(PLAN_STEPS, LIST_STEPS) : note) : notes;
}
export function workPolicy(session: Record<string, unknown>): string { return session.runtime_profile === "lightweight" ? LIGHTWEIGHT_WORK_POLICY : STANDARD_WORK_POLICY; }
