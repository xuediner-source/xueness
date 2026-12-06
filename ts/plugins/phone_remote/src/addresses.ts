/** Where a phone can reach this computer: private LAN addresses and the Tailscale address (100.64/10). */
import { networkInterfaces } from "node:os";

export interface DoorAddresses { lan: string[]; tailscale: string[] }

/** Virtual switches, containers, hypervisors and VPN/TUN adapters that phones on LAN rarely reach directly. */
const VIRTUAL_INTERFACE = /vethernet|hyper-v|docker|virtualbox|vmware|wintun|clash|mihomo|sing-tun|wireguard|zerotier|podman|orbstack|parallels|vboxnet|vmnet|npcap|(?:^|[^a-z])(?:wsl|tun\d*|tap\d*|utun\d*|meta|wg\d*|bridge|br-|veth)/i;

export function doorAddresses(): DoorAddresses {
  const lanPrimary: string[] = [], lanVirtual: string[] = [];
  const tailscalePrimary: string[] = [], tailscaleOther: string[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family !== "IPv4" || item.internal) continue;
      const [a, b] = item.address.split(".").map(Number) as [number, number];
      if (a === 100 && b >= 64 && b <= 127) {
        (/tailscale/i.test(name) ? tailscalePrimary : tailscaleOther).push(item.address);
      } else if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
        (VIRTUAL_INTERFACE.test(name) ? lanVirtual : lanPrimary).push(item.address);
      }
    }
  }
  return {
    lan: [...new Set([...lanPrimary, ...lanVirtual])].slice(0, 4),
    tailscale: [...new Set([...tailscalePrimary, ...tailscaleOther])].slice(0, 2),
  };
}
