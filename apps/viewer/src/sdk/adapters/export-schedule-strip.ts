/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `stripScheduleEntities` and its reference/pruning helpers: removes every 4D
 * record from STEP text for `export-adapter.ts`'s edited-schedule rewrite path.
 * Pure string in / string out: it never touches the store, the viewer, or the DOM.
 */

import { splitStepTopLevel, stepStringLiteralEnd } from '@ifc-lite/encoding';
import { literalClosedCleanly } from '@ifc-lite/export';
import {
  scheduleSourceIds,
  stepDeclarations,
  type StepEntityStatement,
  type StepScanStop,
} from './export-schedule-step-scan.js';
import {
  createCommentCloserFinder,
  firstNonTriviaOffset,
  formatRecordTypeLabel,
  isDigitCode,
  isStepSpaceCode,
  normalizeExpressIdKey,
  scanStepKeywordEnd,
} from './export-schedule-step-tokens.js';

export { scheduleSourceIds };

/**
 * Remove every schedule-related entity declaration from the STEP body.
 *
 * Two-pass:
 *   1. Validate every statement up front and collect express IDs whose entity
 *      type is in the "always a schedule entity" set (`IfcTask`,
 *      `IfcWorkSchedule`, `IfcWorkPlan`, `IfcTaskTime`, `IfcLagTime`,
 *      `IfcWorkCalendar` + its own entities). Refuse the entire rewrite on
 *      the first failure rather than guessing record-by-record: any resync
 *      by `stepDeclarations`, malformed apostrophe position (not after `(`,
 *      `,`, or wrapped `''` continuation modulo trivia) or unclean close,
 *      early stop on an unterminated string literal or unclosed comment,
 *      malformed unmatched/HEADER statement, or string literal containing a
 *      record head (`#id = TYPE(` or `#id = (`).
 *   2. Drop records whose ID is in that set or whose sometimes-schedule type
 *      (`IfcRelSequence`, `IfcRelAssignsToProcess`, `IfcRelAssignsToControl`)
 *      references one. `IfcRelNests` and `IfcRelAssignsToProduct` are pruned
 *      instead (dropped only when no non-schedule RelatedObjects remain),
 *      keeping cost-item/resource nests and cost items pricing a product;
 *      task outputs (#6749) are re-emitted by the serializer.
 */
const ALWAYS_SCHEDULE_TYPES: ReadonlySet<string> = new Set([
  'IFCTASK',
  'IFCWORKSCHEDULE',
  'IFCWORKPLAN',
  'IFCTASKTIME',
  'IFCTASKTIMERECURRING',
  'IFCLAGTIME',
  // #4830. Each of the three below is reachable ONLY from the 4D pipeline:
  // IfcWorkTime from a calendar's WorkingTimes/ExceptionTimes,
  // IfcRecurrencePattern from an IfcWorkTime or IfcTaskTimeRecurring,
  // IfcTimePeriod from a pattern's TimePeriods, so all are schedule-owned.
  // Leaving them while the serializer re-emits the calendar would duplicate
  // the whole calendar on every edited export.
  'IFCWORKCALENDAR',
  'IFCWORKTIME',
  'IFCRECURRENCEPATTERN',
  'IFCTIMEPERIOD',
]);

const SOMETIMES_SCHEDULE_TYPES: ReadonlySet<string> = new Set([
  'IFCRELSEQUENCE',
  'IFCRELASSIGNSTOPROCESS',
  'IFCRELASSIGNSTOCONTROL',
]);

/** Only these types can be dropped or rewritten in pass 2. */
function isScheduleStripType(typeUpper: string): boolean {
  return (
    ALWAYS_SCHEDULE_TYPES.has(typeUpper) ||
    SOMETIMES_SCHEDULE_TYPES.has(typeUpper) ||
    PRUNED_RELATION_LAYOUTS.has(typeUpper)
  );
}

function refuseSchedule(subject: string, detail: string): never {
  throw new Error(
    `Cannot rewrite the schedule: ${subject} ${detail}, so the file cannot be parsed reliably. Fix the source file or discard schedule edits to export.`,
  );
}

const UNESCAPED_APOSTROPHE = 'has an unescaped apostrophe';
const LITERAL_RECORD_BOUNDARY = 'has a string literal that spans a record boundary';
const UNTERMINATED_LITERAL = 'has an unterminated string literal';
const UNCLOSED_COMMENT = 'has an unclosed comment';

function recordSubject(text: string, idKey: string, typeUpper: string, attrStart: number): string {
  return `record #${idKey} (${formatRecordTypeLabel(text, typeUpper, attrStart)})`;
}

