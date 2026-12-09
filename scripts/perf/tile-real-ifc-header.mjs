/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Comment- and quote-aware STEP `HEADER;` / `DATA;` boundary scanning,
 * `FILE_SCHEMA` extraction, and `FILE_DESCRIPTION` synthetic-marker injection
 * for `tile-real-ifc.mjs`.
 */

import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { escapeStepString } from '../../packages/data/dist/index.js';

/** Find the index of the closing `)` matching `openIdx`, skipping STEP strings and inline comments. */
export function findMatchingParen(str, openIdx) {
  let depth = 0, inQuote = false, inComment = false;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    if (inComment) {
      if (ch === 0x2a && i + 1 < str.length && str.charCodeAt(i + 1) === 0x2f) { inComment = false; i++; }
      continue;
    }
    if (inQuote) {
      if (ch === 0x27) {
        if (i + 1 < str.length && str.charCodeAt(i + 1) === 0x27) { i++; continue; }
        inQuote = false;
      }
      continue;
    }
    if (ch === 0x2f && i + 1 < str.length && str.charCodeAt(i + 1) === 0x2a) { inComment = true; i++; continue; }
    if (ch === 0x27) inQuote = true;
    else if (ch === 0x28) depth++;
    else if (ch === 0x29) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function skipSpaceAndComments(text, i) {
  const n = text.length;
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (ch <= 0x20) { i++; continue; }
    if (ch === 0x2f && i + 1 < n && text.charCodeAt(i + 1) === 0x2a) {
      const close = text.indexOf('*/', i + 2);
      if (close === -1) return n;
      i = close + 2;
      continue;
    }
    break;
  }
  return i;
}

/** Locate the index immediately after `keyword` at a true STEP statement boundary outside comments/strings. */
function findHeaderStmt(text, keyword) {
  const upperKw = keyword.toUpperCase();
  const n = text.length;
  let i = 0, inQuote = false, inComment = false, atStmtStart = true;
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (inComment) {
      if (ch === 0x2a && i + 1 < n && text.charCodeAt(i + 1) === 0x2f) { inComment = false; i += 2; continue; }
      i++; continue;
    }
    if (inQuote) {
      if (ch === 0x27) {
        if (i + 1 < n && text.charCodeAt(i + 1) === 0x27) { i += 2; continue; }
        inQuote = false;
      }
      i++; continue;
    }
    if (ch === 0x2f && i + 1 < n && text.charCodeAt(i + 1) === 0x2a) { inComment = true; i += 2; continue; }
    if (ch === 0x27) { inQuote = true; atStmtStart = false; i++; continue; }
    if (ch === 0x3b) { atStmtStart = true; i++; continue; }
    if (atStmtStart) {
      if (ch <= 0x20) { i++; continue; }
      const end = i + upperKw.length;
      if (end <= n && text.slice(i, end).toUpperCase() === upperKw) {
        const nextCh = end < n ? text.charCodeAt(end) : 0x20;
        const isIdent = (nextCh >= 0x41 && nextCh <= 0x5a) || (nextCh >= 0x61 && nextCh <= 0x7a)
          || (nextCh >= 0x30 && nextCh <= 0x39) || nextCh === 0x5f;
        if (!isIdent) return end;
      }
      atStmtStart = false;
    }
    i++;
  }
  return -1;
}

/** Extract declared schema identifier strings from `FILE_SCHEMA((...))` at a true statement boundary. */
export function extractFileSchemas(headerText) {
  const kwEnd = findHeaderStmt(headerText, 'FILE_SCHEMA');
  if (kwEnd === -1) return [];
  const openIdx = skipSpaceAndComments(headerText, kwEnd);
  if (headerText[openIdx] !== '(') return [];
  const closeIdx = findMatchingParen(headerText, openIdx);
  if (closeIdx <= openIdx) return [];
  const inner = headerText.slice(openIdx + 1, closeIdx);
  const schemas = [];
  let i = 0, inComment = false;
  while (i < inner.length) {
    const ch = inner.charCodeAt(i);
    if (inComment) {
      if (ch === 0x2a && i + 1 < inner.length && inner.charCodeAt(i + 1) === 0x2f) { inComment = false; i += 2; continue; }
      i++; continue;
    }
    if (ch === 0x2f && i + 1 < inner.length && inner.charCodeAt(i + 1) === 0x2a) { inComment = true; i += 2; continue; }
    if (ch === 0x27) {
      let val = '';
      i++;
      while (i < inner.length) {
        if (inner.charCodeAt(i) === 0x27) {
          if (i + 1 < inner.length && inner.charCodeAt(i + 1) === 0x27) { val += "'"; i += 2; continue; }
          i++;
          break;
        }
        val += inner[i++];
      }
      schemas.push(val.trim().toUpperCase());
      continue;
    }
    i++;
  }
  return schemas;
}

