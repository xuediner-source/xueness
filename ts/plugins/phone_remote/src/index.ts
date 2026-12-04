/** Phone remote (`phone_remote`): a paired phone uses this desktop Xueness over the LAN or Tailscale. */
import { definePlugin, type BundledPlugin } from "@xueness/kernel";
import manifest from "../manifest.json" with { type: "json" };

export { createPhoneRemote, DEFAULT_PORT, PHONE_REMOTE_ROUTES, type PhoneDoorHandle, type PhoneDoorHost, type PhoneRemote, type PhoneRemoteOptions } from "./service.ts";
export { cleanName, DeviceRegistry, MAX_DEVICES, type PublicDevice } from "./devices.ts";
export { PhoneGuard, privateSource, PAIR_PATH, type PhoneGuardOptions } from "./guard.ts";
export { fingerprintOf, loadIdentity, makeIdentity, type DoorIdentity } from "./cert.ts";
export { encodeQr, qrSvg } from "./qr.ts";

export const phoneRemote: BundledPlugin = { manifest, plugin: definePlugin({ name: "phone_remote", apply() {} }) };
