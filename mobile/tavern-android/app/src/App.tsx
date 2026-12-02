import React, { useCallback, useEffect, useState } from "react";
import { BookOpen, MessageSquare, Settings, Sliders, Users } from "lucide-react";
import { CharactersTab } from "./components/CharactersTab.tsx";
import { ChatView } from "./components/ChatView.tsx";
import { PresetsTab } from "./components/PresetsTab.tsx";
import { SettingsTab } from "./components/SettingsTab.tsx";
import { WorldbooksTab } from "./components/WorldbooksTab.tsx";
import { loadLibraryState, type LibraryState } from "./engine/storage.ts";

type TabId = "chat" | "characters" | "worldbooks" | "presets" | "settings";

export function App() {
  const [tab, setTab] = useState<TabId>("chat");
  const [state, setState] = useState<LibraryState | null>(null);
  const [activePlaythroughId, setActivePlaythroughId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  const refresh = useCallback(async () => {
    const next = await loadLibraryState();
    setState(next);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const mode = state?.settings.theme || "system";
    const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
    const dark = mode === "dark" || (mode === "system" && prefersDark);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [state?.settings.theme]);

  if (!state) {
    return (
      <div className="splash-screen">
        <div>Xueness 酒馆 · 加载本地资料库...</div>
      </div>
    );
  }

  const inActiveChat = tab === "chat" && activePlaythroughId !== null && state.playthroughs.some((p) => p.id === activePlaythroughId);

  return (
    <div className="app-root">
      <main className="app-main">
        {tab === "chat" && (
          <ChatView
            state={state}
            activePlaythroughId={activePlaythroughId}
            onSelectPlaythrough={setActivePlaythroughId}
            onRefresh={refresh}
            notify={notify}
          />
        )}
        {tab === "characters" && (
          <CharactersTab
            state={state}
            onRefresh={refresh}
            onStartChat={(ptId) => {
              setActivePlaythroughId(ptId);
              setTab("chat");
            }}
            notify={notify}
          />
        )}
        {tab === "worldbooks" && <WorldbooksTab state={state} onRefresh={refresh} notify={notify} />}
        {tab === "presets" && <PresetsTab state={state} onRefresh={refresh} notify={notify} />}
        {tab === "settings" && <SettingsTab state={state} onRefresh={refresh} notify={notify} />}
      </main>

      {!inActiveChat && (
        <nav className="bottom-nav" aria-label="主导航">
          <button type="button" className={tab === "chat" ? "nav-btn nav-btn--active" : "nav-btn"} onClick={() => setTab("chat")}>
            <MessageSquare size={19} />
            <span>对话</span>
          </button>
          <button type="button" className={tab === "characters" ? "nav-btn nav-btn--active" : "nav-btn"} onClick={() => setTab("characters")}>
            <Users size={19} />
            <span>角色</span>
          </button>
          <button type="button" className={tab === "worldbooks" ? "nav-btn nav-btn--active" : "nav-btn"} onClick={() => setTab("worldbooks")}>
            <BookOpen size={19} />
            <span>世界书</span>
          </button>
          <button type="button" className={tab === "presets" ? "nav-btn nav-btn--active" : "nav-btn"} onClick={() => setTab("presets")}>
            <Sliders size={19} />
            <span>预设</span>
          </button>
          <button type="button" className={tab === "settings" ? "nav-btn nav-btn--active" : "nav-btn"} onClick={() => setTab("settings")}>
            <Settings size={19} />
            <span>设置</span>
          </button>
        </nav>
      )}

      {toast && <div className="toast-banner">{toast}</div>}
    </div>
  );
}