/**
 * Inject a synthetic-model marker into the real `FILE_DESCRIPTION` statement
 * (located at a statement boundary outside comments and strings), encoding
 * `sourceName` as ASCII STEP text so Latin-1 output is always valid.
 */
export function injectSyntheticDescription(headerText, tiles, sourceName, tileSpacing) {
  const kwEnd = findHeaderStmt(headerText, 'FILE_DESCRIPTION');
  if (kwEnd === -1) return headerText;
  const openIdx = skipSpaceAndComments(headerText, kwEnd);
  if (headerText[openIdx] !== '(') return headerText;
  const firstArgIdx = skipSpaceAndComments(headerText, openIdx + 1);
  const escaped = escapeStepString(sourceName);
  const marker = `'SYNTHETIC_TILED_MODEL [tiles=${tiles}, source=${escaped}, spacing=${tileSpacing}]'`;
  if (headerText[firstArgIdx] === '$') {
    return `${headerText.slice(0, firstArgIdx)}(${marker})${headerText.slice(firstArgIdx + 1)}`;
  }
  if (headerText[firstArgIdx] === '(') {
    const listInnerIdx = skipSpaceAndComments(headerText, firstArgIdx + 1);
    const sep = headerText[listInnerIdx] === ')' ? '' : ',';
    return `${headerText.slice(0, firstArgIdx + 1)}${marker}${sep}${headerText.slice(firstArgIdx + 1)}`;
  }
  return headerText;
}

/**
 * Advance the shared comment- and quote-aware header boundary scanner across
 * `line`. Returns the character index immediately after the `DATA;` statement's
 * `;` terminator if found on this line, or `-1` otherwise.
 */
export function advanceHeaderToData(line, state) {
  let i = 0;
  const n = line.length;
  while (i < n) {
    const ch = line.charCodeAt(i);
    if (state.inComment) {
      if (ch === 0x2a && i + 1 < n && line.charCodeAt(i + 1) === 0x2f) {
        state.inComment = false; i += 2; continue;
      }
      i++; continue;
    }
    if (state.inQuote) {
      if (ch === 0x27) {
        if (i + 1 < n && line.charCodeAt(i + 1) === 0x27) { i += 2; continue; }
        state.inQuote = false;
      }
      i++; continue;
    }
    if (ch === 0x2f && i + 1 < n && line.charCodeAt(i + 1) === 0x2a) {
      state.inComment = true; state.stmtNorm += ' '; i += 2; continue;
    }
    if (ch === 0x27) {
      state.inQuote = true; state.stmtNorm += 'q'; i++; continue;
    }
    if (ch === 0x3b) {
      const isData = /^\s*DATA\s*$/i.test(state.stmtNorm);
      state.stmtNorm = '';
      if (isData) return i + 1;
      i++; continue;
    }
    state.stmtNorm += line[i++];
  }
  if (!state.inQuote && !state.inComment) state.stmtNorm += ' ';
  return -1;
}

/** Read raw header bytes up through the `DATA;` statement boundary, leaving any trailing entity tokens untouched. */
export async function readHeaderSection(filePath) {
  const rs = createReadStream(filePath, { encoding: 'latin1', highWaterMark: 256 * 1024 });
  const rl = createInterface({ input: rs, crlfDelay: Infinity });
  const state = { inQuote: false, inComment: false, stmtNorm: '' };
  const chunks = [];
  let foundData = false;
  try {
    for await (const rawLine of rl) {
      const dataEnd = advanceHeaderToData(rawLine, state);
      if (dataEnd !== -1) {
        chunks.push(rawLine.slice(0, dataEnd));
        foundData = true;
        break;
      }
      chunks.push(rawLine);
    }
  } finally {
    rl.close();
    rs.destroy();
  }
  if (!foundData) throw new Error(`DATA; section not found in ${filePath}`);
  return `${chunks.join('\n')}\n`;
}
