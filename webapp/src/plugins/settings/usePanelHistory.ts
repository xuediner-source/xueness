/**
 * The workbench's visible panel with back / forward history across panels and
 * sessions. Split from `WorkbenchSecondaryPanels` so the container keeps it at
 * startup while the panel table loads when a secondary panel first opens.
 */
import { useEffect, useRef, useState } from "react";
import type { WorkbenchPanel } from "../../xuenessPluginRegistry";

export function usePanelHistory(activeId: string | null, setActiveId: (id: string | null) => void, busy: boolean) {
  const [panel, setPanel] = useState<WorkbenchPanel>("chat");
  const history = useRef<{ panel: WorkbenchPanel; activeId: string | null }[]>([{ panel: "chat", activeId: null }]);
  const historyCursor = useRef(0);
  const historyTarget = useRef<string | null>(null);
  const [historyPosition, setHistoryPosition] = useState({ cursor: 0, length: 1 });
  useEffect(() => {
    const key = `${panel}:${activeId ?? ""}`;
    if (historyTarget.current === key) { historyTarget.current = null; return; }
    const current = history.current[historyCursor.current];
    if (current.panel === panel && current.activeId === activeId) return;
    history.current = [...history.current.slice(0, historyCursor.current + 1), { panel, activeId }];
    historyCursor.current = history.current.length - 1;
    setHistoryPosition({ cursor: historyCursor.current, length: history.current.length });
  }, [panel, activeId]);
  const navigateHistory = (direction: number) => {
    const cursor = historyCursor.current + direction;
    const target = history.current[cursor];
    if (!target || busy) return;
    historyCursor.current = cursor;
    historyTarget.current = `${target.panel}:${target.activeId ?? ""}`;
    setPanel(target.panel); setActiveId(target.activeId);
    setHistoryPosition({ cursor, length: history.current.length });
  };
  return { panel, setPanel, historyPosition, navigateHistory };
}
