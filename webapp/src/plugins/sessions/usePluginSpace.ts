/**
 * Whether the main area belongs to the Tavern's own space: its lobby (the `tavern` panel) or one of its chats,
 * which the Tavern's stage draws (`presentation.stage`). The space stays while the next chat of the Tavern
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
  /** The Tavern and sessions are effective and its panel may show. */
  effective: boolean;
};

export function usePluginSpace({ panel, activeId, session, effective }: SpaceInput): { space: boolean; stage: ConversationPresentation | null } {
  const [held, setHeld] = useState(false);
  const loaded = session && session.id === activeId ? session : null;
  const stage = effective && panel === "chat" && loaded?.presentation?.stage === true ? loaded.presentation : null;
  const loading = panel === "chat" && activeId !== null && loaded === null;
  const lobby = effective && panel === "tavern";
  useEffect(() => {
    if (lobby || stage) setHeld(true);
    else if (!effective || !loading) setHeld(false);
  }, [lobby, stage !== null, effective, loading]); // eslint-disable-line react-hooks/exhaustive-deps
  return { space: lobby || stage !== null || (effective && held && loading), stage };
}
