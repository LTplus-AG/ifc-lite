/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The balanced-parenthesis entity scan: closes a record on the ')' that
 * balances its argument list, rather than on the terminating ';'.
 *
 * Split out of `tokenizer.ts`, which holds the fast semicolon scan
 * (`StepTokenizer.scanEntitiesFast`). The two share nothing but the
 * `step-lexing` helpers -- the cursor helpers below (`readExpressId`,
 * `readTypeName`, `skipTrivia`) exist only for this scan, because the fast one
 * inlines its equivalents for speed. `StepTokenizer.scanEntities` is the
 * public entry point and delegates here.
 */

import { isIndexableExpressId } from './express-id.js';
import { peekStepTypeName, type OversizedIdRecord } from './unread-records.js';
import {
  countNewlines,
  isKeywordLeadByte,
  opensLiteralOrComment,
  skipTrivia,
} from './step-lexing.js';
import { headerScan, skipOutsideRecord } from './step-header-quotes.js';
import { findEntityLength } from './step-record-boundary.js';

export interface ScannedEntityRef {
  expressId: number;
  type: string;
  offset: number;
  length: number;
  line: number;
}

const KEYWORD_DECODER = new TextDecoder();

/**
 * One balanced-parenthesis scan over one buffer.
 *
 * The cursor and the refusal count are bound to the scan rather than kept on
 * `StepTokenizer`, so a second scan cannot read the first one's leftovers.
 */
export class BalancedEntityScan {
  private position = 0;
  private lineNumber = 1;
  private oversizedIds = 0;
  private oversizedRecords: OversizedIdRecord[] = [];
  private malformed = 0;

  constructor(private readonly buffer: Uint8Array) {}

  /** Records this scan refused for an out-of-contract express id (#3395). */
  get oversizedIdCount(): number {
    return this.oversizedIds;
  }

  get oversizedIdRecords(): readonly OversizedIdRecord[] {
    return this.oversizedRecords;
  }

  /** Mirrors `StepTokenizer.malformedRecordCount`'s contract: 0 or 1, set by
   *  the single post-loop check at the end of `run()`. */
  get malformedRecordCount(): number {
    return this.malformed;
  }

  /** Every entity declaration (`#EXPRESS_ID = TYPE(...)`) in the buffer. */
  *run(): Generator<ScannedEntityRef> {
    this.position = 0;
    this.lineNumber = 1;
    this.oversizedIds = 0;
    this.oversizedRecords = [];
    this.malformed = 0;

    // Set on the way to the single post-loop check below: `stopped` for an
    // unclosed string or comment that ran the scan to end of buffer with
    // nothing left to find, `declOpen` while a `#id=TYPE(` header is
    // incomplete. `declOpen` stays armed ONLY when the reason for abandoning
    // is running out of buffer; a mismatch with buffer still left clears it,
    // because the scan resumes byte-by-byte from wherever it gave up, and a
    // `#ref` token inside the abandoned record's own argument list reads as
    // a fresh, equally incomplete attempt that must not report "cut off"
    // just because nothing later happens to clear it.
    let stopped = false;
    const header = headerScan();
    let declOpen = false;

    while (this.position < this.buffer.length) {
      // Look for '#' character (entity ID marker)
      if (this.buffer[this.position] === 0x23) { // '#'
        const startOffset = this.position;
        const startLine = this.lineNumber;

        // Read express ID
        const expressId = this.readExpressId();
        if (expressId === null) {
          this.position++;
          continue;
        }
        declOpen = true;

        // Whitespace AND comments: 10303-21 allows a comment wherever
        // whitespace is allowed, so `#1 /* was #7 */ =` is a declaration.
        if (this.skipTrivia()) { stopped = true; break; }

        // Check for '=' (assignment). Not a truncation when buffer is still
        // left to scan -- clear declOpen so a reference token inside a LATER
        // abandoned record's argument list (walked byte-by-byte once this
        // one is given up on) cannot leave it stuck armed with nothing left
        // to clear it.
        if (this.position >= this.buffer.length) {
          this.position++;
          continue;
        }
        if (this.buffer[this.position] !== 0x3D) {
          declOpen = false;
          this.position++;
          continue;
        }
        header.over = true;
        this.position++; // Skip '='

        if (this.skipTrivia()) { stopped = true; break; }

        // Read type name. `readTypeName` returns null both on EOF and on a
        // bad start byte, and leaves `position` untouched either way, so
        // check `position` here to tell the two apart the same way the '='
        // and '(' checks do.
        const type = this.readTypeName();
        if (!type) {
          if (this.position < this.buffer.length) declOpen = false;
          this.position++;
          continue;
        }

        if (this.skipTrivia()) { stopped = true; break; }

        // Check for '(' (start of parameters). Same EOF-vs-mismatch split.
        if (this.position >= this.buffer.length) {
          this.position++;
          continue;
        }
        if (this.buffer[this.position] !== 0x28) {
          declOpen = false;
          this.position++;
          continue;
        }
        declOpen = false; // header complete: '(' found

        // Find matching closing parenthesis to get full entity length
        const entityLength = findEntityLength(this.buffer, this.position, startOffset);
        if (entityLength > 0) {
          // Step past the whole record, as Rust's next_entity does. Leaving
          // `position` at the '(' made this loop re-walk the body, which was
          // harmless only while it ignored quotes and comments.
          //
          // Count from `position`, not from `startOffset`: `position` is on the
          // '(' here, and every newline before it was already counted by the
          // three skipTrivia calls above. Counting the whole record instead
          // double-counts a newline written between `#1=` and its type name,
          // which is ordinary whitespace and legal.
          this.lineNumber += countNewlines(
            this.buffer,
            this.position,
            startOffset + entityLength,
          );
          this.position = startOffset + entityLength;
          yield {
            expressId,
            type,
            offset: startOffset,
            length: entityLength,
            line: startLine,
          };
        } else {
          // Either classified failure: UNREADABLE_RECORD (a literal or
          // comment took the rest of the input) or UNBALANCED_RECORD (no ')'
          // of this record's own before the next declaration's '=' or EOF,
          // #4573). This scan STOPS on both, unlike scanEntitiesFast, which
          // re-hunts past an unbalanced record (#4179): its one consumer is
          // the CLI's mutate-step-record, a write path, where a refusal beats
          // a guess. Before the '=' bound this walk balanced across the next
          // declaration and yielded `#1=IFCA(2 #2=IFCWALL($))` as ONE record
          // with nothing reported; now it stops here and reports it.
          stopped = true;
          break;
        }
      } else if (this.buffer[this.position] === 0x0A) {
        // Newline
        this.lineNumber++;
        this.position++;
      } else if (opensLiteralOrComment(this.buffer, this.position, this.buffer.length)) {
        // A commented-out record satisfies every check above, so a comment has
        // to be skipped as a region; a literal has to be skipped so its
        // contents cannot look like one. See step-header-quotes.
        const skip = skipOutsideRecord(this.buffer, this.position, this.buffer.length, header);
        this.lineNumber += skip.lines;
        this.position = skip.next;
        if (skip.stop) { stopped = true; break; }
      } else {
        this.position++;
      }
    }

    // ONE post-loop check, not an increment at every exit site above: the
    // scan stopped early if it hit an explicit "no terminator" boundary, or
    // the last `#id=TYPE(` header was cut short before its '(' was found.
    // Always 0 or 1 -- the scan stops at the first one, so there is nothing
    // to accumulate past that.
    if (stopped || declOpen) this.malformed = 1;
  }

