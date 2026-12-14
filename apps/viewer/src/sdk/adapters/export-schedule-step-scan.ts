/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * STEP statement declaration scanner for `export-schedule-strip.ts`: walks
 * complete `#id=TYPE(...);` statements, reserves declared express IDs, and
 * resyncs past stray apostrophes while skipping STEP trivia and clean
 * literals.
 */

import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { STEP_TRIVIA } from '@ifc-lite/parser';
import {
  createTriviaSkipper,
  isValidExpressId,
  literalClosedCleanlyWith,
  maxReservedIdFrom,
  resyncStatement,
  type TriviaSkipper,
} from './export-schedule-step-resync.js';
import {
  findDataSectionStart,
  isCleanHeaderStatement,
  isDataSectionMarker,
  isDigitCode,
  isSectionKeyword,
  normalizeExpressIdKey,
  scanStepKeywordEnd,
  scanTypeTokenEnd,
} from './export-schedule-step-tokens.js';

export interface StepEntityStatement {
  kind: 'entity';
  start: number;
  end: number;
  id: number;
  idKey: string;
  typeUpper: string;
  attrStart: number;
  /** One past the closing parenthesis, or -1 for an incomplete record. */
  attrEnd: number;
  /** True when the statement was delimited by resync after an unclean apostrophe. */
  resynced: boolean;
  /** True when an apostrophe appeared outside block comments in the statement body. */
  hasQuote: boolean;
  /** True when a bare `=` appeared outside literals and block comments in the statement body. */
  hasBareEquals: boolean;
  /** True when scanning stopped at a following `#digits =` record head before `;`. */
  stoppedAtRecordHead: boolean;
}

export interface StepUnmatchedStatement {
  kind: 'unmatched';
  start: number;
  end: number;
  resynced: boolean;
  /**
   * True from the parser's DATA section start through EOF (or from 0 when no
   * DATA marker exists), excluding well-formed DATA markers right after
   * ENDSEC; whose literals hold no `/*` or `#`. Joined exchange files with a second header after
   * END-ISO-10303-21 are out of scope and stay refused.
   */
  inData: boolean;
  /** True when an apostrophe appeared outside block comments in the statement. */
  hasQuote: boolean;
  /** True when scanning stopped at an embedded `#digits =` record head before `;`. */
  stoppedAtRecordHead: boolean;
}

export type StepStatement = StepEntityStatement | StepUnmatchedStatement;

export interface StepScanStop {
  offset: number;
  reason: 'unterminated-literal' | 'unclosed-comment';
  idKey?: string;
  typeUpper?: string;
  attrStart?: number;
}

/** Linear raw scan of every `#digits<trivia>=` token so unedited appends never collide with core resync. */
function maxRawExpressId(text: string, trivia: TriviaSkipper): number {
  let maxId = 0;
  for (let i = text.indexOf('#'); i >= 0; i = text.indexOf('#', i + 1)) {
    let d = i + 1;
    while (d < text.length && isDigitCode(text.charCodeAt(d))) d++;
    if (d === i + 1) continue;
    const eq = trivia.skip(d, true);
    if (eq >= 0 && text.charCodeAt(eq) === 0x3d /* = */) {
      const id = Number(text.slice(i + 1, d));
      if (isValidExpressId(id) && id > maxId) maxId = id;
    }
    i = d - 1;
  }
  return maxId;
}

/**
 * Reserve all u32 express ids (including complex instances and raw `#digits<trivia>=` text).
 * Only read owners from complete, bare-equals-free records prior to resync or quoted DATA hazards.
 */
export function scheduleSourceIds(text: string): { maxId: number; ownerHistoryId: number | undefined } {
  const trivia = createTriviaSkipper(text, 0, text.length, text.lastIndexOf('*/'));
  let maxId = maxRawExpressId(text, trivia);
  let ownerHistoryId: number | undefined;
  let ownerDisabled = false;
  const declarations = stepDeclarations(text, trivia);
  for (;;) {
    const next = declarations.next();
    if (next.done) {
      if (next.value !== undefined) {
        maxId = Math.max(maxId, maxReservedIdFrom(text, next.value.offset, trivia));
      }
      break;
    }
    const stmt = next.value;
    // Core's between-record scanner ignores quotes, so only a `/*` or `#` inside such a literal can hide later
    // records: in an unmatched DATA statement, or in an incomplete or bare-equals entity that core refuses and
    // re-hunts past.
    const rehunted = (stmt.kind === 'unmatched' && stmt.inData)
      || (stmt.kind === 'entity' && (stmt.attrEnd < 0 || stmt.hasBareEquals));
    if (
      !ownerDisabled
      && (stmt.resynced || (rehunted && stmt.hasQuote && hasLiteralScannerHazard(text, stmt.start, stmt.end)))
    ) {
      ownerDisabled = true;
    }
    if (stmt.kind !== 'entity') continue;
    const { id, typeUpper, attrEnd, stoppedAtRecordHead, hasBareEquals } = stmt;
    if (isValidExpressId(id)) {
      maxId = Math.max(maxId, id);
      if (
        typeUpper === 'IFCOWNERHISTORY'
        && !ownerDisabled
        && attrEnd >= 0
        && !stoppedAtRecordHead
        && !hasBareEquals
      ) {
        ownerHistoryId ??= id;
      }
    }
  }
  return { maxId, ownerHistoryId };
}

