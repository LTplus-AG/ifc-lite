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
import { stepRecordFrame } from '@ifc-lite/export';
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

interface TriviaMemo {
  noCloserFrom: number;
}

function isStepSpaceCode(code: number): boolean {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d);
}

function isDigitCode(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function skipTriviaAt(text: string, from: number, state: TriviaMemo): number {
  let p = from;
  for (;;) {
    while (p < text.length && isStepSpaceCode(text.charCodeAt(p))) p++;
    if (text.charCodeAt(p) !== 0x2f || text.charCodeAt(p + 1) !== 0x2a) return p;
    if (p + 2 >= state.noCloserFrom) return -1;
    const end = text.indexOf('*/', p + 2);
    if (end < 0) {
      state.noCloserFrom = Math.min(state.noCloserFrom, p + 2);
      return -1;
    }
    p = end + 2;
  }
}

/** 1 when cleanly closed at `,`/`)`/wrapped `''`, 0 on stray apostrophe, -1 on unclosed comment. */
function literalClosedCleanly(text: string, end: number, state: TriviaMemo): -1 | 0 | 1 {
  const after = text.charCodeAt(end);
  if (after === 0x2c || after === 0x29) return 1;
  let wrap = end;
  while (wrap < text.length && (text.charCodeAt(wrap) === 0x0a || text.charCodeAt(wrap) === 0x0d)) wrap++;
  if (wrap > end && text.charCodeAt(wrap) === 0x27) return 1;
  const next = skipTriviaAt(text, end, state);
  if (next < 0) return -1;
  const code = text.charCodeAt(next);
  return code === 0x2c || code === 0x29 ? 1 : 0;
}

function matchesResyncHead(text: string, q: number, state: TriviaMemo): boolean {
  const c = text.charCodeAt(q);
  if (c === 0x23 /* # */) {
    let d = q + 1;
    while (d < text.length && isDigitCode(text.charCodeAt(d))) d++;
    if (d === q + 1) return false;
    const eq = skipTriviaAt(text, d, state);
    return eq >= 0 && text.charCodeAt(eq) === 0x3d /* = */;
  }
  if ((c === 0x45 || c === 0x65) && text.slice(q, q + 6).toUpperCase() === 'ENDSEC') {
    const semi = skipTriviaAt(text, q + 6, state);
    return semi >= 0 && text.charCodeAt(semi) === 0x3b /* ; */;
  }
  return false;
}

/** Recover the next declaration or ENDSEC boundary after an undoubled apostrophe. */
function resyncStatement(text: string, from: number, state: TriviaMemo): { end: number; next: number } {
  let p = from;
  while (p < text.length) {
    const c = text.charCodeAt(p);
    if (c === 0x0d || c === 0x0a) {
      const lineEnd = p;
      p += c === 0x0d && text.charCodeAt(p + 1) === 0x0a ? 2 : 1;
      let q = p;
      while (q < text.length && (text.charCodeAt(q) === 0x20 || text.charCodeAt(q) === 0x09)) q++;
      if (matchesResyncHead(text, q, state)) return { end: lineEnd, next: q };
    } else if (c === 0x3b /* ; */) {
      const afterSemi = p + 1;
      let q = afterSemi;
      while (q < text.length && (text.charCodeAt(q) === 0x20 || text.charCodeAt(q) === 0x09)) q++;
      const nextCode = text.charCodeAt(q);
      if (nextCode === 0x0d || nextCode === 0x0a) {
        p = q;
        continue;
      }
      if (matchesResyncHead(text, q, state)) return { end: afterSemi, next: q };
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
  const triviaState: TriviaMemo = { noCloserFrom: text.length };
  let i = 0;
  while (i < text.length) {
    const start = i;
    head.lastIndex = i;
    const match = head.exec(text);
    if (match) i = head.lastIndex;
    const attrStart = i;
    const hasArgs = text[attrStart] === '(';
    let attrEnd = -1;
    let stmtEnd = -1;
    let depth = 0;
    while (i < text.length) {
      const c = text[i++];
      if (c === "'") {
        // Includes doubled quotes and PAGE directive operands (#7589).
        const quoteStart = i - 1;
        const end = stepStringLiteralEnd(text, quoteStart);
        if (end < 0) {
          const resync = resyncStatement(text, quoteStart + 1, triviaState);
          stmtEnd = resync.end;
          i = resync.next;
          break;
        }
        const closed = literalClosedCleanly(text, end, triviaState);
        if (closed < 0) {
          i = text.length;
          break;
        }
        if (closed === 0) {
          const resync = resyncStatement(text, quoteStart + 1, triviaState);
          stmtEnd = resync.end;
          i = resync.next;
          break;
        }
        i = end;
      } else if (c === '/' && text[i] === '*') {
        const end = text.indexOf('*/', i + 1);
        if (end < 0) {
          i = text.length;
          break;
        }
        i = end + 2;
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
      const end = stmtEnd >= 0 ? stmtEnd : i;
      if (stmtEnd >= 0 && hasArgs && match[3]) {
        const frame = stepRecordFrame(text.slice(declStart, end));
        if (frame) attrEnd = declStart + frame.close + 1;
      }
      yield { start: declStart, end, id, typeUpper: match[3].toUpperCase(), attrStart, attrEnd };
    }
  }
}

/** True iff any `#N` token in `rest` has N in the given set. */
function referencesAnyId(rest: string, ids: ReadonlySet<number>): boolean {
  const refRegex = /'|\/\*|#(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = refRegex.exec(rest)) !== null) {
    if (m[0] === '/*') {
      const end = rest.indexOf('*/', refRegex.lastIndex);
      if (end < 0) return false;
      refRegex.lastIndex = end + 2;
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
