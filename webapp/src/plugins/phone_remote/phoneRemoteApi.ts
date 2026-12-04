import { del, get, post } from "../../xuenessApi";

export type PhoneDevice = { id: string; name: string; createdAt: string; lastSeenAt: string | null; lastAddress: string | null };
export type PhoneRemoteStatus = {
  ok: true; enabled: boolean; available: boolean; listening: boolean; port: number; error: string | null;
  addresses: { lan: string[]; tailscale: string[] }; fingerprint: string | null; devices: PhoneDevice[];
};
export type PhonePairing = { ok: true; code: string; expiresAt: string; link: string; qrSvg: string; fingerprint: string };

export const readPhoneRemote = (): Promise<PhoneRemoteStatus> => get<PhoneRemoteStatus>("/api/phone-remote");
export const newPhonePairing = (): Promise<PhonePairing> => post<PhonePairing>("/api/phone-remote/pairing", {});
export const savePhonePort = (port: number): Promise<PhoneRemoteStatus> => post<PhoneRemoteStatus>("/api/phone-remote/settings", { port });
export const revokePhone = (id: string): Promise<PhoneRemoteStatus> => del<PhoneRemoteStatus>(`/api/phone-remote/devices/${encodeURIComponent(id)}`);