function throwMalformedRecord(text: string, stmt: StepEntityStatement, detail = UNESCAPED_APOSTROPHE): never {
  return refuseSchedule(recordSubject(text, stmt.idKey, stmt.typeUpper, stmt.attrStart), detail);
}

function throwMalformedUnmatched(text: string, start: number, end: number, detail = UNESCAPED_APOSTROPHE): never {
  return refuseSchedule(
    `malformed STEP statement at character offset ${firstNonTriviaOffset(text, start, end)}`,
    detail,
  );
}

function throwEarlyStop(text: string, stop: StepScanStop): never {
  const detail = stop.reason === 'unterminated-literal' ? UNTERMINATED_LITERAL : UNCLOSED_COMMENT;
  const subject = stop.idKey !== undefined
    ? recordSubject(text, stop.idKey, stop.typeUpper ?? '', stop.attrStart ?? -1)
    : `malformed STEP text at character offset ${firstNonTriviaOffset(text, stop.offset, text.length)}`;
  return refuseSchedule(subject, detail);
}

/** True when `text[start..end)` contains `#digits = (` or `#digits = [!]UPPER_KEYWORD (` modulo STEP trivia. */
function hasLiteralRecordBoundary(text: string, start: number, end: number): boolean {
  if (end - start < 4) return false;
  const body = text.slice(start, end);
  let hash = body.indexOf('#');
  if (hash < 0) return false;
  const len = body.length;
  const findCloser = createCommentCloserFinder(body);
  let triviaMemo: Map<number, number> | undefined;
  let failedAt: Set<number> | undefined;
  const skipTrivia = (from: number): number => {
    let p = from;
    let trail: number[] | undefined;
    for (;;) {
      while (p < len && isStepSpaceCode(body.charCodeAt(p))) p++;
      if (p + 1 >= len || body.charCodeAt(p) !== 0x2f /* / */ || body.charCodeAt(p + 1) !== 0x2a /* * */) break;
      const close = findCloser(p + 2);
      if (close < 0) { p = -1; break; }
      p = close + 2;
      const cached = triviaMemo?.get(p);
      if (cached !== undefined) { p = cached; break; }
      (trail ??= []).push(p);
    }
    if (trail !== undefined && (trail.length > 1 || p !== trail[0])) {
      triviaMemo ??= new Map();
      for (const node of trail) triviaMemo.set(node, p);
    }
    return p;
  };
  for (; hash >= 0; hash = body.indexOf('#', hash + 1)) {
    let q = hash + 1;
    while (q < len && isDigitCode(body.charCodeAt(q))) q++;
    if (q === hash + 1) continue;
    const eq = skipTrivia(q);
    if (eq < 0 || eq >= len || body.charCodeAt(eq) !== 0x3d /* = */ || failedAt?.has(eq)) continue;
    const head = skipTrivia(eq + 1);
    if (head >= 0 && head < len) {
      if (body.charCodeAt(head) === 0x28 /* ( */) return true;
      if (!failedAt?.has(head)) {
        const kwEnd = scanStepKeywordEnd(body, head, len);
        const open = kwEnd >= 0 ? skipTrivia(kwEnd) : -1;
        if (open >= 0 && open < len && body.charCodeAt(open) === 0x28 /* ( */) return true;
        (failedAt ??= new Set()).add(head);
      }
    }
    (failedAt ??= new Set()).add(eq);
  }
  return false;
}

function malformedLiteralDetail(text: string, start: number, end: number): string | undefined {
  let i = start;
  let afterDelim = false;
  while (i < end) {
    const c = text.charCodeAt(i);
    if (isStepSpaceCode(c)) {
      i++;
    } else if (c === 0x2f /* / */ && i + 1 < end && text.charCodeAt(i + 1) === 0x2a /* * */) {
      const close = text.indexOf('*/', i + 2);
      if (close < 0 || close + 2 > end) return UNCLOSED_COMMENT;
      i = close + 2;
    } else if (c === 0x27 /* ' */) {
      if (!afterDelim) return UNESCAPED_APOSTROPHE;
      const litEnd = stepStringLiteralEnd(text, i);
      if (litEnd < 0) return UNTERMINATED_LITERAL;
      if (litEnd > end || literalClosedCleanly(text, litEnd) !== 1) return UNESCAPED_APOSTROPHE;
      if (hasLiteralRecordBoundary(text, i + 1, litEnd - 1)) return LITERAL_RECORD_BOUNDARY;
      let wrap = litEnd;
      while (wrap < end && (text.charCodeAt(wrap) === 0x0a || text.charCodeAt(wrap) === 0x0d)) wrap++;
      afterDelim = wrap > litEnd && wrap < end && text.charCodeAt(wrap) === 0x27;
      i = litEnd;
    } else {
      afterDelim = c === 0x2c /* , */ || c === 0x28 /* ( */;
      i++;
    }
  }
  return undefined;
}

