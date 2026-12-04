import { t as tr, tf } from "../../i18n";
import { requestGet, requestMutation, requestPost } from "../sessions/sessionHttp";
import { SessionRequestError } from "../sessions/sessionRequestErrors";

export type PhoneDevice = { id: string; name: string; createdAt: string; lastSeenAt: string | null; lastAddress: string | null };
export type PhoneRemoteStatus = {
  ok: true; enabled: boolean; available: boolean; listening: boolean; port: number; error: string | null;
  addresses: { lan: string[]; tailscale: string[] }; fingerprint: string | null; devices: PhoneDevice[];
};
export type PhonePairing = { ok: true; code: string; expiresAt: string; link: string; qrSvg: string; fingerprint: string };

export const MAX_PHONE_DEVICES = 16;

export const readPhoneRemote = (signal?: AbortSignal): Promise<PhoneRemoteStatus> =>
  requestGet<PhoneRemoteStatus>("/api/phone-remote", signal);

export const newPhonePairing = (signal?: AbortSignal): Promise<PhonePairing> =>
  requestPost<PhonePairing>("/api/phone-remote/pairing", {}, signal);

export const cancelPhonePairing = (signal?: AbortSignal): Promise<{ ok: true }> =>
  requestMutation<{ ok: true }>("DELETE", "/api/phone-remote/pairing", {}, signal);

export const savePhonePort = (port: number, signal?: AbortSignal): Promise<PhoneRemoteStatus> =>
  requestPost<PhoneRemoteStatus>("/api/phone-remote/settings", { port }, signal);

export const revokePhone = (id: string, signal?: AbortSignal): Promise<PhoneRemoteStatus> =>
  requestMutation<PhoneRemoteStatus>("DELETE", `/api/phone-remote/devices/${encodeURIComponent(id)}`, {}, signal);

export function phoneDoorErrorMessage(raw: string | null): string {
  if (!raw) return "";
  const inUse = /port\s+(\d+)\s+is in use/i.exec(raw);
  if (inUse) return tf("端口 {0} 已被其他程序占用，请换一个端口号。", [inUse[1]]);
  if (/EADDRINUSE/i.test(raw)) return tr("这个端口已被其他程序占用，请换一个端口号。");
  if (/EACCES|permission denied/i.test(raw)) return tr("没有权限使用这个端口，请换一个 1024 到 65535 之间的端口。");
  return raw;
}

export function phoneRemoteErrorMessage(cause: unknown): string {
  const err = cause instanceof SessionRequestError ? cause : null;
  const code = err?.errorCode ?? "";
  const detail = err?.detail ?? (cause instanceof Error ? cause.message : String(cause));
  if (code === "port_in_use" || /port\s+\d+\s+is in use|EADDRINUSE/i.test(detail)) {
    const match = /port\s+(\d+)/i.exec(detail);
    return match ? tf("端口 {0} 已被其他程序占用，请换一个端口号。", [match[1]]) : tr("这个端口已被其他程序占用，请换一个端口号。");
  }
  if (code === "invalid_port" || code === "invalid" || /port must be a whole number/i.test(detail)) {
    return tr("端口号必须是 1024 到 65535 之间的整数。");
  }
  if (code === "too_many_devices" || /too many paired phones/i.test(detail)) {
    return tf("已配对手机数量已达上限（{0} 台），请先移除不用的手机再配对。", [MAX_PHONE_DEVICES]);
  }
  if (code === "no_network_address") {
    return tr("当前电脑没有可用的局域网或 Tailscale 地址，请先连接网络后再试。");
  }
  if (code === "phone_door_closed" || /phone door is not open/i.test(detail)) {
    return tr("手机入口尚未开启，请稍候或点击刷新状态后再试。");
  }
  if (code === "plugin_disabled" || /plugin disabled/i.test(detail)) {
    return tr("手机遥控插件或其依赖模块未启用，请先在插件管理中开启。");
  }
  if (code === "not_found" || /no such device/i.test(detail)) {
    return tr("这台手机已经被移除了。");
  }
  return detail || tr("操作失败，请稍后重试。");
}
