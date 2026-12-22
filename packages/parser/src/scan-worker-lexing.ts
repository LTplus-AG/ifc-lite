/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The scan worker's lexing helpers, as a string.
 *
 * `step-lexing.ts` is to `tokenizer.ts` what this file is to
 * `scan-worker-source.ts`: the STEP lexical rules, separated from the scan
 * loop that walks them. The worker's copy has to be a string and has to be
 * hand-duplicated because a Blob worker cannot import at runtime -- that is a
 * transport constraint, never a licence for the rules themselves to drift.
 * Each function below names the `step-lexing.ts` function it mirrors.
 *
 * Interpolated into `WORKER_CODE`, which supplies `buf`, `len` and `line`.
 */
export const WORKER_LEXING = `
  // Mirrors isPageQuoteOperand in step-lexing.ts (#7540), inside a literal only.
  function isPageQuoteOperandAt(p) {
    return p >= 3 && buf[p - 1] === 0x5C && buf[p - 2] === 0x53 && buf[p - 3] === 0x5C;
  }
  // The STEP whitespace set: space, tab, CR, LF, form feed, vertical tab.
  // The matched half is the now-exported isSpaceByte in step-lexing.ts; a
  // member going missing from one copy is what #3733 was.
  function isSpaceByteAt(p) {
    var t = buf[p];
    return t === 0x20 || t === 0x09 || t === 0x0A || t === 0x0D || t === 0x0C || t === 0x0B;
  }

  // Whether an entity keyword may start at p: an ASCII letter of either case
  // (#4713). Mirrors isKeywordLeadByte in step-lexing.ts.
  function isKeywordLeadByteAt(p) {
    var t = buf[p];
    return (t >= 0x41 && t <= 0x5A) || (t >= 0x61 && t <= 0x7A);
  }

  // The upper-case form of keyword byte b, which must already be [A-Za-z0-9_].
  // Mirrors upperKeywordByte in step-lexing.ts, where the precondition is argued.
  function upperKeywordByte(b) {
    return b >= 0x61 ? b - 0x20 : b;
  }

  // Whether a STEP comment opens at p.
  function opensCommentAt(p) {
    return p + 1 < len && buf[p] === 0x2F && buf[p + 1] === 0x2A;
  }

  // Index just past the '*/' closing the comment at p, or -1 when it never
  // closes. Counts the newlines it crosses so line numbers stay in step.
  //
  // Kept behaviourally identical to skipComment/skipTrivia in step-lexing.ts,
  // which this cannot import: the worker source is a string, so this copy of
  // the rule has to live here. Comments do not nest, per ISO 10303-21.
  function skipCommentAt(p) {
    var q = p + 2;
    while (q + 1 < len) {
      if (buf[q] === 0x2A && buf[q + 1] === 0x2F) return q + 2;
      if (buf[q] === 0x0A) line++;
      q++;
    }
    return -1;
  }

  // Skip whitespace, comments, and any run of the two -- 10303-21 allows a
  // comment wherever whitespace is allowed, INCLUDING inside a record.
  // Returns -1 when a comment opens and never closes: everything from there on
  // is inside it, so there is nothing left to find.
  //
  // The whitespace byte set (space, tab, CR, LF, form feed, vertical tab) is
  // kept byte-for-byte in sync with isSpaceByte in step-lexing.ts and its
  // three inline twins in tokenizer.ts's scanEntitiesFast -- this file is a
  // string because a Blob worker cannot import at runtime, not a reason for
  // the rule itself to drift.
  function skipTriviaAt(p) {
    for (;;) {
      while (p < len) {
        var t = buf[p];
        if (t === 0x20 || t === 0x09 || t === 0x0D || t === 0x0C || t === 0x0B) { p++; }
        else if (t === 0x0A) { line++; p++; }
        else break;
      }
      if (!opensCommentAt(p)) return p;
      var e = skipCommentAt(p);
      if (e < 0) return -1;
      p = e;
    }
  }

  // Mirrors stringParameterEnd in step-record-boundary.ts (#7541), at a quote
  // that would close a string: 1 it closes, 0 an unescaped apostrophe, -1 a
  // comment after it never closes. Leaves the line counter as it found it.
  function stringParameterEndAt(q) {
    var a = q + 1;
    if (buf[a] === 0x2C || buf[a] === 0x29) return 1;
    var w = a;
    while (w < len && (buf[w] === 0x0A || buf[w] === 0x0D)) w++;
    if (w > a && buf[w] === 0x27) return 1;
    var savedLine = line;
    var t = skipTriviaAt(a);
    line = savedLine;
    if (t < 0) return -1;
    return buf[t] === 0x2C || buf[t] === 0x29 ? 1 : 0;
  }

  // Mirrors skipOutsideRecord in step-header-quotes.ts for a string: where the
  // scan goes on from the quote at q, or -1 when it never closes. Advances the
  // line counter over what it passes. headerOver, which the scan sets at the
  // first declaration, headerRead, headerTextTo and headerGoOn mirror HeaderScan.
  var headerOver = false;
  var headerRead = false;
  var headerTextTo = 0;
  var headerGoOn = 0;
  function skipHeaderQuoteAt(q) {
    var end = headerStringEndAt(q);
    for (var n = q; n < end; n++) if (buf[n] === 0x0A) line++;
    return end;
  }
  function headerStringEndAt(q) {
    var savedLine = line;
    if (!headerOver && !headerRead) { headerRead = true; headerOver = headerIsClean(); }
    if (!headerOver && q < headerTextTo) return q + 1;
    var stray = -1;
    var broken = -1;
    var ending = -1;
    var p = !headerOver && q === headerTextTo && headerGoOn > q ? headerGoOn : q + 1;
    var goOn = 0;
    while (p < len && (stray < 0 || ending < 0)) {
      var b = buf[p];
      if (b === 0x27) {
        broken = -1;
        if (isPageQuoteOperandAt(p)) { p++; continue; }
        if (buf[p + 1] === 0x27) { p += 2; continue; }
        if (headerOver || stringParameterEndAt(p) !== 0) return p + 1;
        stray = p;
        p = goOn = pastCommentsAt(p + 1);
        continue;
      }
      if (!headerOver && b === 0x3B && ending < 0 && dataFollowsAt(p + 1)) ending = p;
      if (headerOver || (b !== 0x0A && b !== 0x0D)) { p++; continue; }
      var lineBreak = p;
      if (broken < 0) broken = p;
      while (p < len && isSpaceByteAt(p)) p++;
      for (;;) {
        if (ending < 0 && declarationAt(p)) ending = broken;
        var end = pastWordAt(p, 'ENDSEC');
        if (end < 0) break;
        p = pastTriviaAt(end);
        if (buf[p] !== 0x3B) break;
        p = pastTriviaAt(p + 1);
        end = pastWordAt(p, 'DATA');
        if (end < 0) continue;
        p = pastTriviaAt(end);
        if (buf[p] === 0x3B || buf[p] === 0x28) return lineBreak;
      }
    }
    if (ending >= 0) { headerTextTo = stray < 0 ? len : stray; headerGoOn = goOn; }
    return ending;

    // Mirrors readHeader in step-header-quotes.ts: whether it is 'clean'.
    function headerIsClean() {
      var whole = len;
      len = Math.min(len, 1 << 20);
      var clean = readsClean();
      len = whole;
      return clean;
    }
    function readsClean() {
      var depth = 0;
      var ended = false;
      var starts = true;
      for (var p = pastTriviaAt(0); p < len; p = pastTriviaAt(p)) {
        if (starts) {
          var a = pastWordAt(p, 'ENDSEC');
          if (a >= 0 && buf[a = pastTriviaAt(a)] === 0x3B) { ended = true; p = a + 1; continue; }
          a = ended ? pastWordAt(p, 'DATA') : -1;
          if (a >= 0 && (buf[a = pastTriviaAt(a)] === 0x3B || buf[a] === 0x28)) return true;
          starts = ended = false;
        }
        var b = buf[p];
        if (b === 0x27) {
          for (p++; p < len; p++) {
            if (buf[p] !== 0x27 || isPageQuoteOperandAt(p)) continue;
            if (p + 1 < len && buf[p + 1] === 0x27) p++; else break;
          }
          if (p >= len) return false;
          var after = buf[pastTriviaAt(p + 1)];
          if (depth > 0 ? stringParameterEndAt(p) !== 1 : after !== 0x3B && after !== 0x7B && after !== 0x7D) return false;
          p++;
          continue;
        }
        if (declarationAt(p) && buf[pastTriviaAt(buf.indexOf(0x3D, p) + 1)] !== 0x3C) return false;
        if (b === 0x28) depth++;
        if ((b === 0x29 && --depth < 0) || (b === 0x3B && depth > 0)) return false;
        starts = b === 0x3B;
        p++;
      }
      return false;
    }
    function dataFollowsAt(a) {
      a = pastWordAt(pastSpaceAt(a), 'ENDSEC');
      if (a < 0 || buf[a = pastSpaceAt(a)] !== 0x3B) return false;
      a = pastWordAt(pastSpaceAt(a + 1), 'DATA');
      return a >= 0 && (buf[a = pastSpaceAt(a)] === 0x3B || buf[a] === 0x28);
    }
    function pastSpaceAt(a) {
      for (;;) {
        while (a < len && isSpaceByteAt(a)) a++;
        if (!opensCommentAt(a)) return a;
        var z = a + 2;
        while (z < len && buf[z] !== 0x3B && !(buf[z] === 0x2A && buf[z + 1] === 0x2F)) z++;
        if (buf[z] !== 0x2A) return a;
        a = z + 2;
      }
    }
    // These leave the line counter as it was.
    function pastTriviaAt(a) {
      var t = skipTriviaAt(a);
      line = savedLine;
      return t < 0 ? len : t;
    }
    function pastCommentsAt(from) {
      for (var a = from;;) {
        while (a < len && isSpaceByteAt(a)) a++;
        var e = opensCommentAt(a) ? skipCommentAt(a) : -1;
        line = savedLine;
        if (e < 0) return from;
        from = a = e;
      }
    }
    function declarationAt(a) {
      if (buf[a] !== 0x23) return false;
      var d = a + 1;
      while (buf[d] >= 0x30 && buf[d] <= 0x39) d++;
      if (d === a + 1) return false;
      while (buf[d] === 0x20 || buf[d] === 0x09) d++;
      return buf[d] === 0x3D;
    }
    function pastWordAt(a, word) {
      for (var k = 0; k < word.length; k++) if ((buf[a + k] & 0xDF) !== word.charCodeAt(k)) return -1;
      return a + word.length;
    }
  }

  // Mirrors resyncAtRecordStart in step-record-boundary.ts: the next
  // '#<digits> =' after p that begins a line or follows a ';', or len.
  // Advances the line counter over what it passes.
  function resyncAtRecordStartAt(p) {
    while (p < len) {
      var b = buf[p++];
      if (b === 0x0A) line++;
      else if (b !== 0x0D && b !== 0x3B) continue;
      var q = p;
      while (q < len && (buf[q] === 0x20 || buf[q] === 0x09 || (b === 0x3B && (buf[q] === 0x0A || buf[q] === 0x0D)))) q++;
      if (buf[q] !== 0x23) continue;
      var d = q + 1;
      while (d < len && buf[d] >= 0x30 && buf[d] <= 0x39) d++;
      if (d === q + 1) continue;
      while (d < len && (buf[d] === 0x20 || buf[d] === 0x09)) d++;
      if (buf[d] !== 0x3D) continue;
      for (var i = p; i < q; i++) if (buf[i] === 0x0A) line++;
      return q;
    }
    return len;
  }

  // Byte length from startOffset through the ')' balancing the '(' at p, or a
  // CLASSIFIED failure: -1 unbalanced but readable, -2 a literal or comment
  // that never closed. The RECOVERY point for a record with no ';' of its own
  // (#4179), and the exact answer for whether a ';' is the record's own.
  // Mirrors findEntityLength in step-record-boundary.ts; a literal is jumped
  // whole and a comment after it, in that order, so a paren inside either is
  // text. A top-level '=' is the NEXT declaration's, so the walk stops there
  // and answers -1 rather than balancing across a record it has not read;
  // that stop is also what keeps a file of unbalanced records linear instead
  // of quadratic (#4573; the argument is on findEntityLength). NOTE:
  // skipCommentAt advances the line counter, so a caller that re-walks the
  // record must save and restore it.
  function findEntityLengthAt(p, startOffset) {
    var d = 0;
    while (p < len) {
      var b = buf[p];
      if (b === 0x27) {
        p++;
        for (;;) {
          if (p >= len) return -2;
          if (buf[p] === 0x27) {
            if (isPageQuoteOperandAt(p)) { p++; continue; }
            if (buf[p + 1] === 0x27) { p += 2; continue; }
            // An unescaped apostrophe: no ')' read from here is this record's (#7541).
            var qe = stringParameterEndAt(p);
            if (qe < 1) return qe < 0 ? -2 : -1;
            p++; break;
          }
          p++;
        }
      } else if (opensCommentAt(p)) {
        var q = skipCommentAt(p);
        if (q < 0) return -2;
        p = q;
      } else if (b === 0x3D) { return -1; }
      else if (b === 0x28) { d++; p++; }
      else if (b === 0x29) { if (d === 0) return -1; d--; p++; if (d === 0) return p - startOffset; }
      else { p++; }
    }
    return -1;
  }
`;
