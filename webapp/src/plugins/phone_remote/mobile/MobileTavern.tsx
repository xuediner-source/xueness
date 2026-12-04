/**
 * The Tavern on the phone: the plugin's own lobby (characters, saves, presets), loaded from the desktop like the
 * workbench loads it. Starting or opening a story opens it as a conversation on the phone.
 */
import React, { Suspense, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { t as tr, useLocale } from "../../../i18n";
import { optionalComponent } from "../../extensions/optionalFrontend";
import { createSession } from "../../sessions/sessionWriteApi";
import {
  detectPhoneAuthBlock,
  localizeMobileError,
  runChoices,
  type ComposerCatalog,
  type MobileChoices,
  type PhoneAuthBlock,
} from "./mobileApi";
import { MobileErrorBoundary } from "./MobileControls";

type TavernRef = { plugin: "tavern"; id: string };
const TavernPanel = optionalComponent<{
  onStart(text: string): void;
  onStartSession?(text: string, ref: TavernRef, modelId?: string | null): Promise<boolean>;
  onOpenSession?(id: string, modelId?: string | null): void;
  onExit?(): void;
}>("tavern", "TavernPanel");

export function MobileTavern({
  catalog,
  choices,
  onBack,
  onOpenSession,
  onAuthBlock,
}: {
  catalog: ComposerCatalog | null;
  choices: MobileChoices | null;
  onBack(): void;
  onOpenSession(id: string): void;
  onAuthBlock?: (block: PhoneAuthBlock) => void;
}): React.JSX.Element {
  useLocale();
  const [error, setError] = useState("");
  // A story starts in the desktop's default workspace with the model its save chose (else the phone's choice).
  const start = async (text: string, ref: TavernRef, modelId?: string | null): Promise<boolean> => {
    setError("");
    const root = catalog?.root;
    if (!root) { setError(tr("电脑上还没有选择工作区。")); return false; }
    const chosen = catalog?.models.find(model => model.configured && model.id === modelId);
    const base = chosen && choices ? { ...choices, providerId: chosen.id, model: chosen.model, effort: "" } : choices;
    if (!base) { setError(tr("电脑上还没有可用的模型，请先在电脑上配置模型。")); return false; }
    const safeBase: MobileChoices = base.permission === "yolo" ? { ...base, permission: "build" } : base;
    try {
      const result = await createSession(text, runChoices(safeBase, false), { root, plugin_ref: ref }, onOpenSession);
      if (!result.ok) {
        const block = detectPhoneAuthBlock(result.error);
        if (block && onAuthBlock) { onAuthBlock(block); return false; }
        setError(localizeMobileError(result.error));
      }
      return result.ok;
    } catch (cause) {
      const block = detectPhoneAuthBlock(cause);
      if (block && onAuthBlock) { onAuthBlock(block); return false; }
      setError(localizeMobileError(cause));
      return false;
    }
  };

  return <div className="xn-m-tavern">
    <header className="xn-m-bar">
      <button type="button" className="xn-m-icon" onClick={onBack} aria-label={tr("返回")}><ChevronLeft size={22} aria-hidden="true" /></button>
      <strong className="xn-m-bar__title">{tr("酒馆")}</strong>
    </header>
    {error && <p className="xn-m-error" role="alert">{error}</p>}
    <div className="xn-m-tavern__body">
      <MobileErrorBoundary resetKey="tavern-panel" onBack={onBack}>
        <Suspense fallback={<p className="xn-m-muted" role="status">{tr("正在加载酒馆…")}</p>}>
          <TavernPanel onStart={() => onBack()} onStartSession={start} onOpenSession={id => onOpenSession(id)} onExit={onBack} />
        </Suspense>
      </MobileErrorBoundary>
    </div>
  </div>;
}
