/**
 * Whether the main area belongs to a plugin's own space: its page (the Tavern's lobby, the ComfyUI studio) or a chat
 * the Tavern's stage draws (`presentation.stage`). The space stays while the next chat of the Tavern
 * loads (one started or picked from the stage), so the workbench never flashes in between; it ends as soon as
 * the workbench is asked for (another panel, a new task) or the chat that loaded is not the Tavern's.
 */
import { useEffect, useState } from "react";
import type { WorkbenchPanel } from "../../xuenessPluginRegistry";
import type { ConversationPresentation } from "./conversationTypes";

type SpaceInput = {
  panel: WorkbenchPanel;
  activeId: string | null;
  session: { id: string; presentation?: ConversationPresentation | null } | null;
  /** A plugin with a space of its own and sessions are effective, and its panel may show. */
  effective: boolean;
  /** The panel that is that plugin's page. */
  page: WorkbenchPanel | null;
};

export function usePluginSpace({ panel, activeId, session, effective, page }: SpaceInput): { space: boolean; stage: ConversationPresentation | null } {
  const [held, setHeld] = useState(false);
  const loaded = session && session.id === activeId ? session : null;
  const stage = effective && panel === "chat" && loaded?.presentation?.stage === true ? loaded.presentation : null;
  const loading = panel === "chat" && activeId !== null && loaded === null;
  const lobby = effective && page !== null && panel === page, keepsChats = panel === "tavern";
  useEffect(() => {
    if (lobby && keepsChats || stage) setHeld(true);
    else if (!effective || !loading) setHeld(false);
  }, [lobby, keepsChats, stage !== null, effective, loading]); // eslint-disable-line react-hooks/exhaustive-deps
  return { space: lobby || stage !== null || (effective && held && loading), stage };
}
