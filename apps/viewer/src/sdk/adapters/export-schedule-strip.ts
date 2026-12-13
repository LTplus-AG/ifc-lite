/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `stripScheduleEntities` and the STEP statement tokenizer it walks with —
 * the "remove every 4D record from this STEP text" half of
 * `export-adapter.ts`'s schedule rewrite path, split into its own module so
 * that file stays under its recorded module-size budget (see
 * `scripts/module-size-allowlist.txt`). Pure string in / string out: it
 * never touches the store, the viewer, or the DOM.
 */

import { splitStepTopLevel, stepStringLiteralEnd } from '@ifc-lite/encoding';
import { literalClosedCleanly, skipStepTrivia, stepRecordFrame } from '@ifc-lite/export';
import { STEP_TRIVIA } from '@ifc-lite/parser';

/**
 * Remove every schedule-related entity declaration from the STEP body.
 *
 * Two-pass:
 *   1. Identify every express ID whose entity type is in the "always a
 *      schedule entity" set (`IfcTask`, `IfcWorkSchedule`, `IfcWorkPlan`,
 *      `IfcTaskTime`, `IfcLagTime`, `IfcWorkCalendar` + its own entities).
 *   2. Drop lines whose ID is in that set OR whose entity type is one of
 *      the sometimes-schedule types (`IfcRelSequence`, `IfcRelAssignsTo-
 *      Process`, `IfcRelAssignsToControl`) and references any ID from
 *      step 1. `IfcRelNests` and `IfcRelAssignsToProduct` are pruned
 *      instead: schedule ids leave their RelatedObjects, and the record is
 *      dropped only when nothing else remains.
 *
 * The pruning keeps cost-item/resource nests and cost items pricing a
 * product, which share those entities but aren't schedule-owned. The
 * serializer re-emits the task side of IfcRelAssignsToProduct (task
 * outputs, #6749), so leaving it would point at a deleted IfcTask.
 */