/**
 * When `head` stops before a non-ASCII or user-defined (`!`) type keyword, extend
 * `rawType` through the full keyword and trailing trivia to the opening `(`.
 */
function extendRawRecordHead(
  text: string,
  rawType: string,
  attrStart: number,
  trivia: TriviaSkipper,
): { typeUpper: string; attrStart: number } | undefined {
  let kwStart: number;
  let kwEnd: number;
  if (rawType.length === 0) {
    const stepKwEnd = scanStepKeywordEnd(text, attrStart);
    if (stepKwEnd < 0) return undefined;
    kwStart = attrStart;
    kwEnd = scanTypeTokenEnd(text, stepKwEnd);
  } else {
    if (attrStart === 0 || text.charCodeAt(attrStart - 1) !== rawType.charCodeAt(rawType.length - 1)) {
      return undefined;
    }
    kwStart = attrStart - rawType.length;
    kwEnd = scanTypeTokenEnd(text, attrStart);
    if (kwEnd <= attrStart) return undefined;
  }
  const open = trivia.skip(kwEnd);
  if (open < 0 || text.charCodeAt(open) !== 0x28 /* ( */) return undefined;
  return { typeUpper: text.slice(kwStart, kwEnd).toUpperCase(), attrStart: open };
}

/**
 * Rust `next_entity` does not track quotes between records: it opens a comment
 * at `/*` and reads `#N=` inside a literal. A quoted statement exempted as an
 * inert header or late DATA marker must carry neither inside a literal, and a
 * quoted statement core re-hunts past disables owner selection when it does.
 */
function hasLiteralScannerHazard(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x2f /* / */ && text.charCodeAt(i + 1) === 0x2a /* * */) {
      const close = text.indexOf('*/', i + 2);
      if (close < 0 || close + 2 > end) return true;
      i = close + 1;
      continue;
    }
    if (c !== 0x27 /* ' */) continue;
    const close = stepStringLiteralEnd(text, i);
    if (close < 0 || close > end) return true;
    const literal = text.slice(i, close);
    if (literal.includes('/*') || literal.includes('#')) return true;
    i = close - 1;
  }
  return false;
}

/** True when `hashPos` starts `#digits` + STEP trivia + `=`. */
function isBareRecordHeadAt(text: string, hashPos: number, trivia: TriviaSkipper): boolean {
  let d = hashPos + 1;
  while (d < text.length && isDigitCode(text.charCodeAt(d))) d++;
  if (d === hashPos + 1) return false;
  const eq = trivia.skip(d);
  return eq >= 0 && text.charCodeAt(eq) === 0x3d /* = */;
}

/**
 * Walk complete statements, including header text, so stripping and owner selection see only
 * parsed declarations (`scheduleSourceIds` also reserves raw `#digits<trivia>=` u32 ids so
 * unedited appends never collide with core resync). Returns a `StepScanStop` describing where
 * an unterminated quote or unclosed comment ended the scan early, or `undefined` on normal
 * completion.
 */
