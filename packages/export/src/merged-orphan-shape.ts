/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A product two merged files share by GlobalId keeps the first file's record
 * and the later one is not written. Its `IfcProductDefinitionShape`, the
 * representations under it and its `IfcLocalPlacement` still were, so nothing
 * owned them and `ShapeOfProduct : SET [1:?]` was empty (#12290).
 *
 * `withholdOrphanedShapes` runs on the finished lines, once, for both writers.
 * Its roots are the dropped product's shape and placement, as the output names
 * them. What it withholds is decided by reachability over what is written:
 *
 * 1. The closure of the roots (every record they name, and so on) are the
 *    candidates.
 * 2. A candidate stays when a record outside the closure names it: a placement
 *    another product hangs from, a shared representation map, a profile, an
 *    item a kept record also uses. What such a kept candidate names stays with it.
 * 3. Records that point INTO the candidates without owning them (styled items,
 *    layer assignments, shape aspects, every `IfcRel*`) do not keep anything
 *    alive. Once the withheld set is known each loses its withheld targets: a
 *    list drops the members, and the record itself goes when a list would be
 *    empty or a single reference is withheld. A record that went this way
 *    takes the same rule to whatever names it.
 *
 * Nothing is withheld when no product was dropped, and no line is parsed then.
 */

import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { readStepSlots, replaceStepArgument, splitTopLevelListItems } from './step-argument-parser.js';
import { withoutComments } from './step-comment-skip.js';

const REFERENCE = /#(\d+)/g;
const HEAD = /^#(\d+)\s*=\s*([A-Za-z0-9_]+)/;
/** Merged ids are a source id plus a model offset, so the source-id limit does not apply to them. */
const MAX_MERGED_ID = Number.MAX_SAFE_INTEGER;

/** The line as the grammar reads it: comments, which the merge copies as written, are blank, and whitespace before the id is not part of the record. */
const bare = (line: string): string => line.includes('/*') ? withoutComments(line) : line.trimStart();

/** Records that name other records without owning them. */
const pointsInto = (type: string): boolean =>
  type === 'IFCSTYLEDITEM' || type === 'IFCPRESENTATIONLAYERASSIGNMENT' || type === 'IFCPRESENTATIONLAYERWITHSTYLE'
  || type === 'IFCSHAPEASPECT' || type.startsWith('IFCREL')
  // Colour and texture maps hang from the face set or face they are mapped to; they do not own it.
  || type === 'IFCINDEXEDCOLOURMAP' || type === 'IFCINDEXEDTEXTUREMAP' || type === 'IFCINDEXEDPOLYGONALTEXTUREMAP' || type === 'IFCINDEXEDTRIANGLETEXTUREMAP' || type === 'IFCTEXTUREMAP';

/** The ids a line names, string literals left out. */
export function referencesOf(line: string): number[] {
  const text = bare(line);
  const body = text.indexOf("'") === -1 ? text : stripLiterals(text);
  const out: number[] = [];
  REFERENCE.lastIndex = body.indexOf('=');
  for (let m = REFERENCE.exec(body); m !== null; m = REFERENCE.exec(body)) out.push(Number(m[1]));
  return out;
}

function stripLiterals(line: string): string {
  // The shared literal rule (`''`, `\S\'`) decides where a literal ends; the regex only finds where one may begin.
  let out = '';
  for (let i = 0; i < line.length;) {
    if (line[i] !== "'") { out += line[i++]; continue; }
    const end = stepStringLiteralEnd(line, i);
    i = end === -1 ? line.length : end;
    out += "''";
  }
  return out;
}

/** The line with every withheld target removed, or null when the record goes with them, or the line itself when it names none. */
function withoutTargets(line: string, gone: ReadonlySet<number>): string | null {
  if (!referencesOf(line).some(id => gone.has(id))) return line;
  const record = readStepSlots(line, MAX_MERGED_ID);
  if (record === null) return null; // unreadable and naming a withheld record: not written
  let out = line;
  for (let index = 0; index < record.slots.length; index++) {
    const slot = withoutComments(record.slots[index]); // an aggregate may sit between comments
    if (!referencesOf(`#0=X(${slot})`).some(id => gone.has(id))) continue;
    if (!slot.startsWith('(') || !slot.endsWith(')')) return null; // a single reference
    const items = splitTopLevelListItems(slot.slice(1, -1));
    const kept = items.filter(item => !referencesOf(`#0=X(${item})`).some(id => gone.has(id)));
    if (kept.length === 0) return null;
    const next = replaceStepArgument(out, index, `(${kept.join(',')})`, MAX_MERGED_ID);
    if (next === null) return null;
    out = next;
  }
  return out;
}

/**
 * Remove, in place, the records only the dropped products reached, and repair what pointed at them.
 * Returns how many records were withheld, those that pointed into them included.
 */
export function withholdOrphanedShapes(lines: string[], roots: ReadonlySet<number>): number {
  if (roots.size === 0) return 0;
  const ids: number[] = new Array(lines.length).fill(-1);
  const at = new Map<number, number>();
  const types: string[] = new Array(lines.length).fill('');
  for (let i = 0; i < lines.length; i++) {
    const text = bare(lines[i]);
    const head = text.charCodeAt(0) === 35 ? HEAD.exec(text) : null;
    if (head === null) continue;
    ids[i] = Number(head[1]); types[i] = head[2].toUpperCase();
    at.set(ids[i], i);
  }
  const closure = (from: Iterable<number>, within: ReadonlySet<number> | null): Set<number> => {
    const seen = new Set<number>(), stack: number[] = [];
    for (const id of from) if (at.has(id) && !seen.has(id)) { seen.add(id); stack.push(id); }
    while (stack.length > 0) {
      for (const next of referencesOf(lines[at.get(stack.pop()!)!])) {
        if (seen.has(next) || !at.has(next) || (within !== null && !within.has(next))) continue;
        seen.add(next); stack.push(next);
      }
    }
    return seen;
  };

  const candidates = closure(roots, null);
  if (candidates.size === 0) return 0;
  // Who outside the closure names a candidate: owners keep it, pointers only need repair.
  const named = new Set<number>(), pointers: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (ids[i] < 0 || candidates.has(ids[i])) continue;
    const hits = referencesOf(lines[i]).filter(id => candidates.has(id));
    if (hits.length === 0) continue;
    if (pointsInto(types[i])) pointers.push(i); else for (const id of hits) named.add(id);
  }
  const kept = closure(named, candidates);
  const gone = new Set<number>();
  for (const id of candidates) if (!kept.has(id)) gone.add(id);
  if (gone.size === 0) return 0;

  const removed = new Set<number>(gone);
  const dropped = (i: number) => { removed.add(ids[i]); lines[i] = ''; };
  // Records that pointed into the withheld ones, then whatever names a record that went that way.
  let pending = pointers;
  for (;;) {
    const lost: number[] = [];
    for (const i of pending) {
      if (lines[i] === '') continue;
      const next = withoutTargets(lines[i], removed);
      if (next === null) { dropped(i); lost.push(i); } else lines[i] = next;
    }
    if (lost.length === 0) break;
    pending = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i] !== '' && ids[i] >= 0 && !removed.has(ids[i]) && referencesOf(lines[i]).some(id => removed.has(id) && !gone.has(id))) pending.push(i);
    }
  }
  for (const id of gone) lines[at.get(id)!] = '';
  let write = 0;
  for (let i = 0; i < lines.length; i++) if (lines[i] !== '') lines[write++] = lines[i];
  const count = lines.length - write;
  lines.length = write;
  return count;
}
