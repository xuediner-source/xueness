import React, { useRef, useState } from "react";
import { CheckCircle2, CloudDownload, Download, KeyRound, Plus, RefreshCw, Trash2, Upload, Wifi } from "lucide-react";
import { fetchSeedBundle, parsePairingString, testAndFetchModels } from "../api/magpieClient.ts";
import { normalizePersona, normalizeSettings } from "../engine/presets.ts";
import {
  dbDeletePersona,
  dbPutPersona,
  dbSaveGateway,
  dbSaveSettings,
  exportLocalBackup,
  importLocalBackup,
  importSeedBundleToLocal,
  type LibraryState,
} from "../engine/storage.ts";
import type { GatewayConfig, LocalBackupBundle, ThemeMode } from "../engine/types.ts";

interface Props {
  state: LibraryState;
  onRefresh: () => Promise<void>;
  notify: (msg: string) => void;
}

export function SettingsTab({ state, onRefresh, notify }: Props) {
  const [gw, setGw] = useState<GatewayConfig>(state.gateway);
  const [pairCode, setPairCode] = useState("");
  const [testing, setTesting] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [connInfo, setConnInfo] = useState<string>("");
  const [personaName, setPersonaName] = useState("");
  const [personaDesc, setPersonaDesc] = useState("");
  const backupInputRef = useRef<HTMLInputElement | null>(null);

  const persistGateway = async (next: GatewayConfig) => {
    setGw(next);
    await dbSaveGateway(next);
    await onRefresh();
  };

  const handleApplyPairing = async () => {
    try {
      const parsed = parsePairingString(pairCode);
      const next: GatewayConfig = {
        ...gw,
        lanUrl: parsed.lanUrl || gw.lanUrl,
        tailscaleUrl: parsed.tailscaleUrl || gw.tailscaleUrl,
        accessKey: parsed.accessKey,
      };
      await persistGateway(next);
      setPairCode("");
      notify("已解析并保存配对信息，请点击「测试连接并拉取模型」");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTestAndFetch = async () => {
    setTesting(true);
    setConnInfo("");
    try {
      const res = await testAndFetchModels(gw);
      const defaultModel = gw.defaultModel && res.models.some((m) => m.id === gw.defaultModel)
        ? gw.defaultModel
        : res.models[0]?.id || "";
      const next: GatewayConfig = {
        ...gw,
        defaultModel,
        cachedModels: res.models,
        lastCheckedAt: new Date().toISOString(),
      };
      await persistGateway(next);
      const viaLabel = res.via === "lan" ? "局域网直连" : "Tailscale 远程";
      const upStatus = res.health.upstream?.alive
        ? `上游 Magpie 在线 (${res.health.upstream.addr})`
        : "警告：中继在线但电脑 Magpie 未启动";
      const msg = `${viaLabel}成功 · 共获取 ${res.models.length} 个模型 · ${upStatus}`;
      setConnInfo(msg);
      notify(msg);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setConnInfo(`连接失败：${errMsg}`);
      notify(errMsg);
    } finally {
      setTesting(false);
    }
  };

  const handleSeedFromPc = async () => {
    setSeeding(true);
    try {
      await dbSaveGateway(gw);
      const bundle = await fetchSeedBundle(gw);
      const counts = await importSeedBundleToLocal(bundle);
      await onRefresh();
      notify(`已导入到手机本地：角色 ${counts.characters}、世界书 ${counts.worldbooks}、预设 ${counts.presets}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    } finally {
      setSeeding(false);
    }
  };

  const handleExportBackup = async () => {
    try {
      const bundle = await exportLocalBackup();
      const json = JSON.stringify(bundle, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `xueness-tavern-phone-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify("本地全量备份已生成下载");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const bundle = JSON.parse(await file.text()) as LocalBackupBundle;
      await importLocalBackup(bundle);
      await onRefresh();
      notify("备份恢复成功");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h2>网关与本地设置</h2>
          <p className="muted-hint">所有角色/存档均留在手机本地，仅推理请求发往电脑 Magpie 中继</p>
        </div>
      </div>

      <section className="settings-card form-stack">
        <div className="row-between">
          <h3>
            <Wifi size={16} style={{ verticalAlign: "middle", marginRight: 6 }} />
            电脑 Magpie 中继网关
          </h3>
          {gw.cachedModels.length > 0 && <span className="meta-pill">{gw.cachedModels.length} 个模型</span>}
        </div>

        <label className="field">
          <span>一键粘贴配对码（电脑中继控制台或 http://127.0.0.1:18425/pair）</span>
          <div className="row-inline">
            <input
              type="text"
              value={pairCode}
              placeholder="粘贴 xueness-relay://v1?lan=..."
              onChange={(e) => setPairCode(e.target.value)}
            />
            <button type="button" className="btn btn--sm" onClick={() => void handleApplyPairing()}>
              解析填入
            </button>
          </div>
        </label>

        <label className="field">
          <span>连接策略</span>
          <select
            value={gw.mode}
            onChange={(e) => void persistGateway({ ...gw, mode: e.target.value as GatewayConfig["mode"] })}
          >
            <option value="auto">自动切换（优先局域网 Wi-Fi，连不上切 Tailscale）</option>
            <option value="lan">仅使用家庭 Wi-Fi 局域网地址</option>
            <option value="tailscale">仅使用 Tailscale 远程地址</option>
          </select>
        </label>

        <label className="field">
          <span>局域网地址（LAN Wi-Fi）</span>
          <input
            type="url"
            value={gw.lanUrl}
            placeholder="http://192.168.0.100:18425"
            onChange={(e) => setGw({ ...gw, lanUrl: e.target.value })}
            onBlur={() => void persistGateway(gw)}
          />
        </label>

        <label className="field">
          <span>Tailscale 外网地址（可选，如 http://100.x.x.x:18425）</span>
          <input
            type="url"
            value={gw.tailscaleUrl}
            placeholder="http://100.x.x.x:18425"
            onChange={(e) => setGw({ ...gw, tailscaleUrl: e.target.value })}
            onBlur={() => void persistGateway(gw)}
          />
        </label>

        <label className="field">
          <span>
            <KeyRound size={12} style={{ verticalAlign: "middle", marginRight: 4 }} />
            访问密钥（Access Key）
          </span>
          <input
            type="text"
            value={gw.accessKey}
            placeholder="xn-xxxxxxxx-xxxxxxxx"
            onChange={(e) => setGw({ ...gw, accessKey: e.target.value })}
            onBlur={() => void persistGateway(gw)}
          />
        </label>

        <button type="button" className="btn btn--primary" disabled={testing} onClick={() => void handleTestAndFetch()}>
          <RefreshCw size={15} />
          <span>{testing ? "测试连接中..." : "测试连接并拉取 Magpie 模型"}</span>
        </button>

        {connInfo && (
          <div className={connInfo.startsWith("连接失败") ? "error-box" : "ok-box"}>
            <CheckCircle2 size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
            <span>{connInfo}</span>
          </div>
        )}

        <label className="field">
          <span>全局默认模型（Magpie）</span>
          <select
            value={gw.defaultModel}
            onChange={(e) => void persistGateway({ ...gw, defaultModel: e.target.value })}
          >
            {gw.cachedModels.length === 0 && <option value="">请先拉取模型列表</option>}
            {gw.cachedModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className="settings-card form-stack">
        <h3>从电脑酒馆单向导入素材</h3>
        <p className="muted-hint">
          一次性把电脑 Xueness 酒馆里的角色卡、世界书和预设复制到手机本地（独立存储，不改电脑数据、不同步对话存档）。
        </p>
        <button type="button" className="btn" disabled={seeding} onClick={() => void handleSeedFromPc()}>
          <CloudDownload size={15} />
          <span>{seeding ? "正在从电脑拉取..." : "一键导入电脑角色卡 / 世界书 / 预设"}</span>
        </button>
      </section>

      <section className="settings-card form-stack">
        <h3>玩家默认人设（可选）</h3>
        <div className="row-inline">
          <input
            type="text"
            value={personaName}
            placeholder="人设名称（如 沈昭宁）"
            onChange={(e) => setPersonaName(e.target.value)}
          />
          <button
            type="button"
            className="btn btn--sm btn--primary"
            onClick={async () => {
              if (!personaName.trim()) return;
              const p = normalizePersona({ name: personaName, description: personaDesc }, new Date().toISOString());
              await dbPutPersona(p);
              setPersonaName("");
              setPersonaDesc("");
              await onRefresh();
              notify(`已保存人设「${p.name}」`);
            }}
          >
            <Plus size={14} />
            <span>添加</span>
          </button>
        </div>
        <textarea
          rows={2}
          value={personaDesc}
          placeholder="人设简介（留空则会从首轮建卡信息中自动识别玩家姓名）"
          onChange={(e) => setPersonaDesc(e.target.value)}
        />
        {state.personas.map((u) => {
          const isDef = state.settings.activePersonaId === u.id;
          return (
            <div key={u.id} className="mem-item">
              <strong style={{ flex: 1 }}>{u.name}</strong>
              <button
                type="button"
                className={`btn btn--sm ${isDef ? "btn--primary" : ""}`}
                onClick={async () => {
                  await dbSaveSettings(normalizeSettings({ activePersonaId: isDef ? null : u.id }, state.settings));
                  await onRefresh();
                }}
              >
                {isDef ? "默认中" : "设为默认"}
              </button>
              <button
                type="button"
                className="mini-icon-btn"
                onClick={async () => {
                  await dbDeletePersona(u.id);
                  await onRefresh();
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          );
        })}
      </section>

      <section className="settings-card form-stack">
        <h3>外观与手机本地数据备份</h3>
        <label className="field">
          <span>主题模式</span>
          <select
            value={state.settings.theme || "system"}
            onChange={async (e) => {
              await dbSaveSettings(normalizeSettings({ theme: e.target.value as ThemeMode }, state.settings));
              await onRefresh();
            }}
          >
            <option value="system">跟随系统</option>
            <option value="dark">深色夜间</option>
            <option value="light">浅色日间</option>
          </select>
        </label>
        <div className="row-2">
          <button type="button" className="btn" onClick={() => void handleExportBackup()}>
            <Download size={15} />
            <span>导出全量备份</span>
          </button>
          <input ref={backupInputRef} type="file" accept=".json,application/json" hidden onChange={(e) => void handleImportBackup(e)} />
          <button type="button" className="btn" onClick={() => backupInputRef.current?.click()}>
            <Upload size={15} />
            <span>从备份恢复</span>
          </button>
        </div>
      </section>
    </div>
  );
}
