import { useMemo, useState } from 'react';
import { t as tr, tf } from '../../i18n';
import { commandLines, type CommandLine, type CommandPiece } from './commandLines';

function Mark({ children, title }: { children: string; title?: string }) {
  return <mark className="xn-command-text__mark" title={title}>{children}</mark>;
}

function Piece({ piece }: { piece: CommandPiece }) {
  if (piece.kind === 'text') return <>{piece.text}</>;
  if (piece.kind === 'hidden') return <Mark title={tr('看不见的字符，可能让命令看起来跟实际不同')}>{piece.code}</Mark>;
  if (piece.kind === 'spaces') return <Mark>{tf('{0} 个空格', [piece.count])}</Mark>;
  return <Mark>{tf('中间还有 {0} 个字', [piece.count.toLocaleString()])}</Mark>;
}

function Line({ line }: { line: CommandLine }) {
  if (line.kind === 'blank') return <Mark>{tf('{0} 个空行', [line.count])}</Mark>;
  if (line.kind === 'cut') return <Mark>{tf('中间还有 {0} 行', [line.count])}</Mark>;
  return <>{line.pieces.map((piece, i) => <Piece key={i} piece={piece} />)}</>;
}

/** The command with its own line breaks. A long one shows how it starts and how it ends, and says what is left out. */
export function CommandText({ text }: { text: string }) {
  const [whole, setWhole] = useState(false);
  const { lines, shortened } = useMemo(() => commandLines(text, whole), [text, whole]);
  return <div className="xn-command-text" data-testid="command-text">
    <pre>{lines.map((line, i) => <span key={i} className="xn-command-text__line"><Line line={line} />{'\n'}</span>)}</pre>
    {(shortened || whole) && <button type="button" onClick={() => setWhole(value => !value)}>{tr(whole ? '收起' : '显示完整命令')}</button>}
  </div>;
}
