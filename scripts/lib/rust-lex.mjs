/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Rust lexer shared by the scripts that read Rust structurally, such as
 * ./rust-source-text-detect.mjs. Pure, no imports.
 */

/**
 * @param {string} ch
 * @returns {boolean}
 */
function isIdentChar(ch) {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

/**
 * Offset -> 1-based line number, precomputed so the scan stays linear.
 *
 * @param {string} text
 * @returns {(offset: number) => number}
 */
export function makeLineIndex(text) {
  const starts = [0];
  for (let k = 0; k < text.length; k++) if (text[k] === '\n') starts.push(k + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/**
 * Lex Rust into a masked code plane plus the comment and string trivia.
 *
 * `masked` is character-for-character the same length as `text`, with every
 * comment and every string/char literal replaced by spaces (newlines kept, so
 * offsets and line numbers survive). Everything structural -- parens, braces,
 * semicolons, identifiers -- is read from `masked`, which is what makes a brace
 * inside a string or a `;` inside a comment inert.
 *
 * @param {string} text
 * @returns {{ masked: string, strings: Array<{start:number,end:number,value:string}>, comments: Array<{start:number,line:number,text:string}> }}
 */
export function lex(text) {
  const masked = new Array(text.length);
  for (let k = 0; k < text.length; k++) masked[k] = text[k];
  const blank = (from, to) => {
    for (let k = from; k < to && k < text.length; k++) if (text[k] !== '\n') masked[k] = ' ';
  };
  /** @type {Array<{start:number,end:number,value:string}>} */
  const strings = [];
  /** @type {Array<{start:number,line:number,text:string}>} */
  const comments = [];

  const lineOf = makeLineIndex(text);
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    // Line comment.
    if (c === '/' && text[i + 1] === '/') {
      let j = i;
      while (j < text.length && text[j] !== '\n') j++;
      comments.push({ start: i, line: lineOf(i), text: text.slice(i, j) });
      blank(i, j);
      i = j;
      continue;
    }
    // Block comment -- NESTED, which is legal in Rust and not in C.
    if (c === '/' && text[i + 1] === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < text.length && depth > 0) {
        if (text[j] === '/' && text[j + 1] === '*') {
          depth++;
          j += 2;
        } else if (text[j] === '*' && text[j + 1] === '/') {
          depth--;
          j += 2;
        } else j++;
      }
      comments.push({ start: i, line: lineOf(i), text: text.slice(i, j) });
      blank(i, j);
      i = j;
      continue;
    }
    // Raw string, with or without a byte prefix: r"..", r#".."#, br##".."##.
    if ((c === 'r' || (c === 'b' && text[i + 1] === 'r')) && !isIdentChar(text[i - 1])) {
      const prefixLen = c === 'r' ? 1 : 2;
      let j = i + prefixLen;
      let hashes = 0;
      while (text[j] === '#') {
        hashes++;
        j++;
      }
      if (text[j] === '"') {
        const contentStart = j + 1;
        const terminator = '"' + '#'.repeat(hashes);
        const endIdx = text.indexOf(terminator, contentStart);
        const contentEnd = endIdx === -1 ? text.length : endIdx;
        const end = Math.min(contentEnd + terminator.length, text.length);
        strings.push({ start: i, end, value: text.slice(contentStart, contentEnd) });
        blank(i, end);
        i = end;
        continue;
      }
    }
    // Ordinary or byte string.
    if (c === '"' || (c === 'b' && text[i + 1] === '"' && !isIdentChar(text[i - 1]))) {
      const start = i;
      let j = c === '"' ? i + 1 : i + 2;
      let value = '';
      while (j < text.length) {
        if (text[j] === '\\') {
          value += text[j + 1] ?? '';
          j += 2;
          continue;
        }
        if (text[j] === '"') break;
        value += text[j];
        j++;
      }
      strings.push({ start, end: j + 1, value });
      blank(start, j + 1);
      i = j + 1;
      continue;
    }
    // `'` is a char literal OR a lifetime. `'a` followed by a non-quote is a
    // lifetime; treating it as an unterminated char literal would swallow the
    // file to the next `'` and blind the caller to everything between.
    if (c === "'") {
      const isLifetime = /^'[A-Za-z_][A-Za-z0-9_]*(?!')/.test(text.slice(i, i + 24));
      if (!isLifetime) {
        let j = i + 1;
        while (j < text.length) {
          if (text[j] === '\\') {
            j += 2;
            continue;
          }
          if (text[j] === "'" || text[j] === '\n') break;
          j++;
        }
        blank(i, j + 1);
        i = j + 1;
        continue;
      }
    }
    i++;
  }
  return { masked: masked.join(''), strings, comments };
}
