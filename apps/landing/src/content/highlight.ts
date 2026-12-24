/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Marks comments, strings and keywords in a code sample. Three ink weights, no colours, no library. */
const KEYWORDS: Record<string, string> = {
  ts: 'import|from|const|let|new|await|async|for|of|if|return|type|export|function|try|finally',
  sh: 'npx|npm|cd|ifc-lite|pip',
  py: 'import|from|for|in|with|as|print',
  sql: '',
  step: '',
};

const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function highlight(source: string, lang: string): string {
  const words = KEYWORDS[lang];
  if (words === undefined) throw new Error(`No highlighting for "${lang}"`);
  const comment = lang === 'ts' ? '\\/\\/[^\\n]*' : '(?<![\\w&])#(?!\\d)[^\\n]*';
  const pattern = new RegExp(`(${comment})|('(?:[^'\\\\\\n]|\\\\.)*'|"(?:[^"\\\\\\n]|\\\\.)*"|\`[^\`]*\`)${words ? `|\\b(${words})\\b` : ''}`, 'g');
  let out = '';
  let last = 0;
  for (const match of source.matchAll(pattern)) {
    const [whole, isComment, isString] = match;
    const kind = isComment ? 'c' : isString ? 's' : 'k';
    out += `${escape(source.slice(last, match.index))}<span class="${kind}">${escape(whole)}</span>`;
    last = match.index + whole.length;
  }
  return out + escape(source.slice(last));
}
