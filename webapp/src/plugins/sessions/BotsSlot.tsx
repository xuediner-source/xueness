/** Places the workbench lends the ensemble plugin: the bots in the sidebar, the name above a bot's conversation, its details beside it. */
import React, { Suspense } from "react";
import type { SessionSummary, WorkbenchSession } from "../../xuenessWorkbench";
import { optionalComponent } from "../extensions/optionalFrontend";

const Sidebar = optionalComponent<{ sessions: { id: string; unread?: boolean }[]; activeId: string | null; page: boolean; onOpen(id: string): void; onPage(): void }>("ensemble", "BotsSidebar");
const Header = optionalComponent<{ sessionId: string; name: string; url: string | null; running: boolean; detailsOpen: boolean; onDetails(): void; onPage(): void }>("ensemble", "BotChatHeader");
const Details = optionalComponent<{ sessionId: string; files: string[]; onOpenFile?(path: string): void; onBrowseFiles?(): void; onOpen(id: string): void; onPage(): void; onClose(): void }>("ensemble", "BotDetails");

const Asked = optionalComponent<{ sessionId: string; children?: React.ReactNode }>("ensemble", "BotAsked");

/** A package that does not load leaves its place empty; the workbench around it goes on. */
class Quiet extends React.Component<{ fallback?: React.ReactNode; children: React.ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  override render(): React.ReactNode { return this.state.failed ? this.props.fallback ?? null : this.props.children; }
}

/** A conversation with one of the plugin's bots, while the plugin is on. */
export const isBotChat = (session: Pick<WorkbenchSession, "presentation"> | null | undefined, isPluginEffective: (id: string) => boolean): boolean => session?.presentation?.look === "bot" && isPluginEffective("ensemble");
/** Conversations a plugin lists in a place of its own are not among the projects while it is on. */
export const listedElsewhere = (item: Pick<SessionSummary, "plugin">, isPluginEffective: (id: string) => boolean): boolean => (item.plugin === "tavern" || item.plugin === "ensemble") && isPluginEffective(item.plugin);

export function BotsInSidebar({ sessions, activeId, page, onOpen, onPage }: { sessions: SessionSummary[]; activeId: string | null; page: boolean; onOpen(id: string): void; onPage(): void }) {
  const own = sessions.filter(item => item.plugin === "ensemble").map(item => ({ id: item.id, unread: item.unread === true }));
  return <Quiet><Suspense fallback={null}><Sidebar sessions={own} activeId={activeId} page={page} onOpen={onOpen} onPage={onPage} /></Suspense></Quiet>;
}
export function BotHeader({ session, running, detailsOpen, onDetails, onPage }: { session: WorkbenchSession; running: boolean; detailsOpen: boolean; onDetails(): void; onPage(): void }) {
  const { name, avatarUrl } = session.presentation!.assistant, plain = <h2>{name}</h2>;
  return <Quiet fallback={plain}><Suspense fallback={plain}><Header sessionId={session.id} name={name} url={avatarUrl} running={running} detailsOpen={detailsOpen} onDetails={onDetails} onPage={onPage} /></Suspense></Quiet>;
}
/** Three answers instead of the bench's six; its card (`children`) stays until the package has one. */
export function BotApprovals({ sessionId, children }: { sessionId: string; children: React.ReactNode }) {
  return <Quiet fallback={children}><Suspense fallback={children}><Asked sessionId={sessionId}>{children}</Asked></Suspense></Quiet>;
}
export function BotPane({ session, onOpenFile, onBrowseFiles, onOpen, onPage, onClose }: { session: WorkbenchSession; onOpenFile?(path: string): void; onBrowseFiles?(): void; onOpen(id: string): void; onPage(): void; onClose(): void }) {
  return <Quiet><Suspense fallback={null}><Details sessionId={session.id} files={[...new Set(session.changed_files ?? [])]} onOpenFile={onOpenFile} onBrowseFiles={onBrowseFiles} onOpen={onOpen} onPage={onPage} onClose={onClose} /></Suspense></Quiet>;
}
