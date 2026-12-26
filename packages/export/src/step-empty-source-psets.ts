/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation } from '@ifc-lite/mutations';
import { decodeIfcString } from '@ifc-lite/encoding';
import { setNameOfLine } from './step-native-set-record.js';
import { entityLineText, type PropertySetContext } from './step-property-set-readers.js';

function nameValue({ newValue: value, type }: Mutation): string {
  if (value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string') return value.literal;
  if (typeof value !== 'string' || value === '$') return '';
  if (type === 'UPDATE_ATTRIBUTE') return value;
  if (!value.startsWith("'") || !value.endsWith("'")) return value;
  return decodeIfcString(value.slice(1, -1).replaceAll("''", "'"));
}

/** The active deletes and native Name edits that establish an empty set's identity at the time of deletion. */
export function emptyPropertySetDeleted(ctx: PropertySetContext, mutations: readonly Mutation[]) {
  const deletions = new Map<number, Array<{ order: number; name: string }>>();
  const renames = new Map<number, Array<{ order: number; name: string }>>();
  for (const [order, row] of mutations.entries()) {
    if (row.undone) continue;
    const target = row.type === 'DELETE_PROPERTY_SET' && row.psetName && row.setGlobalId === undefined
      ? { index: deletions, name: row.psetName }
      : (row.type === 'UPDATE_ATTRIBUTE' && row.attributeName === 'Name')
        || (row.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && row.attributeName === '@2')
      ? { index: renames, name: nameValue(row) } : undefined;
    if (!target) continue;
    const events = target.index.get(row.entityId) ?? [];
    events.push({ order, name: target.name });
    target.index.set(row.entityId, events);
  }
  return (owner: number, psetId: number): boolean => {
    const events = deletions.get(owner);
    if (!events) return false;
    const edits = renames.get(psetId) ?? [];
    let name = setNameOfLine(entityLineText(ctx, psetId), 'IFCPROPERTYSET');
    let edit = 0;
    for (const deletion of events) {
      while (edit < edits.length && edits[edit].order < deletion.order) name = edits[edit++].name;
      if (name === deletion.name) return true;
    }
    return false;
  };
}
