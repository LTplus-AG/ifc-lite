/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Two offset-preserving blanking passes over JavaScript/TypeScript source,
 * for `check-loader-hook-specifier-match.mjs`, split out of it: blank
 * comments but keep string literals (the match target's literal text is what
 * gets classified), then blank string contents too (to decide "is this a
 * hook" and to balance braces without a string fixture counting as code).
 */

/**
 * Blank COMMENTS to spaces (newlines kept, so line numbers survive) while
 * leaving strings, template literals and regex literals verbatim — the literal
 * text of a match target is the thing being classified, so it cannot be blanked
 * the way sibling guards blank it.
 *
 * Regex literals are tracked because their bodies can contain `//` and slash-star
 * sequences that would otherwise open a phantom comment and swallow real code. A
 * `/` opens a regex only when the previous significant character cannot end an
 * expression — the standard heuristic, and correct for every hook in this repo.
 */
export function blankComments(source) {
  let out = '';
  let i = 0;
  let prevSignificant = '';
  // Stack of open template literals; each `${...}` entry counts brace depth so
  // real code braces do not close the interpolation early.
  const templates = [];
  const inQuasi = () => templates.length > 0 && templates[templates.length - 1].mode === 'quasi';
  const canPrecedeRegex = () => !/[A-Za-z0-9_$)\]]/.test(prevSignificant);

  while (i < source.length) {
    const ch = source[i];
    const two = source.slice(i, i + 2);

    if (inQuasi()) {
      if (two === '${') {
        templates.push({ mode: 'code', depth: 0 });
        out += two;
        i += 2;
        continue;
      }
      if (ch === '`') {
        templates.pop();
        out += ch;
        i += 1;
        prevSignificant = '`';
        continue;
      }
      if (ch === '\\') {
        out += source.slice(i, i + 2);
        i += 2;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }

    if (two === '//') {
      while (i < source.length && source[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (two === '/*') {
      while (i < source.length && source.slice(i, i + 2) !== '*/') {
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      out += '  ';
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += quote;
      i += 1;
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') {
          out += source.slice(i, i + 2);
          i += 2;
          continue;
        }
        out += source[i];
        i += 1;
      }
      out += quote;
      i += 1;
      prevSignificant = quote;
      continue;
    }
    if (ch === '`') {
      templates.push({ mode: 'quasi' });
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && canPrecedeRegex()) {
      // Regex literal: copy through to the unescaped closing `/`, character
      // classes included (a `/` inside `[...]` does not close it).
      out += ch;
      i += 1;
      let inClass = false;
      while (i < source.length) {
        const c = source[i];
        if (c === '\\') {
          out += source.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (c === '\n') break; // Not a regex after all; bail rather than run to EOF.
        out += c;
        i += 1;
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
      }
      prevSignificant = '/';
      continue;
    }

    if (templates.length > 0) {
      const top = templates[templates.length - 1];
      if (ch === '{') {
        top.depth += 1;
      } else if (ch === '}') {
        if (top.depth > 0) {
          top.depth -= 1;
        } else {
          templates.pop();
          out += ch;
          i += 1;
          continue;
        }
      }
    }

    out += ch;
    if (!/\s/.test(ch)) prevSignificant = ch;
    i += 1;
  }
  return out;
}

/**
 * Blank the CONTENTS of every string and template quasi in an
 * already-comment-blanked source, keeping the delimiters and every offset. This
 * is the view used to decide "is this a hook file", to locate `resolve`, and to
 * balance its braces — a fixture that embeds a hook's source as a string literal
 * is data, not a hook, and a `{` inside a string must not shift the body span.
 * Classification still reads the string-intact view, because the match target's
 * literal text is the thing being classified.
 */
export function blankStrings(clean) {
  let out = '';
  let i = 0;
  const templates = [];
  const inQuasi = () => templates.length > 0 && templates[templates.length - 1].mode === 'quasi';
  let prevSignificant = '';
  const canPrecedeRegex = () => !/[A-Za-z0-9_$)\]]/.test(prevSignificant);

  while (i < clean.length) {
    const ch = clean[i];
    if (inQuasi()) {
      if (clean.slice(i, i + 2) === '${') {
        templates.push({ mode: 'code', depth: 0 });
        out += '${';
        i += 2;
        continue;
      }
      if (ch === '`') {
        templates.pop();
        out += ch;
        i += 1;
        continue;
      }
      if (ch === '\\') {
        out += '  ';
        i += 2;
        continue;
      }
      out += ch === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      out += ch;
      i += 1;
      while (i < clean.length && clean[i] !== ch) {
        if (clean[i] === '\\') {
          out += '  ';
          i += 2;
          continue;
        }
        out += clean[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      out += clean[i] ?? '';
      i += 1;
      prevSignificant = ch;
      continue;
    }
    if (ch === '`') {
      templates.push({ mode: 'quasi' });
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && canPrecedeRegex()) {
      // Regex literals are copied through, exactly as `blankComments` left them.
      out += ch;
      i += 1;
      let inClass = false;
      while (i < clean.length) {
        const c = clean[i];
        if (c === '\\') {
          out += clean.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (c === '\n') break;
        out += c;
        i += 1;
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
      }
      prevSignificant = '/';
      continue;
    }
    if (templates.length > 0) {
      const top = templates[templates.length - 1];
      if (ch === '{') {
        top.depth += 1;
      } else if (ch === '}') {
        if (top.depth > 0) {
          top.depth -= 1;
        } else {
          templates.pop();
          out += ch;
          i += 1;
          continue;
        }
      }
    }
    out += ch;
    if (!/\s/.test(ch)) prevSignificant = ch;
    i += 1;
  }
  return out;
}
