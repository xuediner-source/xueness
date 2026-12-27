/**
 * Generic HTTP route mount registry.
 *
 * Composes plugin HTTP ports in registration order for route cataloging,
 * ownership checks, lossless body decoding, dispatch, and reverse-order close
 * without embedding domain routing logic in the host front door.
 */

export type HttpQuery = Record<string, string[]>;
export type HttpData = Record<string, unknown>;
export type HttpReply = [number, unknown, string?, Record<string, string>?] | null;

/** Transport metadata forwarded by the HTTP front door to mounts that inspect it. */
export interface HttpRequestContext {
  accept?: string;
  lastEventId?: string; /** The part of a file that is asked for. */ range?: string;
  signal?: AbortSignal;
  remoteAddress?: string;
  hostCapability?: string | null;
  device?: string;
}

export interface HttpMount<TRequest = HttpRequestContext> {
  /** Optional diagnostic label for this mount. */
  readonly id?: string;
  /** Route catalog entries exposed by this mount. */
  readonly routes?: readonly string[];
  /** True when this mount claims `(method, parts)`. */
  owns(method: string, parts: readonly string[]): boolean;
  /** True when matching routes require lossless JSON decoding (integral floats, big ints). */
  lossless?(method: string, parts: readonly string[]): boolean;
  /** Dispatch a matching request; returning `null` passes through to later matching mounts. */
  dispatch(
    method: string,
    parts: string[],
    query: HttpQuery,
    data: HttpData,
    request?: TRequest,
  ): HttpReply | Promise<HttpReply>;
  /** Optional teardown hook invoked when the router closes. */
  close?(): void | Promise<void>;
}

export class HttpRouter<TRequest = HttpRequestContext> implements HttpMount<TRequest> {
  readonly #mounts: { mount: HttpMount<TRequest> }[] = [];

  constructor(mounts: readonly HttpMount<TRequest>[] = []) {
    for (const mount of mounts) this.#mounts.push({ mount });
  }

  /** Aggregated route catalog entries across all mounts in registration order. */
  get routes(): readonly string[] {
    return this.#mounts.flatMap((entry) => entry.mount.routes ?? []);
  }

  get size(): number {
    return this.#mounts.length;
  }

  /** Append a mount in dispatch order; returns an idempotent unmount function. */
  mount(mount: HttpMount<TRequest>): () => void {
    const entry = { mount };
    this.#mounts.push(entry);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      const index = this.#mounts.indexOf(entry);
      if (index >= 0) this.#mounts.splice(index, 1);
    };
  }

  owns(method: string, parts: readonly string[]): boolean {
    return this.#mounts.some((entry) => entry.mount.owns(method, parts));
  }

  lossless(method: string, parts: readonly string[]): boolean {
    return this.#mounts.some((entry) => entry.mount.lossless?.(method, parts) === true);
  }

  async dispatch(
    method: string,
    parts: readonly string[],
    query: HttpQuery,
    data: HttpData,
    request?: TRequest,
  ): Promise<HttpReply> {
    const segments = [...parts];
    for (const entry of [...this.#mounts]) {
      if (!entry.mount.owns(method, segments)) continue;
      const reply = await entry.mount.dispatch(method, segments, query, data, request);
      if (reply !== null) return reply;
    }
    return null;
  }

  /** Close every mount with a `close` hook in reverse registration order; never stops halfway. */
  async close(): Promise<void> {
    const errors: unknown[] = [];
    for (const entry of [...this.#mounts].reverse()) {
      try {
        await entry.mount.close?.();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, `http router: ${errors.length} mounts failed to close`);
  }
}

export function createHttpRouter<TRequest = HttpRequestContext>(
  mounts: readonly HttpMount<TRequest>[] = [],
): HttpRouter<TRequest> {
  return new HttpRouter<TRequest>(mounts);
}