export function* stepDeclarations(
  text: string,
  trivia: TriviaSkipper = createTriviaSkipper(text, 0, text.length, text.lastIndexOf('*/')),
): Generator<StepStatement, StepScanStop | undefined> {
  const head = new RegExp(`(${STEP_TRIVIA})#(\\d+)${STEP_TRIVIA}=${STEP_TRIVIA}([A-Z0-9_]*)${STEP_TRIVIA}`, 'iy');
  const tail = new RegExp(`${STEP_TRIVIA};`, 'y');
  const failedHeads = new Set<number>();
  let i = 0;
  const dataStart = findDataSectionStart(text);
  let fallbackHeader: 0 | 1 | 2 = dataStart >= 0 ? 2 : 0;
  let afterEndSec = false;
  while (i < text.length) {
    const start = i;
    head.lastIndex = i;
    let match = head.exec(text);
    if (match) i = head.lastIndex;
    let typeUpper = '';
    let attrStart = i;
    let hasArgs = false;
    if (match) {
      const rawType = match[3];
      if (rawType.length > 0) {
        if (scanStepKeywordEnd(rawType, 0) < 0) {
          match = null;
        } else {
          typeUpper = rawType.toUpperCase();
          hasArgs = text.charCodeAt(attrStart) === 0x28 /* ( */;
          if (!hasArgs) {
            const extended = extendRawRecordHead(text, rawType, attrStart, trivia);
            if (extended) {
              ({ typeUpper, attrStart } = extended);
              i = attrStart;
              hasArgs = true;
            }
          }
        }
      } else if (text.charCodeAt(attrStart) === 0x28 /* ( */) {
        hasArgs = true;
      } else if (text.charCodeAt(attrStart) === 0x21 /* ! */ && scanStepKeywordEnd(text, attrStart) < 0) {
        match = null;
      } else {
        const extended = extendRawRecordHead(text, '', attrStart, trivia);
        if (extended) {
          ({ typeUpper, attrStart } = extended);
          i = attrStart;
          hasArgs = true;
        }
      }
    }
    let attrEnd = -1;
    let resyncEnd: number | undefined;
    let sawQuote = false;
    let sawBareEquals = false;
    let stoppedAtRecordHead = false;
    let depth = 0;
    while (i < text.length) {
      const c = text[i++];
      if (c === "'") {
        sawQuote = true;
        // Includes doubled quotes and PAGE directive operands (#7589).
        const quoteStart = i - 1;
        const end = stepStringLiteralEnd(text, quoteStart);
        const closed = end < 0 ? -1 : literalClosedCleanlyWith(text, end, trivia);
        if (closed < 0) {
          return {
            offset: match ? start + match[1].length : start,
            reason: end < 0 ? 'unterminated-literal' : 'unclosed-comment',
            ...(match
              ? { idKey: normalizeExpressIdKey(match[2]), typeUpper, attrStart }
              : {}),
          };
        }
        if (closed === 0) {
          const resync = resyncStatement(text, quoteStart + 1, trivia, failedHeads);
          resyncEnd = resync.end;
          i = resync.next;
          break;
        }
        i = end;
      } else if (c === '/' && text[i] === '*') {
        const next = trivia.skip(i - 1, true);
        if (next < 0) {
          return {
            offset: match ? start + match[1].length : start,
            reason: 'unclosed-comment',
            ...(match
              ? { idKey: normalizeExpressIdKey(match[2]), typeUpper, attrStart }
              : {}),
          };
        }
        i = next;
      } else if (c === ';') break;
      else if (c === '=') sawBareEquals = true;
      else if (c === '#' && i - 1 > start && isBareRecordHeadAt(text, i - 1, trivia)) {
        stoppedAtRecordHead = true;
        i -= 1;
        break;
      } else if (c === '(') depth++;
      else if (c === ')' && depth > 0 && --depth === 0 && hasArgs) {
        tail.lastIndex = i;
        if (tail.test(text)) {
          attrEnd = i;
          i = tail.lastIndex;
          break;
        }
        hasArgs = false;
      }
    }
    if (!match) {
      const stmtEnd = resyncEnd ?? i;
      if (resyncEnd === undefined && !sawQuote) {
        if (fallbackHeader === 0 && isSectionKeyword(text, start, stmtEnd, 'HEADER')) {
          fallbackHeader = 1;
          afterEndSec = false;
          continue;
        }
        if (isSectionKeyword(text, start, stmtEnd, 'ENDSEC')) {
          if (fallbackHeader === 1) fallbackHeader = 2;
          afterEndSec = true;
          continue;
        }
      }
      const wasAfterEndSec = afterEndSec;
      afterEndSec = false;
      if (resyncEnd !== undefined || sawQuote || stoppedAtRecordHead) {
        const isLateDataMarker = wasAfterEndSec && resyncEnd === undefined
          && isDataSectionMarker(text, start, stmtEnd) && !hasLiteralScannerHazard(text, start, stmtEnd);
        const inData = !isLateDataMarker && (dataStart >= 0
          ? stmtEnd > dataStart
          : fallbackHeader !== 1 || resyncEnd !== undefined || !isCleanHeaderStatement(text, start, stmtEnd)
            || hasLiteralScannerHazard(text, start, stmtEnd));
        yield {
          kind: 'unmatched',
          start,
          end: stmtEnd,
          resynced: resyncEnd !== undefined,
          inData,
          hasQuote: sawQuote,
          stoppedAtRecordHead,
        };
      }
      continue;
    }
    afterEndSec = false;
    if (fallbackHeader !== 2) fallbackHeader = 2;
    const declStart = start + match[1].length;
    yield {
      kind: 'entity',
      start: declStart,
      end: resyncEnd ?? i,
      id: Number(match[2]),
      idKey: normalizeExpressIdKey(match[2]),
      typeUpper,
      attrStart,
      attrEnd,
      resynced: resyncEnd !== undefined,
      hasQuote: sawQuote,
      hasBareEquals: sawBareEquals,
      stoppedAtRecordHead,
    };
  }
}
