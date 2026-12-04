/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An element that now carries two property sets of one name (#12648).
 *
 * A property set kept apart by content is written beside the earlier set it
 * repeats, and the later model's relation attaches it to the element both
 * models share. Both sets are kept, as neither is the one to drop; this
 * reports each such element with the models the sets came from. Read from the
 * written records, and only when a copy was re-stamped. The Rust twin is
 * `merged/duplicate_sets.rs`.
 */

import { decodeStepStringLiteral, splitStepTopLevel } from '@ifc-lite/encoding';
import { isPropertySetDefinition } from './merged-content-key.js';
import { stepRecordFrame, frameArgs } from './step-record-frame.js';
import { refsOutsideStrings } from './step-subset-relations.js';

/** How many elements the warning names. */
const NAMED_ELEMENTS = 3;

const refOf = (item: string | undefined): number | undefined => /^#\d+$/.test(item ?? '') ? Number(item!.slice(1)) : undefined;

/**
 * The warning for every written element carrying property sets of one name
 * from different models, where one of them is a re-stamped copy (`keptApart`,
 * by final id). `modelOffsets` is each model's id offset by label, in merge
 * order; `guidOf` reads a written record's GlobalId.
 */
export function duplicateSetWarnings(lines: readonly string[], keptApart: ReadonlySet<number>, modelOffsets: ReadonlyMap<string, number>, guidOf: (line: string) => string | null): string[] {
  if (keptApart.size === 0) return [];
  const names = new Map<number, string>(), setsOf = new Map<number, number[]>(), lineOf = new Map<number, string>();
  for (const line of lines) {
    const frame = stepRecordFrame(line);
    if (frame === null) continue;
    const id = Number(line.slice(line.indexOf('#') + 1, frame.head.eq).trim());
    const type = line.slice(frame.head.typeStart, frame.head.typeEnd).toUpperCase();
    lineOf.set(id, line);
    if (isPropertySetDefinition(type)) {
      const name = splitStepTopLevel(frameArgs(line, frame))[2] ?? '';
      if (name.length >= 2 && name.startsWith("'") && name.endsWith("'")) names.set(id, decodeStepStringLiteral(name.slice(1, -1)));
    } else if (type === 'IFCRELDEFINESBYPROPERTIES') {
      const [objects = '', definition = ''] = splitStepTopLevel(frameArgs(line, frame)).slice(4);
      // `#30`, or an IFC4 `IFCPROPERTYSETDEFINITIONSET((#30,#32))`: every set it assigns.
      const setIds = refsOutsideStrings(definition);
      if (setIds.length === 0 || !objects.startsWith('(')) continue;
      for (const object of splitStepTopLevel(objects.slice(1, -1)).map(refOf)) {
        if (object !== undefined) setsOf.set(object, [...setsOf.get(object) ?? [], ...setIds]);
      }
    }
  }
  const models = [...modelOffsets].sort((a, b) => a[1] - b[1]);
  // The model whose id range holds `finalId`: the last one starting below it.
  const modelOf = (finalId: number) => models.reduce((found, [, offset], i) => (offset < finalId ? i : found), -1);
  const entries = new Set<string>(), elements = new Set<number>();
  for (const [object, sets] of setsOf) {
    for (const copy of sets.filter(set => keptApart.has(set) && names.has(set))) {
      const name = names.get(copy)!;
      const same = [...new Set(sets.filter(set => names.get(set) === name))];
      const from = [...new Set(same.map(modelOf))].sort((a, b) => a - b).map(m => `model ${models[m]?.[0] ?? '?'}`);
      if (from.length < 2) continue;
      const guid = guidOf(lineOf.get(object) ?? '') ?? `#${object}`;
      const listed = `${from.slice(0, -1).join(', ')} and ${from.at(-1)}`;
      elements.add(object);
      entries.add(`${guid} now carries ${same.length === 2 ? 'two' : same.length} ${name}: from ${listed}`);
    }
  }
  if (entries.size === 0) return [];
  const named = [...entries].sort().slice(0, NAMED_ELEMENTS).join('; ');
  return [`${elements.size} element(s) now carry property sets of the same name from different models, all kept (#12648): ${named}`];
}
