/** Looking up the host of a model server: `localhost` is never looked up, and plain HTTP never leaves the own network. */
import { lookup } from "node:dns";
import type { LookupFunction } from "node:net";
import { isIpLiteral, isLoopbackLiteral, isPrivateAddress, isThisComputer } from "./endpoint.ts";

/** The name of an unencrypted address leads to the internet. */
export const PLAIN_HTTP_OUTSIDE = "ERR_PLAIN_HTTP_OUTSIDE";
const LOOPBACK = [{ address: "127.0.0.1", family: 4 }, { address: "::1", family: 6 }];
/**
 * `localhost` is this computer whatever a DNS answer says. Any other name may be reached without encryption only
 * inside the person's own network, so an address outside it is refused before anything is sent. Null leaves the
 * lookup to the system.
 */
export function lookupFor(host: string, secure: boolean): LookupFunction | null {
  if (isIpLiteral(host)) return null;
  const own = isThisComputer(host);
  if (!own && secure) return null;
  return (name, options, callback) => {
    const family = options.family === "IPv6" ? 6 : options.family === "IPv4" ? 4 : options.family;
    const reply = (rows: typeof LOOPBACK): void => {
      const wanted = family ? rows.filter((row) => row.family === family) : rows, found = wanted.length ? wanted : rows;
      if (options.all) callback(null, found); else callback(null, found[0]!.address, found[0]!.family);
    };
    if (own) return reply(LOOPBACK);
    lookup(name, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, "", 0);
      const rows = addresses.filter((row) => isPrivateAddress(row.address) || isLoopbackLiteral(row.address));
      if (rows.length) reply(rows); else callback(Object.assign(new Error("the name leads outside the own network"), { code: PLAIN_HTTP_OUTSIDE }), "", 0);
    });
  };
}
