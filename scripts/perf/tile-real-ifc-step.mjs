/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure STEP DATA-section parsing, statement-boundary streaming, and record
 * rewriting helpers for `tile-real-ifc.mjs`.
 */

import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { advanceHeaderToData, findMatchingParen } from './tile-real-ifc-header.mjs';
import {
  allocateUniqueGuid,
  getIfcRootTypes,
  parseGuidWords,
} from './tile-real-ifc-schema.mjs';

export {
  extractFileSchemas,
  findMatchingParen,
  injectSyntheticDescription,
  readHeaderSection,
} from './tile-real-ifc-header.mjs';

const GUID_SCRATCH = new Uint32Array(4);

/** Split a STEP entity's top-level argument list (inside outer `(...)`), quote-, comment-, and paren-aware. */
export function splitStepArgs(argsStr) {
  const out = [];
  let start = 0, depth = 0, inQuote = false, inComment = false;
  for (let i = 0; i < argsStr.length; i++) {
    const ch = argsStr.charCodeAt(i);
    if (inComment) {
      if (ch === 0x2a && i + 1 < argsStr.length && argsStr.charCodeAt(i + 1) === 0x2f) { inComment = false; i++; }
      continue;
    }
    if (inQuote) {
      if (ch === 0x27) {
        if (i + 1 < argsStr.length && argsStr.charCodeAt(i + 1) === 0x27) { i++; continue; }
        inQuote = false;
      }
      continue;
    }
    if (ch === 0x2f && i + 1 < argsStr.length && argsStr.charCodeAt(i + 1) === 0x2a) { inComment = true; i++; continue; }
    if (ch === 0x27) inQuote = true;
    else if (ch === 0x28) depth++;
    else if (ch === 0x29) depth--;
    else if (ch === 0x2c && depth === 0) {
      out.push(argsStr.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(argsStr.slice(start).trim());
  return out;
}

/** Parse `{ id, type, openIdx, closeIdx, argsStr }` from a complete STEP entity statement, or `null`. */
export function parseEntityHeader(record) {
  const m = /^\s*#(\d+)\s*=\s*([A-Za-z0-9_]+)\s*\(/.exec(record);
  if (!m) return null;
  const openIdx = m[0].length - 1;
  const closeIdx = findMatchingParen(record, openIdx);
  if (closeIdx <= openIdx) return null;
  return {
    id: Number(m[1]),
    type: m[2].toUpperCase(),
    openIdx,
    closeIdx,
    argsStr: record.slice(openIdx + 1, closeIdx),
  };
}

export function parseRef(token) {
  const m = /^#(\d+)$/.exec((token ?? '').trim());
  return m ? Number(m[1]) : null;
}

export function parseRefList(token) {
  const t = (token ?? '').trim();
  if (!t.startsWith('(') || !t.endsWith(')')) return [];
  return t.slice(1, -1).split(',').map((s) => parseRef(s)).filter((v) => v !== null);
}

/** Extract a valid 22-char IFC GlobalId from arg 0 of a comment-normalized `IfcRoot` record, or `null`. */
export function extractFirstArgGuid(record, openIdx) {
  let i = openIdx + 1;
  const n = record.length;
  while (i < n && record.charCodeAt(i) <= 0x20) i++;
  if (i >= n || record.charCodeAt(i) !== 0x27) return null;
  const end = record.indexOf("'", i + 1);
  if (end !== i + 23 || record.charCodeAt(end + 1) === 0x27) return null;
  const cand = record.slice(i + 1, end);
  return parseGuidWords(cand, GUID_SCRATCH) ? cand : null;
}

/**
 * Shift `#<digits>` references outside STEP string literals and inline comments
 * (keeping refs to `projectId` pointed at tile 0's `IfcProject` for `tile > 0`),
 * and remap an `IfcRoot` entity's first-argument 22-char IFC GlobalId using exact
 * schema membership and collision-free allocation.
 */
export function rewriteStepRecord(
  record, offset, tile, projectId = null, rootEntityTypes = null, guidTable = null, bijectiveAlloc = null,
) {
  if (offset === 0) return record;
  const defMatch = /^\s*#(\d+)\s*=\s*([A-Za-z0-9_]+)?/.exec(record);
  const origId = defMatch ? Number(defMatch[1]) : -1;
  const defEnd = defMatch ? defMatch[0].indexOf('=') + 1 : 0;
  const entityType = defMatch?.[2]?.toUpperCase() ?? '';
  const rootTypes = rootEntityTypes ?? getIfcRootTypes(null);
  const mayHaveGuid = defEnd > 0 && rootTypes.has(entityType);

  let out = '', i = 0;
  const n = record.length;
  let inQuote = false, inComment = false;
  let seenOpenParen = defEnd === 0;
  let firstArgReady = false;

  while (i < n) {
    const ch = record.charCodeAt(i);
    if (inComment) {
      if (ch === 0x2a && i + 1 < n && record.charCodeAt(i + 1) === 0x2f) {
        out += '*/'; i += 2; inComment = false; continue;
      }
      out += record[i++]; continue;
    }
    if (inQuote) {
      if (ch === 0x27) {
        if (i + 1 < n && record.charCodeAt(i + 1) === 0x27) { out += "''"; i += 2; continue; }
        inQuote = false;
      }
      out += record[i++]; continue;
    }
    if (ch === 0x2f && i + 1 < n && record.charCodeAt(i + 1) === 0x2a) {
      out += '/*'; i += 2; inComment = true; continue;
    }
    if (ch === 0x27) {
      if (firstArgReady && mayHaveGuid) {
        firstArgReady = false;
        const end = record.indexOf("'", i + 1);
        // Reject escaped quote `''` immediately after char 22 so we never invert `inQuote`.
        if (end === i + 23 && record.charCodeAt(end + 1) !== 0x27) {
          const cand = record.slice(i + 1, end);
          if (parseGuidWords(cand, GUID_SCRATCH)) {
            const nextGuid = bijectiveAlloc && origId >= 0
              ? bijectiveAlloc.allocate(tile, origId)
              : allocateUniqueGuid(cand, tile, guidTable);
            out += `'${nextGuid}'`;
            i = end + 1;
            continue;
          }
        }
      }
      inQuote = true; out += "'"; i++; continue;
    }
    if (firstArgReady && ch !== 0x20 && ch !== 0x09 && ch !== 0x0a && ch !== 0x0d) firstArgReady = false;
    if (ch === 0x28 && !seenOpenParen) {
      seenOpenParen = true; firstArgReady = true; out += '('; i++; continue;
    }
    if (ch === 0x23 && i + 1 < n) {
      const next = record.charCodeAt(i + 1);
      if (next >= 0x30 && next <= 0x39) {
        let j = i + 1, num = 0;
        while (j < n) {
          const d = record.charCodeAt(j);
          if (d < 0x30 || d > 0x39) break;
          num = num * 10 + (d - 0x30);
          j++;
        }
        const shifted = (tile > 0 && projectId !== null && i >= defEnd && num === projectId) ? num : num + offset;
        out += `#${shifted}`;
        i = j;
        continue;
      }
    }
    out += record[i++];
  }
  return out;
}

/** Attach `parentRef` as `PlacementRelTo` (arg 0) on a root `IFCLOCALPLACEMENT($, ...)`. */
export function attachRootPlacementParent(record, parentRef) {
  let matched = false;
  const rewritten = record.replace(/^(\s*#\d+\s*=\s*IFCLOCALPLACEMENT\s*\(\s*)\$(?=\s*,)/i, (_, prefix) => {
    matched = true;
    return `${prefix}#${parentRef}`;
  });
  return { rewritten, matched };
}

/** Expand EVERY `#<id>` inside `RelatedObjects` (arg 5) of a project `IFCRELAGGREGATES` across all tiles. */
export function expandProjectAggregate(record, tiles, stride) {
  const hdr = parseEntityHeader(record);
  if (!hdr) return record;
  const args = splitStepArgs(hdr.argsStr);
  if (args.length < 6) return record;
  args[5] = args[5].replace(/#(\d+)/g, (_, num) => {
    const base = Number(num);
    return Array.from({ length: tiles }, (_, t) => `#${base + t * stride}`).join(',');
  });
  return `${record.slice(0, hdr.openIdx + 1)}${args.join(',')}${record.slice(hdr.closeIdx)}`;
}

function isEndSectionStmt(stmt) {
  return /^ENDSEC\s*;$/i.test(stmt) || /^END-ISO-10303-21\s*;$/i.test(stmt);
}

/** Fast path for a single clean `#id=...;` line with no comments or multiple statements. */
function tryFastSingleEntityLine(line) {
  let start = 0;
  const n = line.length;
  while (start < n && line.charCodeAt(start) <= 0x20) start++;
  if (start >= n || line.charCodeAt(start) !== 0x23) return null;
  if (line.indexOf('/*') !== -1) return null;
  let end = n - 1;
  while (end > start && line.charCodeAt(end) <= 0x20) end--;
  if (line.charCodeAt(end) !== 0x3b) return null;
  let inQuote = false;
  for (let i = start; i < end; i++) {
    const ch = line.charCodeAt(i);
    if (inQuote) {
      if (ch === 0x27) {
        if (i + 1 < end && line.charCodeAt(i + 1) === 0x27) { i++; continue; }
        inQuote = false;
      }
      continue;
    }
    if (ch === 0x27) inQuote = true;
    else if (ch === 0x3b) return null; // multiple statements on one line
  }
  return inQuote ? null : line.slice(start, end + 1);
}

/**
 * Stream complete STEP statements inside the `DATA;` section at true statement
 * boundaries using the same header boundary scanner as `readHeaderSection`:
 * skips whitespace and standalone `/* ... *\/` comments, normalizes inline
 * comments outside strings into space separators (preserving comment-like text
 * inside strings), handles entities starting on the `DATA;` line, splits
 * multi-statement lines, stops at `ENDSEC;`, and always destroys the stream.
 */
export async function forEachDataRecord(filePath, onRecord) {
  const rs = createReadStream(filePath, { encoding: 'latin1', highWaterMark: 4 * 1024 * 1024 });
  const rl = createInterface({ input: rs, crlfDelay: Infinity });
  const headerState = { inQuote: false, inComment: false, stmtNorm: '' };
  let passedData = false, inStmt = false, inQuote = false, inComment = false;
  let buf = '', stmtLines = 0, done = false;
  try {
    for await (const line of rl) {
      let i = 0;
      if (!passedData) {
        const dataEnd = advanceHeaderToData(line, headerState);
        if (dataEnd === -1) continue;
        passedData = true;
        i = dataEnd;
      } else if (!inStmt && !inComment) {
        const fast = tryFastSingleEntityLine(line);
        if (fast !== null) {
          await onRecord(fast, 1);
          continue;
        }
      }
      if (inStmt) {
        if (!inComment) buf += '\n';
        stmtLines++;
      }
      const n = line.length;
      while (i < n && !done) {
        const ch = line.charCodeAt(i);
        if (inComment) {
          if (ch === 0x2a && i + 1 < n && line.charCodeAt(i + 1) === 0x2f) {
            inComment = false; i += 2; continue;
          }
          i++; continue;
        }
        if (!inStmt) {
          if (ch <= 0x20) { i++; continue; }
          if (ch === 0x2f && i + 1 < n && line.charCodeAt(i + 1) === 0x2a) {
            inComment = true; i += 2; continue;
          }
          inStmt = true;
          stmtLines = 1;
          buf = '';
        }
        if (inQuote) {
          if (ch === 0x27) {
            if (i + 1 < n && line.charCodeAt(i + 1) === 0x27) { buf += "''"; i += 2; continue; }
            inQuote = false;
          }
          buf += line[i++]; continue;
        }
        if (ch === 0x2f && i + 1 < n && line.charCodeAt(i + 1) === 0x2a) {
          buf += ' '; inComment = true; i += 2; continue;
        }
        if (ch === 0x27) { inQuote = true; buf += "'"; i++; continue; }
        buf += line[i++];
        if (ch === 0x3b) {
          const stmt = buf.trim();
          const lines = stmtLines;
          inStmt = false; buf = ''; stmtLines = 0;
          if (isEndSectionStmt(stmt)) { done = true; break; }
          if (stmt.length > 0) await onRecord(stmt, lines);
        }
      }
      if (done) break;
    }
    if (!passedData) throw new Error(`DATA; section not found in ${filePath}`);
    if (!done) {
      const detail = inStmt && buf.trim().length > 0
        ? `Truncated STEP record at EOF in ${filePath}`
        : `Missing ENDSEC; terminator in ${filePath}`;
      throw new Error(detail);
    }
  } finally {
    rl.close();
    rs.destroy();
  }
}
