/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An element that now carries two property sets of one name, and an
 * occurrence a later model's re-stamped type no longer types (#12648).
 *
 * A property set kept apart by content is written beside the earlier set it
 * repeats, and the later model's relation attaches it to the element both
 * models share. Both sets are kept, as neither is the one to drop; this
 * reports each such element with the models the sets came from. Read from the
 * written records, and only when a copy was re-stamped. The Rust twin is
 * `merged/duplicate_sets.rs`.
 *
 * An occurrence typed in two models keeps the first model's type, as
 * IsTypedBy is SET [0:1] (#5471). When the later type was re-stamped as an
 * edited copy, that occurrence is not typed by it, and
 * {@link keptApartWarnings} says so.
 */

import { decodeStepStringLiteral, splitStepTopLevel } from '@ifc-lite/encoding';
import { isPropertySetDefinition } from './merged-content-key.js';
import { withoutComments } from './step-comment-skip.js';
import { stepRecordFrame, frameArgs } from './step-record-frame.js';
import { refsOutsideStrings } from './step-subset-relations.js';

/** How many elements or GlobalIds each warning names. */
const NAMED_ELEMENTS = 3;

const refOf = (item: string | undefined): number | undefined => {
  const clean = withoutComments(item ?? '');
  return /^#\d+$/.test(clean) ? Number(clean.slice(1)) : undefined;
};

/** The label of the model whose id range holds a final id: the last one starting below it, or '?'. */
function modelLabel(modelOffsets: ReadonlyMap<string, number>): (finalId: number) => string {
  const models = [...modelOffsets].sort((a, b) => a[1] - b[1]);
  return finalId => models.reduce((found, [label, offset]) => (offset < finalId ? label : found), '?');
}

/** One warning: `count`, `head` and the first entries in sort order, or none without entries. */
function summary(count: number, head: string, entries: ReadonlySet<string>): string[] {
  if (entries.size === 0) return [];
  return [`${count} ${head} (#12648): ${[...entries].sort().slice(0, NAMED_ELEMENTS).join('; ')}`];
}

/**
 * The warnings over the written `lines` when a copy was re-stamped (`keptApart`,
 * by final id): every element carrying property sets of one name from different
 * models where one is such a copy, and every occurrence that keeps the first
 * model's type while a later model's typing relation to such a copy was dropped
 * by the one-parent claim. `untyped` holds each occurrence a typing relation
 * lost with that relation's type and the relation, by final id; the model is
 * the relation's, as a third model's relation can name the second's copy.
 * `modelOffsets` is each model's id offset by label; `guidOf` reads a written record's GlobalId.
 */
export function keptApartWarnings(
  lines: readonly string[],
  keptApartById: ReadonlyMap<number, string>,
  untyped: readonly (readonly [number, number, number])[],
  modelOffsets: ReadonlyMap<string, number>,
  guidOf: (line: string) => string | null,
): string[] {
  if (keptApartById.size === 0) return [];
  const names = new Map<number, string>(), setsOf = new Map<number, number[]>(), lineOf = new Map<number, string>();
  for (const line of lines) {
    const frame = stepRecordFrame(line);
    if (frame === null) continue;
    const idHead = withoutComments(line.slice(0, frame.head.eq));
    const id = Number(idHead.slice(1));
    const type = line.slice(frame.head.typeStart, frame.head.typeEnd).toUpperCase();
    lineOf.set(id, line);
    if (isPropertySetDefinition(type)) {
      const name = withoutComments(splitStepTopLevel(frameArgs(line, frame))[2] ?? '');
      if (name.length >= 2 && name.startsWith("'") && name.endsWith("'")) names.set(id, decodeStepStringLiteral(name.slice(1, -1)));
    } else if (type === 'IFCRELDEFINESBYPROPERTIES') {
      const [rawObjects = '', definition = ''] = splitStepTopLevel(frameArgs(line, frame)).slice(4);
      const objects = withoutComments(rawObjects);
      // `#30`, or an IFC4 `IFCPROPERTYSETDEFINITIONSET((#30,#32))`: every set it assigns.
      const setIds = refsOutsideStrings(definition);
      if (setIds.length === 0 || !objects.startsWith('(') || !objects.endsWith(')')) continue;
      for (const object of splitStepTopLevel(objects.slice(1, -1)).map(refOf)) {
        if (object === undefined) continue;
        const sets = setsOf.get(object);
        if (sets === undefined) setsOf.set(object, [...setIds]);
        else sets.push(...setIds);
      }
    }
  }
  const keptApart = new Set<number>(), keptGuids = new Set<string>();
  for (const [id, origGuid] of keptApartById) {
    if (!lineOf.has(id)) continue;
    keptApart.add(id);
    keptGuids.add(origGuid);
  }
  if (keptApart.size === 0) return [];
  const namedGuids = [...keptGuids].sort().slice(0, NAMED_ELEMENTS).join(', ');
  const headline = `${keptApart.size} record(s) repeat an earlier model's GlobalId with different content and were written with new GlobalIds instead of being merged (#12648): ${namedGuids}`;
  const label = modelLabel(modelOffsets);
  const guid = (id: number) => guidOf(lineOf.get(id) ?? '') ?? `#${id}`;
  const entries = new Set<string>(), elements = new Set<number>();
  for (const [object, sets] of setsOf) {
    for (const copy of sets.filter(set => keptApart.has(set) && names.has(set))) {
      const name = names.get(copy)!;
      const same = [...new Set(sets.filter(set => names.get(set) === name))].sort((a, b) => a - b);
      // Ids rise with merge order, so the labels come out in it.
      const from = [...new Set(same.map(label))].map(m => `model ${m}`);
      if (from.length < 2) continue;
      const listed = `${from.slice(0, -1).join(', ')} and ${from.at(-1)}`;
      elements.add(object);
      entries.add(`${guid(object)} now carries ${same.length === 2 ? 'two' : same.length} ${name}: from ${listed}`);
    }
  }
  const occurrences = new Set<number>(), typeEntries = new Set<string>();
  for (const [occurrence, type, rel] of untyped) {
    if (!keptApart.has(type) || !lineOf.has(occurrence)) continue;
    const line = lineOf.get(occurrence) ?? '';
    const frame = stepRecordFrame(line);
    const keyword = frame === null ? 'occurrence' : line.slice(frame.head.typeStart, frame.head.typeEnd).toLowerCase();
    occurrences.add(occurrence);
    const kind = keyword.replace(/^ifc/, '');
    typeEntries.add(`${kind} ${guid(occurrence)} not typed by ${guid(type)} from model ${label(rel)}`);
  }
  const sameName = 'element(s) now carry property sets of the same name from different models, all kept';
  const keptType = "occurrence(s) keep the first model's type over a later model's edited type";
  return [headline, ...summary(elements.size, sameName, entries), ...summary(occurrences.size, keptType, typeEntries)];
}