const ALWAYS_SCHEDULE_TYPES: ReadonlySet<string> = new Set([
  'IFCTASK',
  'IFCWORKSCHEDULE',
  'IFCWORKPLAN',
  'IFCTASKTIME',
  'IFCTASKTIMERECURRING',
  'IFCLAGTIME',
  // #4830. Each of the three below is reachable ONLY from the 4D pipeline —
  // IfcWorkTime from a calendar's WorkingTimes/ExceptionTimes,
  // IfcRecurrencePattern from an IfcWorkTime or IfcTaskTimeRecurring,
  // IfcTimePeriod from a pattern's TimePeriods — so all are schedule-owned.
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

export function stripScheduleEntities(stepContent: string): string {
  // Keep complete entity statements for the second pass. A complex or
  // unreadable declaration still reserves its id during injection.
  const statements: StepEntityStatement[] = [];
  const scheduleIds = new Set<number>();
  for (const stmt of stepDeclarations(stepContent)) {
    if (stmt.attrEnd < 0 || !stmt.typeUpper) continue;
    const always = ALWAYS_SCHEDULE_TYPES.has(stmt.typeUpper);
    if (always) scheduleIds.add(stmt.id);
    // Only these types can be dropped or rewritten in pass 2.
    if (always || SOMETIMES_SCHEDULE_TYPES.has(stmt.typeUpper) || PRUNED_RELATION_LAYOUTS.has(stmt.typeUpper)) {
      statements.push(stmt);
    }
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
  scheduleIds: ReadonlySet<number>,
): StripAction {
  if (scheduleIds.has(stmt.id)) return 'drop'; // Always-schedule entity itself.
  if (SOMETIMES_SCHEDULE_TYPES.has(stmt.typeUpper)) {
    // Relationship entity; strip only if it references a schedule id.
    return referencesAnyId(attributesText, scheduleIds) ? 'drop' : 'keep';
  }
  const layout = PRUNED_RELATION_LAYOUTS.get(stmt.typeUpper);
  if (layout) return classifyPrunedRelation(attributesText, scheduleIds, layout);
  return 'keep';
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
  scheduleIds: ReadonlySet<number>,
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

function parseStepRef(value: string): number | undefined {
  const match = /^#(\d+)$/.exec(value.trim());
  return match ? parseInt(match[1], 10) : undefined;
}

function splitReferenceAggregate(value: string): Array<{ id: number; text: string }> | undefined {
  // STEP allows `/* … */` comments between tokens; a reference aggregate
  // holds no string literals, so stripping them here is safe.
  const trimmed = value.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) return undefined;
  const members = trimmed.slice(1, -1).split(',');
  const refs: Array<{ id: number; text: string }> = [];
  for (const member of members) {
    const text = member.trim();
    const id = parseStepRef(text);
    if (id === undefined) return undefined;
    refs.push({ id, text });
  }
  return refs;
}

interface StepEntityStatement {
  start: number;
  end: number;
  id: number;
  typeUpper: string;
  attrStart: number;
  /** One past the closing parenthesis, or -1 for an incomplete record. */
  attrEnd: number;
}

/** Reserve all declared ids, including complex instances. Only read owners at statement boundaries. */
export function scheduleSourceIds(text: string): { maxId: number; ownerHistoryId: number | undefined } {
  let maxId = 0;
  let ownerHistoryId: number | undefined;
  for (const { id, typeUpper } of stepDeclarations(text)) {
    maxId = Math.max(maxId, id);
    if (typeUpper === 'IFCOWNERHISTORY') ownerHistoryId ??= id;
  }
  return { maxId, ownerHistoryId };
}

const isDigitCode = (code: number): boolean => code >= 0x30 && code <= 0x39;

const isStepSpaceCode = (code: number): boolean => code === 0x20 || (code >= 0x09 && code <= 0x0d);

function isTypeLeadCode(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
    || code === 0x5f /* _ */ || code === 0x21 /* ! */ || code >= 0x80;
}

function isTypeTokenCode(code: number): boolean {
  return !isStepSpaceCode(code) && code !== 0x28 /* ( */ && code !== 0x29 /* ) */
    && code !== 0x27 /* ' */ && code !== 0x2c /* , */ && code !== 0x3b /* ; */
    && code !== 0x3d /* = */;
}

/** Skip STEP trivia without repeated `indexOf('*\/')` scans past `lastCloser`. */
function skipTriviaBounded(text: string, from: number, lastCloser: number): number {
  if (lastCloser >= from + 2) return skipStepTrivia(text, from);
  let i = from;
  while (i < text.length && isStepSpaceCode(text.charCodeAt(i))) i++;
  return text.charCodeAt(i) === 0x2f && text.charCodeAt(i + 1) === 0x2a ? -1 : i;
}

function literalClosedCleanlyBounded(text: string, end: number, lastCloser: number): -1 | 0 | 1 {
  if (lastCloser < end + 2 && skipTriviaBounded(text, end, lastCloser) < 0) return -1;
  return literalClosedCleanly(text, end);
}

/** True when `quotePos` follows a `,` or `(` argument delimiter within the resync window. */
function followsArgDelimiter(text: string, from: number, quotePos: number): boolean {
  let k = quotePos - 1;
  while (k >= from && isStepSpaceCode(text.charCodeAt(k))) k--;
  if (k < from) return false;
  const code = text.charCodeAt(k);
  return code === 0x2c /* , */ || code === 0x28 /* ( */;
}

/** `lastCloser` is `text.lastIndexOf('*\/')`, computed once per text. */
function matchesResyncHead(text: string, q: number, lastCloser: number): boolean {
  const c = text.charCodeAt(q);
  if (c === 0x23 /* # */) {
    let d = q + 1;
    while (d < text.length && isDigitCode(text.charCodeAt(d))) d++;
    if (d === q + 1) return false;
    const eq = skipTriviaBounded(text, d, lastCloser);
    if (eq < 0 || text.charCodeAt(eq) !== 0x3d /* = */) return false;
    const afterEq = skipTriviaBounded(text, eq + 1, lastCloser);
    if (afterEq < 0) return false;
    if (text.charCodeAt(afterEq) === 0x28 /* ( */) return true;
    if (!isTypeLeadCode(text.charCodeAt(afterEq))) return false;
    let kw = afterEq + 1;
    while (
      kw < text.length
      && isTypeTokenCode(text.charCodeAt(kw))
      && !(text.charCodeAt(kw) === 0x2f && text.charCodeAt(kw + 1) === 0x2a)
    ) kw++;
    const open = skipTriviaBounded(text, kw, lastCloser);
    return open >= 0 && text.charCodeAt(open) === 0x28 /* ( */;
  }
  if ((c === 0x45 || c === 0x65) && text.slice(q, q + 6).toUpperCase() === 'ENDSEC') {
    const semi = skipTriviaBounded(text, q + 6, lastCloser);
    return semi >= 0 && text.charCodeAt(semi) === 0x3b /* ; */;
  }
  return false;
}

/** Where a declaration or ENDSEC head starts after STEP trivia from `from`, or -1. */
function resyncHeadAfterTrivia(text: string, from: number, lastCloser: number): number {
  const q = skipTriviaBounded(text, from, lastCloser);
  return q >= 0 && matchesResyncHead(text, q, lastCloser) ? q : -1;
}

/** Recover the next declaration or ENDSEC boundary after an undoubled apostrophe. */
function resyncStatement(text: string, from: number, lastCloser: number): { end: number; next: number } {
  let p = from;
  while (p < text.length) {
    const c = text.charCodeAt(p);
    if (c === 0x27 /* ' */ && followsArgDelimiter(text, from, p)) {
      const end = stepStringLiteralEnd(text, p);
      if (end >= 0 && literalClosedCleanlyBounded(text, end, lastCloser) === 1) {
        p = end;
        continue;
      }
    }
    if (c === 0x0d || c === 0x0a) {
      const lineEnd = p;
      p += c === 0x0d && text.charCodeAt(p + 1) === 0x0a ? 2 : 1;
      const head = resyncHeadAfterTrivia(text, p, lastCloser);
      if (head >= 0) return { end: lineEnd, next: head };
    } else if (c === 0x3b /* ; */) {
      const afterSemi = p + 1;
      const head = resyncHeadAfterTrivia(text, afterSemi, lastCloser);
      if (head >= 0) return { end: afterSemi, next: head };
      p = afterSemi;
    } else {
      p++;
    }
  }
  return { end: text.length, next: text.length };
}

/** Walk complete statements, including header text, so only a real declaration can supply an id. */
function* stepDeclarations(text: string): Generator<StepEntityStatement> {
  const head = new RegExp(`(${STEP_TRIVIA})#(\\d+)${STEP_TRIVIA}=${STEP_TRIVIA}([A-Z0-9_]*)${STEP_TRIVIA}`, 'iy');
  const tail = new RegExp(`${STEP_TRIVIA};`, 'y');
  const lastCloser = text.lastIndexOf('*/');
  let i = 0;
  while (i < text.length) {
    const start = i;
    head.lastIndex = i;
    const match = head.exec(text);
    if (match) i = head.lastIndex;
    const attrStart = i;
    const hasArgs = text[attrStart] === '(';
    let attrEnd = -1;
    let resyncEnd: number | undefined;
    let depth = 0;
    while (i < text.length) {
      const c = text[i++];
      if (c === "'") {
        // Includes doubled quotes and PAGE directive operands (#7589).
        const quoteStart = i - 1;
        const end = stepStringLiteralEnd(text, quoteStart);
        const closed = end < 0 ? -1 : literalClosedCleanlyBounded(text, end, lastCloser);
        if (closed < 0) return;
        if (closed === 0) {
          const resync = resyncStatement(text, quoteStart + 1, lastCloser);
          resyncEnd = resync.end;
          i = resync.next;
          if (match && hasArgs && match[3]) {
            const declStart = start + match[1].length;
            const frame = stepRecordFrame(text.slice(declStart, resyncEnd));
            if (frame) attrEnd = declStart + frame.close + 1;
          }
          break;
        }
        i = end;
      } else if (c === '/' && text[i] === '*') {
        const next = skipTriviaBounded(text, i - 1, lastCloser);
        if (next < 0) return;
        i = next;
      } else if (c === ';') break;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0 && hasArgs) {
        tail.lastIndex = i;
        if (tail.test(text)) {
          attrEnd = i;
          i = tail.lastIndex;
          break;
        }
      }
    }
    if (!match) continue;
    const id = Number(match[2]);
    if (Number.isFinite(id)) {
      const declStart = start + match[1].length;
      yield { start: declStart, end: resyncEnd ?? i, id, typeUpper: match[3].toUpperCase(), attrStart, attrEnd };
    }
  }
}

/** True iff any `#N` token in `rest` has N in the given set. */
function referencesAnyId(rest: string, ids: ReadonlySet<number>): boolean {
  const refRegex = /'|\/\*|#(\d+)/g;
  const lastCloser = rest.lastIndexOf('*/');
  let m: RegExpExecArray | null;
  while ((m = refRegex.exec(rest)) !== null) {
    if (m[0] === '/*') {
      // Unclosed: keep scanning raw, matching unclosed strings.
      if (lastCloser >= refRegex.lastIndex) refRegex.lastIndex = rest.indexOf('*/', refRegex.lastIndex) + 2;
      continue;
    }
    if (m[1] === undefined) {
      // A string literal: its `#9` text is not a reference (#7589).
      const end = stepStringLiteralEnd(rest, m.index);
      if (end >= 0) refRegex.lastIndex = end; // unclosed: keep scanning raw, the safe side
      continue;
    }
    if (ids.has(parseInt(m[1], 10))) return true;
  }
  return false;
}
