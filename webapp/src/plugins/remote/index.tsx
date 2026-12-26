import { useEffect, useRef, useState } from "react";
import { del, get, post } from "../../xuenessApi";
import { t as tr, tf } from "../../i18n";
import { IconRefresh } from "../../ui/icons";
import { connectionProblem } from "./remoteFailure";
import "../../styles/operations.css";
import "./remote-connections.css";

type Connection = { id: string; host: string; user: string; port: number; directory: string; digest: string };
type ConnectionFields = { id: string; host: string; user: string; port: number; directory: string };

const blank = (): ConnectionFields => ({ id: "", host: "", user: "", port: 22, directory: "." });

const FIELDS = {
  id: ["连接名称", "office"],
  host: ["主机地址", "example.internal"],
  user: ["SSH 用户", "deploy"],
  directory: ["远程目录", "~/projects/app"],
} as const;

export function parseRemoteConnections(payload: unknown): Connection[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Invalid remote connections response");
  const rows = (payload as Record<string, unknown>).connections;
  if (!Array.isArray(rows)) throw new Error("Invalid remote connections response");
  return rows.map(row => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("Invalid remote connections response");
    const value = row as Record<string, unknown>;
    const port = value.port === undefined ? 22 : value.port;
    const directory = value.directory === undefined ? "." : value.directory;
    if (typeof value.id !== "string" || typeof value.host !== "string" || typeof value.user !== "string"
      || typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535
      || typeof directory !== "string" || typeof value.digest !== "string") {
      throw new Error("Invalid remote connections response");
    }
    return { id: value.id, host: value.host, user: value.user, port, directory, digest: value.digest };
  });
}

export function RemoteConnections({ onUse }: { onUse: (id: string) => void }) {
  const [items, setItems] = useState<Connection[]>([]);
  const [fields, setFields] = useState(blank);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [leaving, setLeaving] = useState<string | null>(null);
  const mounted = useRef(false);
  const lifecycleGeneration = useRef(0);
  const refreshSequence = useRef(0);

  const isCurrent = (generation: number) => mounted.current && lifecycleGeneration.current === generation;
  const refresh = async (generation = lifecycleGeneration.current) => {
    if (!isCurrent(generation)) return;
    const sequence = ++refreshSequence.current;
    const payload = await get<unknown>("/api/remote");
    const connections = parseRemoteConnections(payload);
    if (isCurrent(generation) && sequence === refreshSequence.current) setItems(connections);
  };

  useEffect(() => {
    mounted.current = true;
    const generation = ++lifecycleGeneration.current;
    setLoading(true);
    refresh(generation)
      .catch(reason => { if (isCurrent(generation)) setError(reason instanceof Error ? reason.message : String(reason)); })
      .finally(() => { if (isCurrent(generation)) setLoading(false); });
    return () => { mounted.current = false; lifecycleGeneration.current += 1; refreshSequence.current += 1; };
  }, []);

  const save = async () => {
    const generation = lifecycleGeneration.current;
    if (!isCurrent(generation)) return;
    const wrong = connectionProblem(fields);
    if (wrong) { setNotice(""); setError(wrong); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      await post("/api/remote", fields);
      if (!isCurrent(generation)) return;
      await refresh(generation);
      if (isCurrent(generation)) setNotice(tr("连接已保存"));
    } catch (reason) {
      if (isCurrent(generation)) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (isCurrent(generation)) setBusy(false);
    }
  };

  const remove = async (id: string) => {
    const generation = lifecycleGeneration.current;
    if (!isCurrent(generation)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await del(`/api/remote/${encodeURIComponent(id)}`);
      if (!isCurrent(generation)) return;
      setLeaving(null);
      if (fields.id === id) setFields(blank());
      await refresh(generation);
      if (isCurrent(generation)) setNotice(tf("已删除连接「{0}」", [id]));
    } catch (reason) {
      if (isCurrent(generation)) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (isCurrent(generation)) setBusy(false);
    }
  };

  const field = (key: keyof typeof FIELDS, hint?: string) => {
    const [label, placeholder] = FIELDS[key];
    return <label>{tr(label)}
      <input aria-label={tr(label)} placeholder={placeholder} required disabled={busy} value={fields[key]} onChange={event => setFields({ ...fields, [key]: event.target.value })} />
      {hint && <small>{hint}</small>}
    </label>;
  };
  return <section className="xn-operations" data-testid="remote-connections">
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="xn-model-layout">
      <div className="xn-model-library" aria-busy={loading}>
        <div className="xn-operation-section-heading">
          <h3>{tr("已保存的连接")}</h3>
          <button type="button" aria-label={tr("刷新连接列表")} disabled={loading || busy} onClick={() => { const generation = lifecycleGeneration.current; void refresh(generation).catch(reason => { if (isCurrent(generation)) setError(reason instanceof Error ? reason.message : String(reason)); }); }}>
            <IconRefresh size={14} />
          </button>
        </div>
        {loading && <p role="status">{tr("正在加载连接…")}</p>}
        {!loading && !items.length && <p className="xn-ssh-empty">{tr("还没有保存的连接。填好表单，保存第一个。")}</p>}
        {items.map(item => <article key={item.id} className="xn-operation-card xn-ssh-row" data-editing={fields.id === item.id || undefined}>
          <h3>{item.id}</h3>
          <p>{item.user}@{item.host}:{item.port}</p>
          <code>{item.directory}</code>
          <div className="xn-operations-actions">
            <button type="button" disabled={busy} onClick={() => setFields({ id: item.id, host: item.host, user: item.user, port: item.port ?? 22, directory: item.directory ?? "." })}>{tr("编辑")}</button>
            <button type="button" className="xn-operation-primary" disabled={busy} onClick={() => onUse(item.id)}>{tr("用于新任务")}</button>
            <button type="button" disabled={busy} aria-label={tf("删除连接 {0}", [item.id])} aria-expanded={leaving === item.id} onClick={() => setLeaving(leaving === item.id ? null : item.id)}>{tr("删除")}</button>
          </div>
          {leaving === item.id && <div role="group" className="xn-ssh-row__leave" aria-label={tf("删除连接 {0}", [item.id])}>
            <p>{tr("只删除这条连接记录，主机上的文件和会话都不动。")}</p>
            <div className="xn-operations-actions">
              <button type="button" className="xn-operation-danger" disabled={busy} onClick={() => void remove(item.id)}>{tr("确定删除")}</button>
              <button type="button" disabled={busy} onClick={() => setLeaving(null)}>{tr("取消")}</button>
            </div>
          </div>}
        </article>)}
      </div>
      <form className="xn-operation-card xn-model-editor xn-ssh-form" onSubmit={event => { event.preventDefault(); void save(); }}>
        <h3>{tr("连接详情")}</h3>
        {field("id")}
        <div className="xn-ssh-address">
          {field("host")}
          <label>{tr("端口")}
            <input type="number" min={1} max={65535} required aria-label={tr("端口")} disabled={busy} value={fields.port} onChange={event => setFields({ ...fields, port: Number(event.target.value) })} />
          </label>
        </div>
        {field("user")}
        {field("directory", tr("可以用 ~，例如 ~/projects/app。只写一个点，就是登录后所在的文件夹。"))}
        <div className="xn-operations-actions">
          <button className="xn-operation-primary" disabled={busy}>{tr("保存连接")}</button>
          <button type="button" disabled={busy} onClick={() => { setFields(blank()); setError(""); setNotice(""); }}>{tr("清空表单")}</button>
        </div>
      </form>
    </div>
  </section>;
}
