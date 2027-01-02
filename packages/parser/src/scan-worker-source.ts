/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The scan worker's source, as a string.
 *
 * Split from `scan-worker-inline.ts`, which owns the Blob/Worker plumbing and
 * the result decoding. The scanner is a string because a Blob worker cannot
 * import at runtime, so this file is the one place the third copy of the STEP
 * scan rules lives -- see the comments inside for which `step-lexing.ts`
 * function each mirrors. Its comments are shipped with it, so what tokenizer.ts
 * argues is only named inside.
 *
 * The ids go into a Uint32Array: that is the express-id storage contract every
 * consumer of this scan holds to (CompactEntityIndex, the entity/property/
 * quantity tables, the wasm boundary, Rust's ColumnarIndex), so the scan refuses
 * anything wider rather than carrying it one buffer further and truncating
 * downstream (#3395). The bound is interpolated from express-id.ts when the
 * template is evaluated -- one home for the number, not a copy that can drift.
 */

import { MAX_EXPRESS_ID } from './express-id.js';
import { WORKER_LEXING } from './scan-worker-lexing.js';

/**
 * Self-contained entity scanner code (runs inside Web Worker).
 * This is the same algorithm as StepTokenizer.scanEntitiesFast() but
 * written as a standalone function for worker embedding.
 */
/** Exported for direct testing (run inside a mock `self`); the runtime path
 *  wraps it in a Blob worker in `scan-worker-inline.ts`. */
export const WORKER_CODE = `
'use strict';
self.onmessage = function(e) {
  var buf = new Uint8Array(e.data);
  var len = buf.length;
  var pos = 0;
  var line = 1;

  // Pre-allocate result array (estimate ~13,500 entities per MB)
  var estimatedCount = Math.max((len / 1024 / 1024) * 13500, 1000) | 0;
  // Typed arrays for fast transfer; see the file comment for the id bound (#3395).
${WORKER_LEXING}

  var ids = new Uint32Array(estimatedCount);
  var offsets = new Uint32Array(estimatedCount);
  var lengths = new Uint32Array(estimatedCount);
  var lines = new Uint32Array(estimatedCount);
  // Each record's type as a number into typeStrings: one string per type goes
  // back, not one per record. Widened to 32 bits by the type that needs it.
  var typeIndices = new Uint16Array(estimatedCount);
  var typeStrings = [];
  var count = 0;
  // Records refused by the express-id bound, reported back to the caller.
  var oversizedIds = 0;
  // 0 or 1, never a count: see malformedRecordCount in tokenizer.ts.
  var malformedRecords = 0;
  // Read by the post-loop check. Argued in tokenizer.ts's scanEntitiesFast.
  var stopped = false;
  var declOpen = false;

  // typeIndexOf decides what a name's number is. typeSlots only saves asking it:
  // the last type seen per hash, plus one, so that 0 is an empty slot.
  var typeIndexOf = new Map();
  var typeSlots = new Int32Array(0x10000);
  // 1 for the bytes no branch of the record loop looks at: all but ' / ; = LF.
  var plain = new Uint8Array(256).fill(1);
  plain[0x27] = plain[0x2F] = plain[0x3B] = plain[0x3D] = plain[0x0A] = 0;

  function decodeAsciiUpper(start, end) {
    var out = '';
    for (var i = start; i < end; i += 4096) {
      out += String.fromCharCode.apply(null, buf.subarray(i, Math.min(i + 4096, end)));
    }
    return out.toUpperCase();
  }

  // The number of the type name at [start, end), which the slot did not hold.
  function typeIndexAt(start, end, slot) {
    var name = decodeAsciiUpper(start, end);
    var index = typeIndexOf.get(name);
    if (index === undefined) {
      index = typeStrings.push(name) - 1;
      typeIndexOf.set(name, index);
      if (index === 0x10000) typeIndices = new Uint32Array(typeIndices);
    }
    typeSlots[slot] = index + 1;
    return index;
  }

  function growArrays() {
    var newSize = (count * 2) | 0;
    var newIds = new Uint32Array(newSize);
    newIds.set(ids);
    ids = newIds;
    var newOffsets = new Uint32Array(newSize);
    newOffsets.set(offsets);
    offsets = newOffsets;
    var newLengths = new Uint32Array(newSize);
    newLengths.set(lengths);
    lengths = newLengths;
    var newLines = new Uint32Array(newSize);
    newLines.set(lines);
    lines = newLines;
    var newTypeIndices = new typeIndices.constructor(newSize);
    newTypeIndices.set(typeIndices);
    typeIndices = newTypeIndices;
  }

  while (pos < len) {
    var ch = buf[pos];

    if (ch === 0x23) { // '#'
      var startOffset = pos;
      var startLine = line;
      pos++;

      // Read express ID
      var expressId = 0;
      var hasDigits = false;
      while (pos < len) {
        var c = buf[pos];
        if (c >= 0x30 && c <= 0x39) {
          expressId = expressId * 10 + (c - 0x30);
          hasDigits = true;
          pos++;
        } else {
          break;
        }
      }
      if (!hasDigits) continue;
      declOpen = true;

      // Whitespace AND comments: '#1 /* was #7 */ =' is a declaration. The
      // inline loop stays for the common case; skipTriviaAt runs only once a
      // comment actually opens. Mirrors tokenizer.ts's scanEntitiesFast.
      while (pos < len) {
        var c2 = buf[pos];
        if (c2 === 0x20 || c2 === 0x09 || c2 === 0x0D || c2 === 0x0C || c2 === 0x0B) { pos++; }
        else if (c2 === 0x0A) { line++; pos++; }
        else break;
      }
      if (opensCommentAt(pos)) { pos = skipTriviaAt(pos); if (pos < 0) { stopped = true; break; } }

      // Check for '='. A mismatch with buffer left is not a truncation, so it
      // clears declOpen; tokenizer.ts says why.
      if (pos >= len) continue;
      if (buf[pos] !== 0x3D) { declOpen = false; continue; }
      headerOver = true;
      pos++;

      // Express-id bound, tested only after '=': the same records must be
      // refused and counted as in tokenizer.ts's scanEntitiesFast, which argues it.
      if (expressId > ${MAX_EXPRESS_ID}) { oversizedIds++; declOpen = false; continue; }

      // Skip whitespace and comments
      while (pos < len) {
        var c3 = buf[pos];
        if (c3 === 0x20 || c3 === 0x09 || c3 === 0x0D || c3 === 0x0C || c3 === 0x0B) { pos++; }
        else if (c3 === 0x0A) { line++; pos++; }
        else break;
      }
      if (opensCommentAt(pos)) { pos = skipTriviaAt(pos); if (pos < 0) { stopped = true; break; } }

      // Read type name. Must start with a letter of either case (#4713); a
      // bad start byte with buffer left clears declOpen for the same reason
      // as the '=' check.
      var typeStart = pos;
      if (pos >= len) continue;
      if (!isKeywordLeadByteAt(pos)) { declOpen = false; continue; }

      while (pos < len) {
        var c4 = buf[pos];
        if ((c4 >= 0x41 && c4 <= 0x5A) || (c4 >= 0x61 && c4 <= 0x7A) ||
            (c4 >= 0x30 && c4 <= 0x39) || c4 === 0x5F) {
          pos++;
        } else {
          break;
        }
      }
      if (pos === typeStart) continue;

      // Look the type up. The slot comes from a few of the name's bytes, enough to
      // keep IFC's own names apart; what it holds is verified by every byte, as
      // two names can share a slot. Upper case, as in tokenizer.ts (#4713).
      var typeLen = pos - typeStart;
      var typeHash = typeLen * 31 + buf[pos - 1];
      typeHash = typeHash * 31 + buf[pos - 2];
      typeHash = typeHash * 31 + buf[typeStart + (typeLen >> 1)];
      typeHash = typeHash * 31 + buf[typeStart + 3];
      typeHash = (typeHash * 31 + buf[typeStart + (typeLen >> 2)]) | 0;
      typeHash = Math.imul(typeHash, 31) + buf[pos - 1 - (typeLen >> 2)];
      var typeSlot = Math.imul(typeHash, 0x9E3779B1) >>> 16;
      var typeIndex = typeSlots[typeSlot] - 1;
      var slotMatches = false;
      if (typeIndex >= 0) {
        var slotName = typeStrings[typeIndex];
        slotMatches = slotName.length === typeLen;
        for (var v = 0; slotMatches && v < typeLen; v++) {
          slotMatches = slotName.charCodeAt(v) === upperKeywordByte(buf[typeStart + v]);
        }
      }
      if (!slotMatches) typeIndex = -1; // named below, once the record is accepted

      // Skip whitespace and comments
      while (pos < len) {
        var c5 = buf[pos];
        if (c5 === 0x20 || c5 === 0x09 || c5 === 0x0D || c5 === 0x0C || c5 === 0x0B) { pos++; }
        else if (c5 === 0x0A) { line++; pos++; }
        else break;
      }
      if (opensCommentAt(pos)) { pos = skipTriviaAt(pos); if (pos < 0) { stopped = true; break; } }

      // Check for '('. Same EOF-vs-mismatch split as '=' and the type name.
      if (pos >= len) continue;
      if (buf[pos] !== 0x28) { declOpen = false; continue; }
      declOpen = false; // Header complete: '(' found.

      // Skip to THIS record's own semicolon (#4179). close_step_record in
      // rust/core/src/parser/lexical.rs argues the rules and the recovery;
      // change the copies together.
      var parenPos = pos;
      var inString = false;
      var foundTerminator = false;
      // Memoised across the exact ';' check and the recovery below, which
      // would otherwise balance the same record twice. -3 = not computed;
      // -1 = unbalanced but readable; -2 = a literal/comment never closed.
      var recordClose = -3;
      var quoteEnd = 1; // stringParameterEndAt's answer at a refused closing quote
      while (pos < len) {
        while (plain[buf[pos]] === 1) pos++;
        if (pos >= len) break;
        var c6 = buf[pos];
        if (c6 === 0x27) { // quote
          if (inString && isPageQuoteOperandAt(pos)) { pos++; continue; }
          if (inString && pos + 1 < len && buf[pos + 1] === 0x27) {
            pos += 2;
            continue;
          }
          if (inString && (quoteEnd = stringParameterEndAt(pos)) !== 1) break;
          inString = !inString;
        } else if (c6 === 0x2F && !inString && opensCommentAt(pos)) {
          // The ';' that ends a record can be preceded by a comment holding
          // its own ';'. Take the comment whole, which also makes the quotes
          // and parens inside it text -- the other direction of the rule the
          // quote branch above gives for a '/*' inside a literal.
          var ce = skipCommentAt(pos);
          if (ce < 0) break; // Unterminated: recovery below finds no ')'.
          pos = ce;
          continue;
        } else if (c6 === 0x3B && !inString) { // semicolon
          // ')' modulo whitespace settles it for every record a real file
          // holds. Anything else -- including the '/' of a trailing '*/',
          // which a backwards walk cannot see through -- goes to the cold,
          // exact balance-and-skip-trivia check.
          var w = pos;
          while (w > parenPos && isSpaceByteAt(w - 1)) w--;
          if (buf[w - 1] !== 0x29) {
            var savedBalLine = line;
            recordClose = findEntityLengthAt(parenPos, startOffset);
            line = savedBalLine;
            if (recordClose <= 0) break;
            recordClose += startOffset;
            var after = skipTriviaAt(recordClose);
            line = savedBalLine;
            if (after < 0 || after !== pos) break;
          }
          var entityLength = pos - startOffset + 1;

          if (typeIndex < 0) typeIndex = typeIndexAt(typeStart, typeStart + typeLen, typeSlot);
          // Grow if needed
          if (count >= ids.length) growArrays();

          ids[count] = expressId;
          offsets[count] = startOffset;
          lengths[count] = entityLength;
          lines[count] = startLine;
          typeIndices[count] = typeIndex;
          count++;

          pos++;
          foundTerminator = true;
          break;
        } else if (c6 === 0x3D && !inString) {
          break; // '=': the NEXT declaration already started.
        } else if (c6 === 0x0A) {
          line++;
        }
        pos++;
      }

      // No ';' of this record's own: EVERY such exit lands here, once. Mirrors
      // tokenizer.ts's scanEntitiesFast, which says where the scan resumes.
      if (!foundTerminator) {
        stopped = true;
        if (quoteEnd === 0) { pos = resyncAtRecordStartAt(pos + 1); continue; }
        if (recordClose === -3) {
          var savedRecLine = line;
          recordClose = findEntityLengthAt(parenPos, startOffset);
          line = savedRecLine;
          if (recordClose > 0) recordClose += startOffset;
        }
        if (recordClose > 0) {
          pos = recordClose;
          line = startLine;
          for (var q = startOffset; q < pos; q++) if (buf[q] === 0x0A) line++;
        } else if (recordClose === -1) {
          // No ')' before the next '=' (or EOF), bytes after readable:
          // re-hunt from past this record's '#'.
          pos = startOffset + 1;
          line = startLine;
        } else {
          pos = len; // Nothing to resume from (#3695).
        }
      }
    } else if (ch === 0x0A) {
      line++;
      pos++;
    } else if (ch === 0x27) { // quote
      // A HEADER string; step-header-quotes.ts says how it is read. One that
      // never closes ran to EOF.
      pos = skipHeaderQuoteAt(pos);
      if (pos < 0) { stopped = true; break; }
    } else if (opensCommentAt(pos)) {
      // Skip a comment BETWEEN records: a commented-out record passes every check above.
      var cp = skipCommentAt(pos);
      if (cp < 0) {
        // Unterminated: everything to EOF is commented out.
        pos = len;
        stopped = true;
        break;
      }
      pos = cp;
    } else {
      pos++;
    }
  }

  // ONE post-loop check, as in tokenizer.ts's scanEntitiesFast.
  if (stopped || declOpen) { malformedRecords = 1; }

  // Trim arrays once, reuse for both message and transfer list
  var needsTrim = ids.buffer.byteLength > count * 4;
  var trimmedIds = needsTrim ? ids.slice(0, count) : ids;
  var trimmedOffsets = needsTrim ? offsets.slice(0, count) : offsets;
  var trimmedLengths = needsTrim ? lengths.slice(0, count) : lengths;
  var trimmedLines = needsTrim ? lines.slice(0, count) : lines;
  var trimmedTypeIndices = needsTrim ? typeIndices.slice(0, count) : typeIndices;
  self.postMessage({
    ids: trimmedIds.buffer,
    offsets: trimmedOffsets.buffer,
    lengths: trimmedLengths.buffer,
    lines: trimmedLines.buffer,
    typeIndices: trimmedTypeIndices,
    typeStrings: typeStrings,
    count: count,
    oversizedIds: oversizedIds,
    malformedRecords: malformedRecords,
  }, [
    trimmedIds.buffer,
    trimmedOffsets.buffer,
    trimmedLengths.buffer,
    trimmedLines.buffer,
    trimmedTypeIndices.buffer,
  ]);
};
`;
