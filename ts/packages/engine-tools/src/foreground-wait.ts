/**
 * A command that only waits before it does anything holds the whole run: the
 * model cannot act, and the user sees a spinner. ZCode v3.19 refuses such a
 * command before it starts; here a wait of up to 30 seconds stays allowed.
 */
export const MAX_FOREGROUND_WAIT_SECONDS = 30;

const UNIT_SECONDS: Readonly<Record<string, number>> = { "": 1, s: 1, m: 60, h: 3600, d: 86_400 };
/** The first statement: up to `;`, `&&`, `||`, `|`, `&` or a line break. */
const firstStatement = (command: string): string => command.trim().split(/;|&&|\|\||[|&\n]/, 1)[0]!.trim();

/** Seconds the first statement waits for, or null when it is not a fixed wait. */
export function leadingWaitSeconds(command: string): number | null {
  const words = firstStatement(command).split(/\s+/).filter(Boolean);
  const name = words[0]?.toLowerCase().replace(/^.*[\\/]/, "").replace(/\.exe$/, "");
  const rest = words.slice(1);
  if (name === "sleep" || name === "start-sleep") {
    let factor = 1, total = 0, found = false;
    for (const word of rest) {
      const flag = /^-([a-z]+)(?::(.*))?$/i.exec(word);
      if (flag) {
        const option = flag[1]!.toLowerCase();
        if ("milliseconds".startsWith(option) || option === "ms") factor = 0.001;
        else if (!"seconds".startsWith(option)) return null;
        if (!flag[2]) continue;
      }
      const value = /^(\d+(?:\.\d+)?)([smhd]?)$/i.exec(flag?.[2] ?? word);
      if (!value) return null;
      total += Number(value[1]) * UNIT_SECONDS[value[2]!.toLowerCase()]! * factor;
      found = true;
    }
    return found ? total : null;
  }
  if (name === "timeout") {
    // cmd.exe only: `timeout /t 60`; GNU `timeout 60 cmd` is a limit, not a wait.
    const at = rest.findIndex((word) => word.toLowerCase() === "/t");
    const value = at >= 0 ? Number(rest[at + 1]) : NaN;
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  return null;
}

/** The refusal text for a foreground command that waits too long, or null. */
export function foregroundWaitRefusal(command: string): string | null {
  const seconds = leadingWaitSeconds(command);
  if (seconds === null || seconds <= MAX_FOREGROUND_WAIT_SECONDS) return null;
  return `Not started: this command first waits ${Math.round(seconds)} seconds in the foreground, which blocks the whole task. `
    + "Start the long-running command itself with background: true and check it with exec_output, "
    + `or poll with waits of at most ${MAX_FOREGROUND_WAIT_SECONDS} seconds. If the wait itself is what the user asked for, run it with background: true.`;
}
