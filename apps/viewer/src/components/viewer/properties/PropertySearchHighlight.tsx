/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Fragment, type ReactNode } from 'react';
import { MATCH_MARK_CLASS } from '@/components/ui/match-highlight';
import { foldPropertySearchText } from './propertySearch';

/** Where the words of a name such as "ThermalTransmittance" begin, so that it wraps there instead of inside a word. */
function wordStarts(text: string): number[] {
  return [...text.matchAll(/[\p{Ll}\d](?=\p{Lu})|[_.](?=.)/gu)].map((match) => match.index + match[0].length);
}

/** `name`: the text is the name of a property or quantity, which wraps between its words. */
export function PropertySearchHighlight({ text, query, name = false }: { text: string; query?: string; name?: boolean }) {
  const breaks = name ? wordStarts(text) : [];
  const show = (from: number, to: number): ReactNode => {
    const inside = breaks.filter((at) => at >= from && at < to);
    if (inside.length === 0) return text.slice(from, to);
    return [from, ...inside].map((at, index) => (
      <Fragment key={index}>{index > 0 && <wbr />}{text.slice(at, inside[index] ?? to)}</Fragment>
    ));
  };
  if (!query) return <>{show(0, text.length)}</>;
  // Locale lowercasing can expand one source character into multiple code
  // units (İ → i + combining dot). Track each folded unit's original span so
  // a match after an expansion still highlights the correct source text.
  let lower = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (let offset = 0; offset < text.length;) {
    const character = String.fromCodePoint(text.codePointAt(offset)!);
    const folded = character.toLocaleLowerCase();
    for (let i = 0; i < folded.length; i++) {
      starts.push(offset);
      ends.push(offset + character.length);
    }
    lower += folded;
    offset += character.length;
  }
  const foldedQuery = foldPropertySearchText(query);
  const fragments: ReactNode[] = [];
  let start = 0;
  let index = lower.indexOf(foldedQuery, start);
  while (index >= 0) {
    const from = starts[index];
    const to = ends[index + foldedQuery.length - 1];
    if (from >= start) {
      fragments.push(<Fragment key={`before-${from}`}>{show(start, from)}</Fragment>);
      fragments.push(<mark key={from} className={MATCH_MARK_CLASS}>{show(from, to)}</mark>);
      start = to;
    }
    index = lower.indexOf(foldedQuery, index + foldedQuery.length);
  }
  fragments.push(<Fragment key="rest">{show(start, text.length)}</Fragment>);
  return <>{fragments}</>;
}
