/** A Tavern story on the phone, drawn by the Tavern's own stage with the phone's transcript and notices inside. */
import React, { Suspense, useState, type ReactNode } from "react";
import { optionalComponent } from "../../extensions/optionalFrontend";

type Speaker = { name: string; avatar?: string | null };
export type StagePresentation = { plugin: string; assistant: Speaker; user: Speaker | null; reply?: { statusPanel: boolean; suggestions: boolean } | null };
type StageProps = {
  sessionId: string; title: string; presentation: StagePresentation; timeline: ReactNode; notices: ReactNode;
  running: boolean; stopping: boolean; disabled: boolean; sendDisabled: boolean; modelLabel: string | null; error: string;
  draft: string; setDraft(text: string): void; send(text: string): Promise<boolean>; stop(): void;
  openSession(id: string, modelId?: string | null): void; openLibrary(): void; exit(): void;
};
const ChatStage = optionalComponent<StageProps>("tavern", "ChatStage");

export function MobileStage(props: Omit<StageProps, "draft" | "setDraft"> & { fallback: ReactNode }): React.JSX.Element {
  // On a phone the stage opens on the story itself: the stories list and the memory panel start closed (the Tavern
  // remembers them per origin, and the phone door is its own origin).
  useState(() => { try { localStorage.setItem("xn-tavern:stories", "closed"); localStorage.setItem("xn-tavern:memory", "closed"); } catch { /* optional */ } return true; });
  const [draft, setDraft] = useState("");
  const { fallback, ...stage } = props;
  return <div className="xn-m-stage">
    <Suspense fallback={fallback}><ChatStage {...stage} draft={draft} setDraft={setDraft}
      send={async text => { const ok = await stage.send(text); if (ok) setDraft(""); return ok; }} /></Suspense>
  </div>;
}
