import React from 'react';
import { continuationLabel, type Continuation } from './continuation';
import './continuation-line.css';

export function ContinuationLine({ value }: { value: Continuation }): React.JSX.Element {
  return <p className="xn-zc-continued"><strong>{continuationLabel(value)}</strong>{value.note && <span>{value.note}</span>}</p>;
}
