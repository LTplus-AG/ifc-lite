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
import {
  hasRecordHeadOfType,
  isStepSpaceCode,
  normalizeExpressIdKey,
  scheduleSourceIds,
  stepDeclarations,
  type StepEntityStatement,
} from './export-schedule-step-scan.js';

export { scheduleSourceIds };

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
 *
 * Comment-free framed or cleanly split always-schedule records strip normally,
 * and comment-free framed or cleanly split non-strip records stay untouched.
 * Every resynced schedule-strip relation or unsplit/comment-marked span is
 * kept untouched only when nothing schedule-related is at stake: no
 * always-schedule head anywhere in its raw text, and when `scheduleIds` is
 * non-empty, no block-comment markers and no raw `#id` match against
 * `scheduleIds` (even inside a clean leading string). Otherwise
 * `stripScheduleEntities` refuses with an Error instead of guessing: dropping
 * risks losing data if the `#id` was string text or deleting swallowed records,
 * while keeping risks dangling references or duplicate GlobalIds.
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

/** Only these types can be dropped or rewritten in pass 2. */
function isScheduleStripType(typeUpper: string): boolean {
  return (
    ALWAYS_SCHEDULE_TYPES.has(typeUpper) ||
    SOMETIMES_SCHEDULE_TYPES.has(typeUpper) ||
    PRUNED_RELATION_LAYOUTS.has(typeUpper)
  );
}

function throwResyncRefusal(stmt: StepEntityStatement, reason: string): never {
  const typeLabel = stmt.typeUpper || 'complex instance';
  throw new Error(
    `Cannot rewrite the schedule: record #${stmt.idKey} (${typeLabel}) ${reason}. Fix the source file or discard schedule edits to export.`,
  );
}

const hasCommentMarker = (raw: string): boolean => raw.includes('/*') || raw.includes('*/');

/**
 * First `#N` token in `raw` whose normalized key is in `ids`, ignoring quote
 * and comment state. Used for resynced spans and `referencesAnyId` fallback.
 */