/**
 * True when `text[start..end)` contains an apostrophe outside `(`, `,`, or
 * a wrapped `''` continuation (modulo STEP trivia), an unclean close, a
 * literal containing a `#digits =` record head, or an unclosed block comment.
 */
export const hasMalformedApostrophe = (text: string, start: number, end: number): boolean =>
  malformedLiteralDetail(text, start, end) !== undefined;

/**
 * Strip all schedule entities and schedule-only relations from well-formed
 * STEP text, or refuse the entire rewrite on: scanner resync, malformed
 * apostrophe position/close, incomplete records containing an apostrophe,
 * early stop on an unterminated literal or unclosed comment, malformed
 * unmatched/HEADER statements, or a literal spanning a record boundary.
 * Accepted false refusal: any well-formed literal whose text contains `#N=`
 * followed by an uppercase STEP keyword (`[!]A-Z` + `A-Z0-9_`, per
 * ISO 10303-21) and `(` (or `#N=(` for a complex instance) is refused,
 * because it cannot be told apart from a swallowed record without guessing.
 */
export function stripScheduleEntities(stepContent: string): string {
  const statements: StepEntityStatement[] = [];
  const scheduleIds = new Set<string>();
  let nextQuote = stepContent.indexOf("'");
  const hasQuoteInRange = (start: number, end: number): boolean => {
    if (nextQuote >= 0 && nextQuote < start) nextQuote = stepContent.indexOf("'", start);
    return nextQuote >= 0 && nextQuote < end;
  };
  const statementFailure = (resynced: boolean, start: number, end: number): string | undefined => {
    if (resynced) return UNESCAPED_APOSTROPHE;
    return hasQuoteInRange(start, end) ? malformedLiteralDetail(stepContent, start, end) : undefined;
  };
  const declarations = stepDeclarations(stepContent);
  for (;;) {
    const next = declarations.next();
    if (next.done) {
      if (next.value !== undefined) throwEarlyStop(stepContent, next.value);
      break;
    }
    const stmt = next.value;
    if (stmt.kind === 'unmatched') {
      const detail = statementFailure(stmt.resynced, stmt.start, stmt.end);
      if (detail !== undefined) throwMalformedUnmatched(stepContent, stmt.start, stmt.end, detail);
      continue;
    }
    const rangeEnd = stmt.attrEnd >= 0 ? stmt.attrEnd : stmt.end;
    const detail = statementFailure(stmt.resynced, stmt.attrStart, rangeEnd)
      ?? (stmt.attrEnd < 0 && hasQuoteInRange(stmt.attrStart, rangeEnd) ? UNESCAPED_APOSTROPHE : undefined);
    if (detail !== undefined) throwMalformedRecord(stepContent, stmt, detail);
    if (stmt.attrEnd < 0 || !isScheduleStripType(stmt.typeUpper)) continue;
    if (ALWAYS_SCHEDULE_TYPES.has(stmt.typeUpper)) scheduleIds.add(stmt.idKey);
    statements.push(stmt);
  }

  if (scheduleIds.size === 0) {
    // No "always" schedule entities. There can't be any schedule-related
    // relationship entities either; nothing to strip.
    return stepContent;
  }

  // Pass 2: collect statement edits. Most schedule records are deleted;
  // mixed IfcRelNests records are rewritten so non-schedule children remain.
  const edits: Array<{ start: number; end: number; replacement: string }> = [];
  let cursor = 0;
  for (const stmt of statements) {
    const action = classifyScheduleStatement(stmt, stepContent.slice(stmt.attrStart, stmt.attrEnd), scheduleIds);
    if (action === 'drop') {
      let end = stmt.end;
      // Also consume a trailing newline so we don't leave blank lines
      // scattered where schedule statements used to live.
      if (stepContent[end] === '\r') end++;
      if (stepContent[end] === '\n') end++;
      edits.push({ start: stmt.start, end, replacement: '' });
    } else if (action !== 'keep') {
      edits.push({ start: stmt.attrStart, end: stmt.attrEnd, replacement: action.attributesText });
    }
  }

  if (edits.length === 0) return stepContent;
  let out = '';
  for (const edit of edits) {
    out += stepContent.slice(cursor, edit.start);
    out += edit.replacement;
    cursor = edit.end;
  }
  out += stepContent.slice(cursor);
  return out;
}

type StripAction = 'keep' | 'drop' | { attributesText: string };

