import type { BrowserIndicator } from './browserSessionRegistry';

/** What is done there besides pointing and clicking, in signs that need no translation. */
const SIGNS: Readonly<Record<string, string>> = { fill: 'Aa…', type: 'Aa…', fill_form: 'Aa…', select: '▾', scroll: '↕', upload: '⇪' };

/**
 * Where the model works in the live picture of a page: the same pointer with its electron that the desktop draws into the
 * page itself (desktop/src/iab-cursor.cjs). It glides from step to step; its orbit closes anew at every one.
 */
export function BrowserPointer({ indicator, width, height }: { indicator: BrowserIndicator; width: number; height: number }) {
  const percent = (value: number, whole: number) => `${Math.min(100, Math.max(0, (value / whole) * 100))}%`;
  const sign = SIGNS[indicator.type];
  return (
    <div className="xn-browser-pointer" style={{ left: percent(indicator.x, width), top: percent(indicator.y, height) }} aria-hidden="true" data-kind={indicator.type}>
      <svg key={indicator.at} className="xn-browser-pointer__orbit" viewBox="0 0 64 64">
        <g transform="rotate(-24 32 32)">
          <ellipse className="xn-browser-pointer__halo" cx="32" cy="32" rx="24" ry="10" />
          <ellipse cx="32" cy="32" rx="24" ry="10" />
          <circle r="3.4" />
        </g>
      </svg>
      <svg className="xn-browser-pointer__arrow" viewBox="0 0 27 27"><path d="M3 2v18.2l4.7-4.2 3 7 3.2-1.4-3-6.8 6.4-.3z" /></svg>
      {sign && <span key={`${indicator.at}-sign`} className="xn-browser-pointer__sign">{sign}</span>}
    </div>
  );
}
