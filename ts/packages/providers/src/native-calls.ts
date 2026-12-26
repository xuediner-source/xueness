/**
 * Tool calls as compatible servers really send them: one call in many pieces, or several whole calls.
 *
 * The standard gives every call its own `index` and an `id` in its first piece. Servers in use leave the id
 * out or empty, send a new one with every piece or the same one in every reply, give all calls index 0, write
 * the index as text, or repeat the name. None of that changes what is meant, so it is put right here. An id only
 * ties a result to its call and both go back to the server together, so a missing or repeated one may be replaced;
 * a missing name or argument is never guessed.
 */
import { randomBytes } from "node:crypto";
import { isDict, PyValueError } from "@xueness/contracts";
import { finiteJsonText } from "./tool-protocol.ts";

type Dict = Record<string, unknown>;
export interface AssembledCall { id: string; type: "function"; function: { name: string; arguments: string } }
/** What one fragment added: the call it belongs to and the new piece of its arguments. */
export interface CallPiece { key: number; piece: string }
const MAX_CALLS = 128;

/** Nine letters and digits: the one form every server accepts (Mistral's templates refuse any other). */
export function freshCallId(): string {
  return [...randomBytes(9)].map((byte) => "abcdefghijklmnopqrstuvwxyz0123456789"[byte % 36]).join("");
}
const textId = (value: unknown): string => typeof value === "string" ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
/** Ids that are missing, repeated within the reply or already used in the conversation are replaced; `type` may be left out. */
export function withUsableCallIds(calls: readonly unknown[], used: Iterable<string> = []): unknown[] {
  const taken = new Set(used);
  return calls.map((call) => {
    if (!isDict(call)) return call;
    let id = textId(call.id);
    if (!id || taken.has(id)) id = freshCallId();
    taken.add(id);
    return { ...call, id, type: call.type === null || call.type === undefined || call.type === "" ? "function" : call.type };
  });
}

function complete(text: string): boolean {
  if (!text.trimEnd().endsWith("}")) return false;
  try { return isDict(JSON.parse(text)); } catch { return false; }
}

/** Assemble SSE fragments only; execution awaits the complete response. */
export class NativeCallAssembler {
  readonly calls = new Map<number, AssembledCall>();
  readonly #used: Set<string>;
  /** The call that pieces with this server index belong to now. */
  readonly #current = new Map<number, number>();
  readonly #keyOfId = new Map<string, number>();
  readonly #sentId = new Map<number, string>();
  readonly #objectArguments = new Set<number>();
  #last: number | null = null;
  #closed = false;

  constructor(used: Iterable<string> = []) { this.#used = new Set(used); }

  #open(index: number | null, sent: string): number {
    if (this.calls.size >= MAX_CALLS) throw new PyValueError("too many tool calls");
    const key = index !== null && !this.calls.has(index) ? index : Math.max(-1, ...this.calls.keys()) + 1;
    const id = sent && !this.#used.has(sent) ? sent : freshCallId();
    this.#used.add(id);
    this.calls.set(key, { id, type: "function", function: { name: "", arguments: "" } });
    if (sent) { this.#sentId.set(key, sent); this.#keyOfId.set(sent, key); }
    if (index !== null) this.#current.set(index, key);
    return this.#last = key;
  }

  /** Another whole call under an index that is taken: it brings a name although the call there is already complete. */
  #startsAnother(key: number, sent: string, name: string, args: unknown): boolean {
    const call = this.calls.get(key)!, renamed = !!sent && sent !== this.#sentId.get(key) && name !== call.function.name;
    if (!name || !call.function.name) return false;
    if (this.#objectArguments.has(key) || complete(call.function.arguments)) return isDict(args) || typeof args === "string" && !!args.trim() || renamed;
    return !call.function.arguments.trim() && renamed;
  }

  add(fragments: unknown): CallPiece[] {
    if (!Array.isArray(fragments)) throw new PyValueError("tool call fragments must be a list");
    return fragments.map((call) => {
      if (!isDict(call)) throw new PyValueError("invalid tool call fragment");
      if (![undefined, null, "", "function"].includes(call.type as string)) throw new PyValueError("invalid tool call type");
      const fn: Dict = isDict(call.function) ? call.function : {};
      if (call.function !== undefined && call.function !== null && !isDict(call.function)) throw new PyValueError("invalid tool function fragment");
      const raw = typeof call.index === "string" && /^\d{1,3}$/.test(call.index) ? Number(call.index) : call.index;
      if (typeof raw === "number" && Number.isInteger(raw) && raw >= MAX_CALLS) throw new PyValueError("invalid tool call index");
      const index = typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : null, sent = textId(call.id);
      const name = typeof fn.name === "string" ? fn.name : "";
      if (fn.name !== undefined && fn.name !== null && typeof fn.name !== "string") throw new PyValueError("tool function fragment must be text");
      let key = index !== null ? this.#current.get(index) ?? null : sent && this.#keyOfId.has(sent) ? this.#keyOfId.get(sent)! : sent && name ? null : this.#last;
      if (key === null || this.#startsAnother(key, sent, name, fn.arguments)) key = this.#open(index, sent);
      this.#last = key;
      return { key, piece: this.#fill(key, name, fn.arguments) };
    });
  }

  #fill(key: number, name: string, args: unknown): string {
    const target = this.calls.get(key)!.function;
    // A name comes whole, in pieces, growing, or again with every piece.
    if (name && name !== target.name) {
      if (name.startsWith(target.name)) target.name = name;
      else if (!target.arguments) target.name += name;
    }
    if (args === null || args === undefined) return "";
    if (isDict(args)) {
      if (target.arguments) throw new PyValueError("mixed argument object and fragments");
      this.#objectArguments.add(key);
      return target.arguments = finiteJsonText(args);
    }
    if (typeof args !== "string") throw new PyValueError("tool function fragment must be text");
    if (args && this.#objectArguments.has(key)) throw new PyValueError("mixed argument object and fragments");
    target.arguments += args;
    return args;
  }

  /** A provider finish event closes the input lifecycle; parseable JSON alone cannot. */
  close(): void { this.#closed = true; }

  finish(requireClosed = false): AssembledCall[] {
    if (requireClosed && !this.#closed) return [];
    return [...this.calls.keys()].sort((a, b) => a - b).map((key) => this.calls.get(key) as AssembledCall);
  }
}
