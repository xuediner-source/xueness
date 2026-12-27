import { useMemo, useRef } from 'react';
import { canOpenFiles, canRevealFiles, openFile, revealFile } from '../desktop/projectExplorer';
import type { FileActions } from './fileActions';
import { resolveFileReference } from './fileReference';

type Input = {
  activeId: string | null;
  session: { root?: string; remote_connection?: unknown } | null | undefined;
  filesPanel: { files: readonly { path: string }[]; handleSelectFile: (path: string) => Promise<void> };
  isPluginEffective: (id: string) => boolean;
  setPanel: (panel: 'files' | 'chat') => void;
  appendTextToComposer: (sessionId: string | null, text: string) => void;
};
/** What the workbench can do with a file of the open task; null where its files are not at hand. */
export function useFileActions(input: Input): FileActions | null {
  const { activeId, session, filesPanel, isPluginEffective } = input, now = useRef(input);
  now.current = input;
  const root = session?.root, enabled = !!activeId && !!session && !session.remote_connection && isPluginEffective('files'), desktop = enabled && !!root && isPluginEffective('desktop'), reveal = desktop && canRevealFiles(), open = desktop && canOpenFiles();
  const files = useMemo(() => filesPanel.files.map(file => file.path), [filesPanel.files]);
  return useMemo(() => enabled ? {
    sessionId: activeId!, root, files,
    resolve: reference => resolveFileReference(reference, root, files),
    openPanel: path => { void now.current.filesPanel.handleSelectFile(path); now.current.setPanel('files'); },
    quote: text => { now.current.appendTextToComposer(activeId, text); now.current.setPanel('chat'); },
    ...reveal ? { reveal: (path: string) => revealFile(root!, path) } : {}, ...open ? { openWith: (path: string) => openFile(root!, path) } : {},
  } : null, [enabled, activeId, root, files, reveal, open]);
}
