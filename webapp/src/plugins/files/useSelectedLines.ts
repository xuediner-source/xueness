import { useEffect, useState, type RefObject } from "react";

function lineAt(node: Node): Element | null {
  const own = (node instanceof Element ? node : node.parentElement)?.closest(".line");
  if (own) return own;
  // Between two lines: that newline belongs to the one before it.
  let before = node.previousSibling;
  while (before && !(before instanceof Element)) before = before.previousSibling;
  return before instanceof Element && before.matches(".line") ? before : null;
}

/** First and last line of the code selected inside `container`, or null. */
export function useSelectedLines(container: RefObject<HTMLElement | null>): readonly [number, number] | null {
  const [lines, setLines] = useState<readonly [number, number] | null>(null);
  useEffect(() => {
    let frame = 0;
    const read = () => {
      const selection = document.getSelection(), root = container.current;
      const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null;
      const first = range && root?.contains(range.commonAncestorContainer) ? lineAt(range.startContainer) : null;
      if (!range || !root || !first) return setLines(null);
      const from = [...root.querySelectorAll(".line")].indexOf(first) + 1;
      // A selection that ends at the start of a line does not include that line.
      const to = from + range.toString().replace(/\n$/u, "").split("\n").length - 1;
      setLines((old) => old?.[0] === from && old[1] === to ? old : [from, to]);
    };
    const onChange = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(read); };
    document.addEventListener("selectionchange", onChange);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("selectionchange", onChange); };
  }, [container]);
  return lines;
}