function firstRawReferencedId(raw: string, ids: ReadonlySet<string>): string | undefined {
  for (const m of raw.matchAll(/#(\d+)/g)) {
    const idKey = normalizeExpressIdKey(m[1]);
    if (ids.has(idKey)) return idKey;
  }
  return undefined;
}

/**
 * Strip all schedule entities and schedule-only relations from STEP text:
 * comment-free framed or cleanly split always-schedule records strip normally,
 * comment-free framed or cleanly split non-strip records stay untouched, and
 * resynced strip relations or unsplit/comment-marked spans refuse when their
 * raw text has an always-schedule head or (when `scheduleIds` is non-empty)
 * contains block-comment markers or any raw `#N` match in `scheduleIds`.
 */
export function stripScheduleEntities(stepContent: string): string {
  // Keep complete entity statements for the second pass. A complex or
  // unreadable declaration still reserves its id during injection.
  const statements: StepEntityStatement[] = [];
  const scheduleIds = new Set<string>();
  const resyncedSpans: Array<{ stmt: StepEntityStatement; raw: string }> = [];
  const collectStatement = (stmt: StepEntityStatement): void => {
    if (!stmt.typeUpper || !isScheduleStripType(stmt.typeUpper)) return;
    if (stmt.resynced && !ALWAYS_SCHEDULE_TYPES.has(stmt.typeUpper)) {
      resyncedSpans.push({ stmt, raw: stepContent.slice(stmt.start, stmt.end) });
      return;
    }
    if (ALWAYS_SCHEDULE_TYPES.has(stmt.typeUpper)) scheduleIds.add(stmt.idKey);
    statements.push(stmt);
  };
  for (const stmt of stepDeclarations(stepContent)) {
    if (stmt.resynced) {
      const raw = stepContent.slice(stmt.start, stmt.end);
      if (hasCommentMarker(raw)) {
        resyncedSpans.push({ stmt, raw });
        continue;
      }
      if (stmt.attrEnd < 0) {
        const split = findSplitBeforeTrailingRecords(stepContent, stmt.start, stmt.end);
        if (split === undefined) {
          resyncedSpans.push({ stmt, raw });
          continue;
        }
        collectStatement({ ...stmt, end: split.prefixEnd, attrEnd: split.prefixAttrEnd });
        for (const trailingStmt of split.trailing) collectStatement(trailingStmt);
        continue;
      }
    } else if (stmt.attrEnd < 0) {
      continue;
    }
    collectStatement(stmt);
  }

  for (const { stmt, raw } of resyncedSpans) {
    if (ALWAYS_SCHEDULE_TYPES.has(stmt.typeUpper) || hasRecordHeadOfType(raw, ALWAYS_SCHEDULE_TYPES)) {
      throwResyncRefusal(stmt, 'has an unescaped apostrophe in a string, so its extent is ambiguous');
    }
  }

  if (scheduleIds.size === 0) {
    // No "always" schedule entities. There can't be any schedule-related
    // relationship entities either; nothing to strip.
    return stepContent;
  }

  for (const { stmt, raw } of resyncedSpans) {
    if (hasCommentMarker(raw)) {
      throwResyncRefusal(stmt, 'contains /* or */ in an unescaped-apostrophe record');
    }
    const matchedId = firstRawReferencedId(raw, scheduleIds);
    if (matchedId !== undefined) {
      throwResyncRefusal(stmt, `mentions schedule record #${matchedId} in an unescaped-apostrophe record`);
    }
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

/**
 * When a resynced span was rejected by `stepRecordFrame` because it swallows
 * trailing records (for example `#5=IFCTASK('it's,');#2=IFCWALL(',',1);`), find
 * the semicolon that closes the first valid record and leaves a clean sequence
 * of complete declarations behind.
 */
function findSplitBeforeTrailingRecords(
  text: string,
  start: number,
  end: number,
): { prefixEnd: number; prefixAttrEnd: number; trailing: StepEntityStatement[] } | undefined {
  const span = text.slice(start, end);
  for (let semi = span.indexOf(';'); semi !== -1 && semi + 1 < span.length; semi = span.indexOf(';', semi + 1)) {
    let prev = semi - 1;
    while (prev >= 0 && isStepSpaceCode(span.charCodeAt(prev))) prev--;
    if (prev < 0 || (span.charCodeAt(prev) !== 0x29 /* ) */ && span.charCodeAt(prev) !== 0x2f /* / */)) {
      continue;
    }
    const afterSemi = skipStepTrivia(span, semi + 1);
    if (afterSemi < 0 || afterSemi >= span.length || span.charCodeAt(afterSemi) !== 0x23 /* # */) {
      continue;
    }
    const frame = stepRecordFrame(span.slice(0, semi + 1));
    if (frame === null) continue;
    const offset = start + semi + 1;
    const trailing = collectCompleteDeclarations(span.slice(semi + 1), offset);
    if (trailing !== undefined) {
      return { prefixEnd: offset, prefixAttrEnd: start + frame.close + 1, trailing };
    }
  }
  return undefined;
}

function collectCompleteDeclarations(rem: string, offset: number): StepEntityStatement[] | undefined {
  const decls = stepDeclarations(rem);
  const trailing: StepEntityStatement[] = [];
  let cursor = 0;
  for (;;) {
    const next = decls.next();
    if (next.done) {
      if (next.value !== undefined) return undefined;
      break;
    }
    const stmt = next.value;
    const expectedStart = skipStepTrivia(rem, cursor);
    if (expectedStart < 0 || stmt.start !== expectedStart) return undefined;
    if (stmt.attrEnd < 0) return undefined;
    cursor = stmt.end;
    trailing.push({
      ...stmt,
      start: stmt.start + offset,
      end: stmt.end + offset,
      attrStart: stmt.attrStart + offset,
      attrEnd: stmt.attrEnd + offset,
    });
  }
  return trailing.length > 0 && skipStepTrivia(rem, cursor) === rem.length ? trailing : undefined;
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
  // STEP allows `/* … */` comments between tokens; a reference aggregate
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
 * True when any `#N` token in `rest` has N in `ids`. Clean string literals and
 * closed block comments are skipped until the first unclosed comment,
 * unclosed/unclean apostrophe, or stray apostrophe outside a literal position
 * (not following `,` or `(` plus trivia); from that point onward the scan
 * switches to raw mode so paired stray apostrophes cannot hide a real reference.
 */
function referencesAnyId(rest: string, ids: ReadonlySet<string>): boolean {
  const lastCloser = rest.lastIndexOf('*/');
  let i = 0;
  let afterDelim = true;
  while (i < rest.length) {
    const c = rest.charCodeAt(i);
    if (isStepSpaceCode(c)) {
      i++;
    } else if (c === 0x2f /* / */ && rest.charCodeAt(i + 1) === 0x2a /* * */) {
      if (lastCloser >= i + 2) {
        i = rest.indexOf('*/', i + 2) + 2;
      } else {
        return firstRawReferencedId(rest.slice(i), ids) !== undefined;
      }
    } else if (c === 0x27 /* ' */) {
      if (afterDelim) {
        const end = stepStringLiteralEnd(rest, i);
        const closed = end < 0 ? -1 : literalClosedCleanly(rest, end);
        if (closed === 1 || (closed === 0 && skipStepTrivia(rest, end) === rest.length)) {
          let wrap = end;
          while (wrap < rest.length && (rest.charCodeAt(wrap) === 0x0a || rest.charCodeAt(wrap) === 0x0d)) wrap++;
          afterDelim = wrap > end && rest.charCodeAt(wrap) === 0x27;
          i = end;
          continue;
        }
      }
      return firstRawReferencedId(rest.slice(i), ids) !== undefined;
    } else if (c === 0x23 /* # */) {
      let d = i + 1;
      while (d < rest.length && rest.charCodeAt(d) >= 0x30 && rest.charCodeAt(d) <= 0x39) d++;
      if (d > i + 1 && ids.has(normalizeExpressIdKey(rest.slice(i + 1, d)))) return true;
      afterDelim = false;
      i = d;
    } else {
      afterDelim = c === 0x2c /* , */ || c === 0x28 /* ( */;
      i++;
    }
  }
  return false;
}
