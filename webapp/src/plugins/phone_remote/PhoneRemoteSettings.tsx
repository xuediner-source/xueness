/**
 * Settings › 手机遥控 (phone_remote): the LAN/Tailscale door's state, pairing a phone by QR code, and the paired
 * phones with revoke. The QR SVG is drawn by the backend from the pairing link (no client library).
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { t as tr, tf, useLocale } from "../../i18n";
import { copyTextToClipboard } from "../../XuenessShell";
import {
  cancelPhonePairing,
  MAX_PHONE_DEVICES,
  newPhonePairing,
  phoneDoorErrorMessage,
  phoneRemoteErrorMessage,
  readPhoneRemote,
  revokePhone,
  savePhonePort,
  type PhonePairing,
  type PhoneRemoteStatus,
} from "./phoneRemoteApi";
import "./phone-remote.css";

const DEPENDENCY_LABELS: Record<string, string> = { desktop: "桌面集成", sessions: "会话" };

const when = (iso: string | null): string => {
  if (!iso) return tr("从未");
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? tr("未知") : new Date(parsed).toLocaleString();
};
const grouped = (hex: string | null): string => (hex ? hex.replace(/(.{4})/g, "$1 ").trim().toUpperCase() : "—");
const parsePortInput = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= 1024 && value <= 65535 ? value : null;
};

export interface PhoneRemoteSettingsProps {
  enabled: boolean;
  pluginEnabled?: boolean;
  blockedBy?: readonly string[];
  disabled?: boolean;
  onEnable?: () => Promise<void>;
  onManage?: () => void;
}

export function PhoneRemoteSettings({
  enabled,
  pluginEnabled,
  blockedBy = [],
  disabled = false,
  onEnable,
  onManage,
}: PhoneRemoteSettingsProps): React.JSX.Element {
  useLocale();
  const [status, setStatus] = useState<PhoneRemoteStatus | null>(null);
  const [pairing, setPairing] = useState<PhonePairing | null>(null);
  const [port, setPort] = useState("");
  const [busy, setBusy] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [error, setError] = useState("");
  const [copyFeedback, setCopyFeedback] = useState<"" | "copied" | "failed">("");
  const [now, setNow] = useState(Date.now());
  const [confirming, setConfirming] = useState<string | null>(null);
  const knownDeviceIdsRef = useRef<Set<string>>(new Set());
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current); }, []);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await readPhoneRemote(signal);
      if (signal?.aborted) return;
      setStatus(next);
      setPort(current => (current === "" ? String(next.port) : current));
      setError("");
    } catch (cause) {
      if (signal?.aborted) return;
      setError(phoneRemoteErrorMessage(cause));
    }
  }, []);

  // Honor AGENTS.md #5: never poll or hold stale pairing state when disabled.
  useEffect(() => {
    if (!enabled) {
      setStatus(null);
      setPairing(null);
      setPort("");
      setConfirming(null);
      setError("");
      setCopyFeedback("");
      return undefined;
    }
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [enabled, refresh]);

  const expiresMs = pairing ? Date.parse(pairing.expiresAt) : NaN;
  const left = pairing && !Number.isNaN(expiresMs) ? Math.max(0, Math.ceil((expiresMs - now) / 1000)) : 0;

  // Countdown ticks every 1s while QR is active; stops once expired or disabled.
  useEffect(() => {
    if (!enabled || !pairing || left <= 0) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [enabled, pairing, left > 0]);

  // Poll every 2s while QR is active & tab visible; detect newly paired phone by device ID set.
  useEffect(() => {
    if (!enabled || !pairing || left <= 0) return undefined;
    const controller = new AbortController();
    let inFlight = false;
    const poll = () => {
      if (inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      void readPhoneRemote(controller.signal).then(next => {
        if (controller.signal.aborted) return;
        setStatus(next);
        if (next.devices.some(device => !knownDeviceIdsRef.current.has(device.id))) {
          setPairing(null);
          setCopyFeedback("");
        }
      }).catch(() => undefined).finally(() => { inFlight = false; });
    };
    const timer = setInterval(poll, 2000);
    const onVisible = () => {
      if (document.visibilityState === "visible") { setNow(Date.now()); poll(); }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      controller.abort();
    };
  }, [enabled, pairing, left > 0]);

  // Auto-recover when the desktop door is starting or blocked by a temporary port error.
  const waitingForDoor = enabled && status !== null && status.available && !status.listening;
  useEffect(() => {
    if (!waitingForDoor) return undefined;
    const controller = new AbortController();
    let inFlight = false;
    const poll = () => {
      if (inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      void readPhoneRemote(controller.signal).then(next => {
        if (controller.signal.aborted) return;
        setStatus(next);
      }).catch(() => undefined).finally(() => { inFlight = false; });
    };
    const timer = setInterval(poll, 2500);
    return () => { clearInterval(timer); controller.abort(); };
  }, [waitingForDoor]);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try { await work(); }
    catch (cause) { setError(phoneRemoteErrorMessage(cause)); }
    finally { setBusy(false); }
  };

  if (!enabled) {
    const depNames = blockedBy.map(id => tr(DEPENDENCY_LABELS[id] ?? id));
    const canEnableDirectly = Boolean(onEnable) && pluginEnabled !== true && blockedBy.length === 0;
    return <section className="xn-phone-remote" data-testid="phone-remote-settings">
      {error && <p className="xn-phone-remote__error" role="alert">{error}</p>}
      <div className="xn-phone-remote__card">
        <h3>{tr("手机遥控尚未开启")}</h3>
        <p className="xn-phone-remote__hint">
          {blockedBy.length > 0
            ? tf("手机遥控依赖以下未启用的模块：{0}。请先在「插件」中启用它们。", [depNames.join("、")])
            : tr("启用后，你可以用配对的安卓手机通过局域网或 Tailscale 使用这台电脑上的 Xueness：模型、插件与工作区都在电脑上运行，手机输入、查看与审批。")}
        </p>
        <div className="xn-phone-remote__actions">
          {canEnableDirectly && <button type="button" className="xn-phone-remote__primary" disabled={disabled || enabling}
            onClick={() => {
              setEnabling(true);
              setError("");
              void onEnable!().catch(cause => setError(phoneRemoteErrorMessage(cause))).finally(() => setEnabling(false));
            }}>{enabling ? tr("正在启用…") : tr("启用手机遥控")}</button>}
          {onManage && <button type="button" disabled={disabled || enabling} onClick={onManage}>{tr("前往插件管理")}</button>}
          {!canEnableDirectly && !onManage && <p>{tr("请先在「插件」中启用「手机遥控」。")}</p>}
        </div>
      </div>
    </section>;
  }

  const parsedPort = parsePortInput(port);
  const portInvalid = port.trim() !== "" && parsedPort === null;
  const deviceCount = status?.devices.length ?? 0;
  const deviceLimitReached = deviceCount >= MAX_PHONE_DEVICES;
  const noAddress = status !== null && status.addresses.lan.length + status.addresses.tailscale.length === 0;

  const startPairing = () => void act(async () => {
    knownDeviceIdsRef.current = new Set((status?.devices ?? []).map(device => device.id));
    setCopyFeedback("");
    const issued = await newPhonePairing();
    setPairing(issued);
    setNow(Date.now());
  });

  const dismissPairing = () => {
    setPairing(null);
    setCopyFeedback("");
    void cancelPhonePairing().catch(() => undefined);
  };

  const copyPairingLink = async () => {
    if (!pairing) return;
    const copied = await copyTextToClipboard(pairing.link);
    setCopyFeedback(copied ? "copied" : "failed");
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopyFeedback(""), copied ? 1800 : 2800);
  };

  const submitPort = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!status || parsedPort === null || parsedPort === status.port) return;
    void act(async () => {
      try {
        const next = await savePhonePort(parsedPort);
        setStatus(next);
        setPort(String(next.port));
        setPairing(null);
        setCopyFeedback("");
      } catch (cause) {
        void readPhoneRemote().then(setStatus).catch(() => undefined);
        throw cause;
      }
    });
  };

  return <section className="xn-phone-remote" data-testid="phone-remote-settings">
    {error && <p className="xn-phone-remote__error" role="alert">{error}</p>}
    {status && <div className="xn-phone-remote__card">
      <div className="xn-phone-remote__state-row">
        <p className="xn-phone-remote__state" data-on={status.listening || undefined}>
          {status.listening
            ? tf("手机入口已开启：HTTPS 端口 {0}", [status.port])
            : !status.available
              ? tr("只有桌面版 Xueness 能开启手机入口。")
              : status.error
                ? tf("手机入口没有开启：{0}", [phoneDoorErrorMessage(status.error)])
                : tr("正在开启手机入口…")}
        </p>
        {status.available && !status.listening && (
          <button type="button" disabled={busy} onClick={() => void act(() => refresh())}>{tr("刷新状态")}</button>
        )}
      </div>
      <dl>
        <dt>{tr("局域网地址")}</dt>
        <dd>{status.addresses.lan.length ? status.addresses.lan.join("、") : tr("没有找到局域网地址")}</dd>
        <dt>{tr("Tailscale 地址")}</dt>
        <dd>{status.addresses.tailscale.length ? status.addresses.tailscale.join("、") : tr("未检测到 Tailscale（仅同一 Wi-Fi 可连；出门远程连接请安装 Tailscale）")}</dd>
        <dt>{tr("安全指纹 (SHA-256)")}</dt>
        <dd><code title={status.fingerprint ?? undefined}>{grouped(status.fingerprint)}</code></dd>
      </dl>
      <form className="xn-phone-remote__port" onSubmit={submitPort} noValidate>
        <label htmlFor="xn-phone-remote-port">{tr("端口")}</label>
        <input id="xn-phone-remote-port" type="text" inputMode="numeric" pattern="[0-9]*" value={port} disabled={busy}
          aria-invalid={portInvalid || undefined} onChange={event => setPort(event.currentTarget.value)} />
        <button type="submit" disabled={busy || parsedPort === null || parsedPort === status.port}>{tr("保存")}</button>
      </form>
      {portInvalid && <p className="xn-phone-remote__error" role="alert">{tr("端口号必须是 1024 到 65535 之间的整数。")}</p>}
      <p className="xn-phone-remote__hint">{tr("Windows 第一次会询问是否允许网络访问：只勾选「专用网络」，不要勾选「公用网络」。修改端口后需要重新配对手机；不要在路由器上把这个端口映射到公网，出门请用 Tailscale。")}</p>
    </div>}

    <div className="xn-phone-remote__card">
      <h3>{tr("配对一台手机")}</h3>
      {!pairing ? <>
        <p>{tr("在安卓手机上安装并打开 Xueness 遥控 App，点「扫码配对」，扫描下面生成的二维码（或复制配对链接粘贴）。二维码 5 分钟内有效，只能用一次。")}</p>
        {deviceLimitReached && <p className="xn-phone-remote__error" role="status">{tf("已配对手机数量已达上限（{0} 台），请先在下方移除不用的手机再配对。", [MAX_PHONE_DEVICES])}</p>}
        {noAddress && <p className="xn-phone-remote__error" role="status">{tr("当前电脑没有可用的局域网或 Tailscale 地址，请先连接网络后再生成二维码。")}</p>}
        <button type="button" className="xn-phone-remote__primary" disabled={busy || !status?.listening || deviceLimitReached || noAddress} onClick={startPairing}>
          {tr("生成配对二维码")}
        </button>
      </> : <div className="xn-phone-remote__pairing">
        <div className="xn-phone-remote__qr">
          <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(pairing.qrSvg)}`} alt={tr("配对二维码")} />
        </div>
        <div>
          <p>{left > 0 ? tf("剩余 {0} 秒", [left]) : tr("已过期，请重新生成。")}</p>
          <p>{tr("配对码")}：<code>{pairing.code}</code></p>
          <p className="xn-phone-remote__hint">{tr("如果手机不便扫码，点「复制配对链接」发到手机，在 App 里点「粘贴配对链接」导入。")}</p>
          <p className="xn-phone-remote__hint">{tr("二维码和配对链接等同于这台电脑的钥匙：只给自己的手机使用，不要截图外发。")}</p>
          <div className="xn-phone-remote__actions">
            {left > 0
              ? <button type="button" className="xn-phone-remote__primary" onClick={() => void copyPairingLink()}>
                  {copyFeedback === "copied" ? tr("已复制配对链接") : copyFeedback === "failed" ? tr("复制失败") : tr("复制配对链接")}
                </button>
              : <button type="button" className="xn-phone-remote__primary" disabled={busy || !status?.listening || deviceLimitReached || noAddress} onClick={startPairing}>
                  {tr("重新生成")}
                </button>}
            <button type="button" disabled={busy} onClick={dismissPairing}>{tr("取消")}</button>
          </div>
        </div>
      </div>}
    </div>

    <div className="xn-phone-remote__card">
      <h3>{tf("已配对的手机（{0}/{1}）", [deviceCount, MAX_PHONE_DEVICES])}</h3>
      <p className="xn-phone-remote__hint">{tr("配对的手机拥有与这台电脑相同的权限（包括完全访问与插件管理）。手机丢失或换机时，请立即在这里移除。")}</p>
      {!status?.devices.length ? <p>{tr("还没有配对的手机。")}</p> : <ul className="xn-phone-remote__devices">
        {status.devices.map(device => <li key={device.id}>
          <div>
            <strong>{device.name}</strong>
            <small>{tf("配对于 {0} · 最近使用 {1}{2}", [when(device.createdAt), when(device.lastSeenAt), device.lastAddress ? ` · ${device.lastAddress}` : ""])}</small>
          </div>
          {confirming === device.id
            ? <span>
                <button type="button" className="xn-phone-remote__danger" disabled={busy}
                  onClick={() => void act(async () => { setStatus(await revokePhone(device.id)); setConfirming(null); })}>{tr("确认移除")}</button>
                <button type="button" disabled={busy} onClick={() => setConfirming(null)}>{tr("取消")}</button>
              </span>
            : <button type="button" disabled={busy} onClick={() => setConfirming(device.id)}>{tr("移除")}</button>}
        </li>)}
      </ul>}
    </div>
  </section>;
}

export default PhoneRemoteSettings;
