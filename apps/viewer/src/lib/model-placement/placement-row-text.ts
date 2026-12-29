/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Remove rows from an already parsed, nonempty models array. Preserve each surviving
 * value verbatim. Even JSON.stringify(1e20) expands by 17 characters and can take
 * a readable document over its limit (#15032). Only called after explicit Discard.
 */
export function retainPlacementRows(text: string, keep: ReadonlySet<number>): string {
  let depth = 0, start = -1, end = -1, rowStart = -1, index = 0;
  const rows: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const quote = i;
      while (++i < text.length && text[i] !== '"') if (text[i] === '\\') i++;
      if (depth === 1 && JSON.parse(text.slice(quote, i + 1)) === 'models') {
        let next = i + 1;
        while (/\s/.test(text[next])) next++;
        if (text[next] === ':') {
          // JSON.parse uses the last occurrence of a repeated key.
          start = -1;
          end = -1;
          rows.length = index = 0;
          next++;
          while (/\s/.test(text[next])) next++;
          if (text[next] === '[') start = rowStart = next + 1;
        }
      }
      continue;
    }
    if (start >= 0 && end < 0 && depth === 2 && (c === ',' || c === ']')) {
      if (keep.has(index++)) rows.push(text.slice(rowStart, i));
      rowStart = i + 1;
      if (c === ']') end = i;
    }
    if (c === '[' || c === '{') depth++;
    if (c === ']' || c === '}') depth--;
  }
  if (start < 0 || end < start || rows.length !== keep.size) throw new Error('Cannot isolate saved model positions.');
  return text.slice(0, start) + rows.join(',') + text.slice(end);
}
