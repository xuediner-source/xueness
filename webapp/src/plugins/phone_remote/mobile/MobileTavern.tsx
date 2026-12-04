/**
 * The Tavern on the phone: the plugin's own lobby (characters, saves, presets), loaded from the desktop like the
 * workbench loads it. Starting or opening a story opens it as a conversation on the phone.
 */
import React, { Suspense } from "react";
import { ChevronLeft } from "lucide-react";
import { t as tr } from "../../../i18n";
import { optionalComponent } from "../../extensions/optionalFrontend";
import { createSession } from "../../sessions/sessionWriteApi";
import { runChoices, type ComposerCatalog, type MobileChoices } from "./mobileApi";

type TavernRef = { plugin: "tavern"; id: string };
const TavernPanel = optionalComponent<{ onStart(text: string): void; onStartSession?(text: string, ref: TavernRef, modelId?: string | null): Promise<boolean>;
  onOpenSession?(id: string, modelId?: string | null): void; onExit?(): void }>("tavern", "TavernPanel");

export function MobileTavern({ catalog, choices, onBack, onOpenSession }: {
  catalog: ComposerCatalog | null; choices: MobileChoices | null; onBack(): void; onOpenSession(id: string): void;
}): React.JSX.Element {
  // A story starts in the desktop's default workspace with the model its save chose (else the phone's choice).
  const start = async (text: string, ref: TavernRef, modelId?: string | null): Promise<boolean> => {
    const root = catalog?.root;
    const chosen = catalog?.models.find(model => model.configured && model.id === modelId);
    const base = chosen && choices ? { ...choices, providerId: chosen.id, model: chosen.model, effort: "" } : choices;
    if (!root || !base) return false;
    const result = await createSession(text, runChoices(base), { root, plugin_ref: ref }, onOpenSession);
    return result.ok;
  };
  return <div className="xn-m-tavern">
    <header className="xn-m-bar">
      <button type="button" className="xn-m-icon" onClick={onBack} aria-label={tr("返回")}><ChevronLeft size={22} aria-hidden="true" /></button>
      <strong className="xn-m-bar__title">{tr("酒馆")}</strong>
    </header>
    <div className="xn-m-tavern__body">
      <Suspense fallback={<p className="xn-m-muted" role="status">{tr("正在加载酒馆…")}</p>}>
        <TavernPanel onStart={() => onBack()} onStartSession={start} onOpenSession={id => onOpenSession(id)} onExit={onBack} />
      </Suspense>
    </div>
  </div>;
}