/** Per-statement classification: keep, drop, or rewrite this record. */
function classifyScheduleStatement(
  stmt: StepEntityStatement,
  attributesText: string,
  scheduleIds: ReadonlySet<string>,
): StripAction {
  if (scheduleIds.has(stmt.idKey)) return 'drop'; // Always-schedule entity itself.
  if (SOMETIMES_SCHEDULE_TYPES.has(stmt.typeUpper)) {
    // Relationship entity; strip only if it references a schedule id.
    return referencesAnyId(attributesText, scheduleIds) ? 'drop' : 'keep';
  }
  const layout = PRUNED_RELATION_LAYOUTS.get(stmt.typeUpper);
  return layout ? classifyPrunedRelation(attributesText, scheduleIds, layout) : 'keep';
}

/** Attribute positions of a relation whose RelatedObjects may mix schedule and non-schedule ids. */
interface PrunedRelationLayout {
  arity: number;
  relating: number;
  related: number;
}

const PRUNED_RELATION_LAYOUTS: ReadonlyMap<string, PrunedRelationLayout> = new Map([
  // IfcRelNests: GlobalId, OwnerHistory, Name, Description,
  // RelatingObject, RelatedObjects.
  ['IFCRELNESTS', { arity: 6, relating: 4, related: 5 }],
  // IfcRelAssignsToProduct: GlobalId, OwnerHistory, Name, Description,
  // RelatedObjects, RelatedObjectsType, RelatingProduct.
  ['IFCRELASSIGNSTOPRODUCT', { arity: 7, relating: 6, related: 4 }],
]);

function classifyPrunedRelation(
  attributesText: string,
  scheduleIds: ReadonlySet<string>,
  layout: PrunedRelationLayout,
): StripAction {
  const attributes = splitTopLevelAttributes(attributesText);
  if (attributes.length !== layout.arity) {
    return referencesAnyId(attributesText, scheduleIds) ? 'drop' : 'keep';
  }
  const relatingId = parseStepRef(attributes[layout.relating]);
  if (relatingId !== undefined && scheduleIds.has(relatingId)) return 'drop';

  const related = splitReferenceAggregate(attributes[layout.related]);
  if (related === undefined) {
    return referencesAnyId(attributes[layout.related], scheduleIds) ? 'drop' : 'keep';
  }
  const remaining = related.filter(ref => !scheduleIds.has(ref.id));
  if (remaining.length === related.length) return 'keep';
  if (remaining.length === 0) return 'drop';
  attributes[layout.related] = `(${remaining.map(ref => ref.text).join(',')})`;
  return { attributesText: `(${attributes.join(',')})` };
}

function splitTopLevelAttributes(attributesText: string): string[] {
  if (!attributesText.startsWith('(') || !attributesText.endsWith(')')) return [];
  // The shared quote-, nesting- and comment-aware splitter (#7785): a comma
  // inside a `/* ... */` comment is not an attribute boundary.
  return splitStepTopLevel(attributesText.slice(1, -1));
}

function parseStepRef(value: string): string | undefined {
  const match = /^#(\d+)$/.exec(value.trim());
  return match ? normalizeExpressIdKey(match[1]) : undefined;
}

function splitReferenceAggregate(value: string): Array<{ id: string; text: string }> | undefined {
  // STEP allows `/* ... */` comments between tokens; a reference aggregate
  // holds no string literals, so stripping them here is safe.
  const trimmed = value.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) return undefined;
  const members = trimmed.slice(1, -1).split(',');
  const refs: Array<{ id: string; text: string }> = [];
  for (const member of members) {
    const text = member.trim();
    const id = parseStepRef(text);
    if (id === undefined) return undefined;
    refs.push({ id, text });
  }
  return refs;
}

/**
 * True when any `#N` token in `rest` (outside string literals and closed
 * block comments) has N in `ids`. Refuses via `refuseSchedule` on an unclosed
 * comment or unterminated string literal instead of silently dropping records.
 */
export function referencesAnyId(rest: string, ids: ReadonlySet<string>): boolean {
  let i = 0;
  while (i < rest.length) {
    const c = rest.charCodeAt(i);
    if (c === 0x2f /* / */ && rest.charCodeAt(i + 1) === 0x2a /* * */) {
      const end = rest.indexOf('*/', i + 2);
      if (end < 0) refuseSchedule('malformed STEP text', UNCLOSED_COMMENT);
      i = end + 2;
    } else if (c === 0x27 /* ' */) {
      const end = stepStringLiteralEnd(rest, i);
      if (end < 0) refuseSchedule('malformed STEP text', UNTERMINATED_LITERAL);
      i = end;
    } else if (c === 0x23 /* # */) {
      let d = i + 1;
      while (d < rest.length && rest.charCodeAt(d) >= 0x30 && rest.charCodeAt(d) <= 0x39) d++;
      if (d > i + 1 && ids.has(normalizeExpressIdKey(rest.slice(i + 1, d)))) return true;
      i = d;
    } else {
      i++;
    }
  }
  return false;
}
