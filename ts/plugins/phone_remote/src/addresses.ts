/** Where a phone can reach this computer: private LAN addresses and the Tailscale address (100.64/10). */
import { networkInterfaces } from "node:os";

export interface DoorAddresses { lan: string[]; tailscale: string[] }

export function doorAddresses(): DoorAddresses {
  const lan: string[] = [], tailscale: string[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family !== "IPv4" || item.internal) continue;
      const [a, b] = item.address.split(".").map(Number) as [number, number];
      if (a === 100 && b >= 64 && b <= 127) tailscale.push(item.address);
      // Virtual switches (WSL, Hyper-V, Docker) carry private addresses a phone cannot reach; they go last.
      else if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
        (/vethernet|wsl|hyper-v|docker|virtualbox|vmware/i.test(name) ? lan.push.bind(lan) : lan.unshift.bind(lan))(item.address);
      }
    }
  }
  return { lan: [...new Set(lan)].slice(0, 4), tailscale: [...new Set(tailscale)].slice(0, 2) };
}
