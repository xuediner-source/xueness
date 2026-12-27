import { useContext, type ReactNode } from 'react';
import { tf } from '../../i18n';
import { FileReferenceContext } from './fileReference';
import './file-view.css';

/** A file named in a row that itself opens something: a click on the name shows the file, a click beside it does what the row does. */
export function OpenableFile({ path, children }: { path: string; children: ReactNode }) {
  const host = useContext(FileReferenceContext), target = host?.resolve({ path: path.replaceAll('\\', '/') }) ?? null;
  if (!host || !target) return <>{children}</>;
  return <button type="button" className="xn-file-open" aria-label={tf('打开 {0}', [target.path])} onClick={event => { event.preventDefault(); event.stopPropagation(); host.open(target); }}>{children}</button>;
}
