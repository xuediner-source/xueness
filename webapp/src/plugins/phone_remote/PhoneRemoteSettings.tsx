/**
 * Settings › 手机遥控 (phone_remote): the LAN/Tailscale door's state, pairing a phone by QR code, and the paired
 * phones with revoke. The QR SVG is drawn by the backend from the pairing link (no client library).
 */
import React, { useCallback, useEffect, useState } from "react";
import { t as tr, tf } from "../../i18n";
import { newPhonePairing, readPhoneRemote, revokePhone, savePhonePort, type PhonePairing, type PhoneRemoteStatus } from "./phoneRemoteApi";
import "./phone-remote.css";

const message = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);
const when = (iso: string | null): string => iso ? new Date(iso).toLocaleString() : tr("从未");
const grouped = (hex: string | null): string => hex ? hex.slice(0, 32).replace(/(.{4})/g, "$1 ").trim().toUpperCase() : "—";

export function PhoneRemoteSettings({ enabled }: { enabled: boolean }): React.JSX.Element {
  const [status, setStatus] = useState<PhoneRemoteStatus | null>(null);
  const [pairing, setPairing] = useState<PhonePairing | null>(null);
  const [port, setPort] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [confirming, setConfirming] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try { const next = await readPhoneRemote(); setStatus(next); setPort(current => current || String(next.port)); setError(""); }
    catch (cause) { setError(message(cause)); }
  }, []);
  useEffect(() => { if (enabled) void refresh(); }, [enabled, refresh]);
  // While a code is shown, watch for the phone to finish pairing (and count the code down).
  useEffect(() => {
    if (!pairing) return undefined;
    const known = status?.devices.length ?? 0;
    const timer = setInterval(() => {
      setNow(Date.now());
      void readPhoneRemote().then(next => { setStatus(next); if (next.devices.length > known) setPairing(null); }).catch(() => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [pairing, status?.devices.length]);

  const act = async (work: () => Promise<void>) => { setBusy(true); setError(""); try { await work(); } catch (cause) { setError(message(cause)); } finally { setBusy(false); } };
  if (!enabled) return <section className="xn-phone-remote"><p>{tr("请先在「插件」中启用「手机遥控」。")}</p></section>;
  const left = pairing ? Math.max(0, Math.round((Date.parse(pairing.expiresAt) - now) / 1000)) : 0;

  return <section className="xn-phone-remote" data-testid="phone-remote-settings">
    <header>
      <h2>{tr("手机遥控")}</h2>
      <p>{tr("用配对的安卓手机控制这台电脑上的 Xueness：模型、插件和工作区都在电脑上运行，手机输入、查看与审批。")}</p>
    </header>
    {error && <p className="xn-phone-remote__error" role="alert">{error}</p>}
    {status && <div className="xn-phone-remote__card">
      <p className="xn-phone-remote__state" data-on={status.listening || undefined}>
        {status.listening ? tf("手机入口已开启：HTTPS 端口 {0}", [status.port]) : !status.available ? tr("只有桌面版 Xueness 能开启手机入口。") : status.error ? tf("手机入口没有开启：{0}", [status.error]) : tr("正在开启手机入口…")}
      </p>
      <dl>
        <dt>{tr("局域网地址")}</dt><dd>{status.addresses.lan.length ? status.addresses.lan.join("、") : tr("没有找到局域网地址")}</dd>
        <dt>{tr("Tailscale 地址")}</dt><dd>{status.addresses.tailscale.length ? status.addresses.tailscale.join("、") : tr("未检测到 Tailscale（出门时连不回来）")}</dd>
        <dt>{tr("证书指纹")}</dt><dd><code>{grouped(status.fingerprint)}</code></dd>
      </dl>
      <label className="xn-phone-remote__port">{tr("端口")}
        <input type="number" min={1024} max={65535} value={port} disabled={busy} onChange={event => setPort(event.currentTarget.value)} />
        <button type="button" disabled={busy || Number(port) === status.port} onClick={() => void act(async () => setStatus(await savePhonePort(Number(port))))}>{tr("保存")}</button>
      </label>
      <p className="xn-phone-remote__hint">{tr("Windows 第一次会询问是否允许网络访问：只勾选「专用网络」，不要勾选「公用网络」。不要在路由器上把这个端口映射到公网，出门请用 Tailscale。")}</p>
    </div>}

    <div className="xn-phone-remote__card">
      <h3>{tr("配对一台手机")}</h3>
      {!pairing ? <>
        <p>{tr("在手机上打开 Xueness 遥控 App，点「扫码配对」，扫描下面生成的二维码。二维码 5 分钟内有效，只能用一次。")}</p>
        <button type="button" className="xn-phone-remote__primary" disabled={busy || !status?.listening} onClick={() => void act(async () => { setPairing(await newPhonePairing()); setNow(Date.now()); })}>{tr("生成配对二维码")}</button>
      </> : <div className="xn-phone-remote__pairing">
        <div className="xn-phone-remote__qr" aria-label={tr("配对二维码")} role="img" dangerouslySetInnerHTML={{ __html: pairing.qrSvg }} />
        <div>
          <p>{left > 0 ? tf("剩余 {0} 秒", [left]) : tr("已过期，请重新生成。")}</p>
          <p>{tr("配对码")}：<code>{pairing.code}</code></p>
          <p className="xn-phone-remote__hint">{tr("二维码等同于这台电脑的钥匙：只给自己的手机扫，不要截图外发。")}</p>
          <button type="button" onClick={() => setPairing(null)}>{tr("取消")}</button>
        </div>
      </div>}
    </div>

    <div className="xn-phone-remote__card">
      <h3>{tr("已配对的手机")}</h3>
      <p className="xn-phone-remote__hint">{tr("配对的手机拥有与这台电脑相同的权限（包括完全访问与插件管理）。手机丢失或换机时，请立即在这里移除。")}</p>
      {!status?.devices.length ? <p>{tr("还没有配对的手机。")}</p> : <ul className="xn-phone-remote__devices">
        {status.devices.map(device => <li key={device.id}>
          <div><strong>{device.name}</strong><small>{tf("配对于 {0} · 最近使用 {1}{2}", [when(device.createdAt), when(device.lastSeenAt), device.lastAddress ? ` · ${device.lastAddress}` : ""])}</small></div>
          {confirming === device.id
            ? <span><button type="button" className="xn-phone-remote__danger" disabled={busy} onClick={() => void act(async () => { setStatus(await revokePhone(device.id)); setConfirming(null); })}>{tr("确认移除")}</button><button type="button" onClick={() => setConfirming(null)}>{tr("取消")}</button></span>
            : <button type="button" disabled={busy} onClick={() => setConfirming(device.id)}>{tr("移除")}</button>}
        </li>)}
      </ul>}
    </div>
  </section>;
}

export default PhoneRemoteSettings;
