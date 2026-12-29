/**
 * Xueness native entry.
 *
 * This is the Xueness-owned workbench, built on our own event protocol and data
 * layer. The web entry renders this application for every URL.
 */
// Layers (styles/layers.css) set precedence between these sheets; within a layer, a later import wins ties.
import "./styles.css";
import { lazy, Suspense } from "react";
import { t as tr } from "./i18n";
import { FeatureUnavailable, ServiceUnavailable, usePluginCatalog } from "./plugins/shared";
import { XuenessWorkbenchContainer } from "./XuenessWorkbenchContainer";
import { RegionBoundary } from "./ui/primitives";
import "./styles/workbench.css";
import "./styles/conversation.css";
import "./styles/composer-workspace.css";
import "./styles/composer-toolbar.css";
import "./styles/service-unavailable.css";
// Shared motion layer: time and easing for every appearance (colour stays in the appearance files).
import "./styles/motion.css";

const ConversationSharePage = lazy(() => import("./plugins/sessions/ConversationSharing").then(module => ({ default: module.ConversationSharePage })));

/** Base styling for the standalone workbench and lightweight disabled/home fallbacks
 * that may render before `styles/plugins.css` loads with the plugin manager chunk. */
const BASE_STYLE = `@layer base {
  html, body { margin: 0; padding: 0; height: 100%; }
  body { font-family: var(--font-sans); }
  #root { height: 100%; }
}
@layer components {
  .xn-feature-unavailable { width: min(600px, calc(100% - 48px)); margin: auto; padding: 28px; text-align: center; border: 1px solid var(--border); border-radius: var(--radius-lg, 10px); background: var(--bg-card); }
  .xn-feature-unavailable h2 { margin: 0 0 8px; font-size: 18px; }
  .xn-feature-unavailable p { margin: 0 0 18px; color: var(--fg-muted); font-size: 13px; }
  .xn-feature-unavailable button { padding: 8px 12px; border: 1px solid var(--border); border-radius: var(--radius-sm, 6px); color: var(--fg); background: var(--bg-hover); cursor: pointer; }
  .xn-plugin-home-entry { display: flex; align-items: center; gap: 10px; width: 100%; min-width: 0; margin: 0 0 14px; padding: 12px 14px; border: 1px dashed var(--border); border-radius: 12px; background: var(--bg-card); color: var(--fg-muted); text-align: left; font: inherit; cursor: pointer; }
  .xn-plugin-home-entry > span { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: 4px; }
  .xn-plugin-home-entry strong { color: var(--fg); font-size: 12px; font-weight: 550; }
  .xn-plugin-home-entry small { font-size: 10px; }
  .xn-plugin-home-entry:hover { background: var(--bg-hover); border-style: solid; }
  .xn-plugin-home-entry:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }
  .xn-conversation > .xn-plugin-home-entry { width: auto; margin: 8px 20px; }
}`;

/** The desktop application answers nobody but its own window; a browser that got the link of a share reads that one and nothing more. */
const LINK_ONLY = /desktop host authentication/iu;
function SharedOnly({ shareId }: { shareId: string }) {
  return <Suspense fallback={null}><ConversationSharePage shareId={shareId} /></Suspense>;
}
function ShareRouteGate({ shareId }: { shareId: string }) {
  const { pluginCatalogReady, pluginCatalogLoading, pluginCatalogError, serviceUnavailable, refreshPluginCatalog, isPluginEffective } = usePluginCatalog();
  if (!pluginCatalogReady) {
    return <p role="status" className="xn-view-loading">{tr("正在加载界面…")}</p>;
  }
  if (serviceUnavailable && LINK_ONLY.test(pluginCatalogError)) return <SharedOnly shareId={shareId} />;
  if (serviceUnavailable) return <ServiceUnavailable detail={pluginCatalogError} busy={pluginCatalogLoading} onRetry={() => void refreshPluginCatalog()} />;
  if (!isPluginEffective("sessions")) {
    return <FeatureUnavailable feature={tr("会话")} onManage={() => window.location.assign("/")} />;
  }
  return (
    <Suspense fallback={null}>
      <ConversationSharePage shareId={shareId} onImported={id => {
        window.location.assign(`/?session=${encodeURIComponent(id)}`);
      }} />
    </Suspense>
  );
}

export function XuenessApp() {
  const shareMatch = typeof window === 'undefined' ? null : /^\/share\/([^/]+)\/?$/u.exec(window.location.pathname);
  let shareId: string | null = null;
  if (shareMatch?.[1]) {
    try { shareId = decodeURIComponent(shareMatch[1]); } catch { shareId = null; }
  }
  return (
    <>
      <style>{BASE_STYLE}</style>
      <div className="xn-app" data-testid="xn-app">
        {/* The workbench owns the whole shell: sidebar + chat-first main area. */}
        <RegionBoundary onReload={() => window.location.reload()}>
          {shareId ? <ShareRouteGate shareId={shareId} /> : <XuenessWorkbenchContainer />}
        </RegionBoundary>
      </div>
    </>
  );
}
