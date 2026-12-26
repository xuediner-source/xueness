/**
 * Why a remote workspace could not be reached, as a code the interface has words
 * for. What the host or the local ssh program printed is only searched for known
 * phrases; it is never kept, logged or shown, because it can hold paths, names
 * and terminal controls.
 */
import { boundText } from "./handshake.ts";
import { posixQuote } from "./exec.ts";
import type { RemoteConnection } from "./store.ts";

export interface ConnectFailure {
  readonly code: string;
  readonly message: string;
  /** Trying again with the same settings may help. */
  readonly retryable: boolean;
}

/** How the ssh program ended, as far as is known. */
export interface TransportEnd { readonly exitCode: number | null; readonly stderr: string; readonly spawnError: boolean }

const failure = (code: string, message: string, retryable = false): ConnectFailure => Object.freeze({ code, message, retryable });
/** Exit codes of the script below, so that these two need no guess from a translated error text. */
const NO_FOLDER = 90, NO_XUENESS = 91;

export const FAILURES = Object.freeze({
  noSsh: failure("ssh_missing", "no ssh program was found on this computer"),
  keyChanged: failure("ssh_host_key_changed", "the host key is not the one this computer knows for the host"),
  hostKey: failure("ssh_host_key", "this computer does not know the host key yet"),
  auth: failure("ssh_auth", "the host did not accept the SSH key"),
  refused: failure("ssh_refused", "the host refuses connections on this port", true),
  name: failure("ssh_name", "the host name could not be found"),
  timeout: failure("ssh_timeout", "the host did not answer", true),
  folder: failure("folder_missing", "the folder does not exist on the host"),
  broad: failure("folder_broad", "the folder is too broad; choose a project folder"),
  noXueness: failure("xueness_missing", "xueness was not found on the host"),
  off: failure("remote_off", "the remote plugin is switched off on the host"),
  version: failure("version", "the host runs a version of Xueness this one cannot talk to"),
  closed: failure("closed", "the connection ended before the host answered", true),
});

/** Order matters: a changed key also says that verification failed. */
const PHRASES: readonly (readonly [RegExp, ConnectFailure])[] = [
  [/remote host identification has changed/iu, FAILURES.keyChanged],
  [/host key verification failed|no \S+ host key is known|host key is not cached/iu, FAILURES.hostKey],
  [/permission denied|authentication fail|too many authentication failures|no supported authentication/iu, FAILURES.auth],
  [/connection refused/iu, FAILURES.refused],
  [/could not resolve|name or service not known|nodename nor servname|no such host/iu, FAILURES.name],
  [/timed out|no route to host|network is unreachable/iu, FAILURES.timeout],
  [/remote plugin [^\n]*(?:not enabled|unavailable)/iu, FAILURES.off],
  [/--workspace-root is too broad/iu, FAILURES.broad],
  [/--workspace-root must name/iu, FAILURES.folder],
];

export function transportFailure(end: TransportEnd): ConnectFailure {
  if (end.spawnError) return FAILURES.noSsh;
  if (end.exitCode === NO_FOLDER) return FAILURES.folder;
  if (end.exitCode === NO_XUENESS || end.exitCode === 127) return FAILURES.noXueness;
  const text = boundText(end.stderr, 16_384);
  return PHRASES.find(([phrase]) => phrase.test(text))?.[1] ?? FAILURES.closed;
}

/** A folder for the remote shell: `~` and `~name` keep their meaning, the rest is quoted. */
export function remoteDirectory(directory: string): string {
  const [, home, rest] = /^(~[A-Za-z_][\w-]*|~)(?:\/(.*))?$/su.exec(directory) ?? [];
  if (!home) return posixQuote(directory);
  const start = home === "~" ? '"$HOME"' : home;
  return rest ? `${start}/${posixQuote(rest)}` : start;
}

/**
 * The one command a connection runs. A login over ssh often gets a shorter PATH
 * than a terminal does, so the usual places for programs of one's own are added
 * when `xueness` is not found at once. Only the saved folder varies.
 */
export function appServerCommand(row: Pick<RemoteConnection, "directory">): string {
  const folder = remoteDirectory(typeof row.directory === "string" && row.directory ? row.directory : ".");
  const script = [
    `cd -- ${folder} || exit ${NO_FOLDER}`,
    'command -v xueness >/dev/null 2>&1 || { PATH="$HOME/.local/bin:$HOME/bin:$HOME/.npm-global/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"; export PATH; }',
    `command -v xueness >/dev/null 2>&1 || exit ${NO_XUENESS}`,
    "exec xueness app-server --workspace-root .",
  ].join("\n");
  return `exec sh -c ${posixQuote(script)}`;
}