  private readExpressId(): number | null {
    let id = 0;
    let digits = 0;
    let pos = this.position + 1; // Skip '#'

    while (pos < this.buffer.length) {
      const char = this.buffer[pos];
      if (char >= 0x30 && char <= 0x39) { // '0'-'9'
        id = id * 10 + (char - 0x30);
        digits++;
        pos++;
      } else {
        break;
      }
    }

    if (digits === 0) return null;
    // Same storage contract as scanEntitiesFast; see express-id.ts (#3395).
    // And the same rule about WHICH refusals count: only a declaration,
    // `#<trivia>=`. This scan resumes one byte into a refused record and
    // walks its argument list, so an oversized `#ref` in there reaches this
    // method too. Look ahead rather than consume — `position` must stay where
    // the caller's recovery expects it.
    if (!isIndexableExpressId(id)) {
      // Trivia, not just whitespace, so this probe recognises exactly the
      // declarations the accept path above does. Skipping only whitespace here
      // would let `#4294967297 /* n */ =` be dropped without being counted.
      const probe = skipTrivia(this.buffer, pos, this.buffer.length).next;
      if (probe < this.buffer.length && this.buffer[probe] === 0x3D) {
        this.oversizedIds++;
        this.oversizedRecords.push({
          expressId: Number.isSafeInteger(id) ? id : null,
          entityType: peekStepTypeName(this.buffer, probe + 1, this.buffer.length),
        });
      }
      return null;
    }
    this.position = pos;
    return id;
  }

  private readTypeName(): string | null {
    const start = this.position;
    let end = start;

    // Type names start with a letter of either case (#4713).
    if (this.position >= this.buffer.length || !isKeywordLeadByte(this.buffer[this.position])) {
      return null;
    }

    let hasLowercase = false;
    while (end < this.buffer.length) {
      const char = this.buffer[end];
      // Allow letters, numbers, and underscore
      if (
        (char >= 0x41 && char <= 0x5A) || // A-Z
        (char >= 0x61 && char <= 0x7A) || // a-z
        (char >= 0x30 && char <= 0x39) || // 0-9
        char === 0x5F // _
      ) {
        if (char >= 0x61) hasLowercase = true;
        end++;
      } else {
        break;
      }
    }

    if (end === start) return null;

    // Named in upper case, like scanEntitiesFast. Every byte in [start, end)
    // is ASCII [A-Za-z0-9_], so this needs no @ifc-lite/data. The slice is a
    // copy, because browsers refuse to decode a view of shared memory.
    const typeName = KEYWORD_DECODER.decode(this.buffer.slice(start, end));
    this.position = end;
    return hasLowercase ? typeName.toUpperCase() : typeName;
  }

  /**
   * Advance past whitespace and comments (see `skipTrivia` in step-lexing).
   * Returns true when the comment it was in never closed, so the caller's
   * single post-loop check can count it instead of reading a false '0' from
   * a scan that actually ran out of buffer mid-header.
   */
  private skipTrivia(): boolean {
    const skip = skipTrivia(this.buffer, this.position, this.buffer.length);
    this.lineNumber += skip.lines;
    this.position = skip.next;
    return skip.stop;
  }
}
