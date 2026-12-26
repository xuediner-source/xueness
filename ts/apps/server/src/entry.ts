/** Which module was started as the program. */
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const real = (path: string): string => { try { return realpathSync(path); } catch { return resolve(path); } };
/**
 * Whether `moduleUrl` is the started program. Node resolves links for modules but passes the path of the command
 * line on as it was given, so a program folder reached through a linked folder must be resolved before comparing.
 */
export function isEntry(moduleUrl: string, started: string | undefined = process.argv[1]): boolean {
  return !!started && real(fileURLToPath(moduleUrl)) === real(started);
}
