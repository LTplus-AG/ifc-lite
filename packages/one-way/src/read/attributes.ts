/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getAttributeNamesForSchema, getAttributeTypeForSchema } from '@ifc-lite/parser';
import type { State } from '../core/opened-file.js';
import type { Element, Value } from '../types/model.js';
import { unitsOf } from './units.js';
import { scaled } from './values.js';

/** Read the record once, even when several of its attributes were requested. */
export function attributesOf(state: State, key: number, row: Element, unread: Set<string>, asked?: ReadonlySet<string>): Record<string, Value> {
  const { store } = state;
  const names = getAttributeNamesForSchema(row.ifcClass, store.schemaVersion);
  const entity = store.getEntity(key);
  const values: [string, Value][] = [];
  for (const [index, name] of names.entries()) {
    if (asked && !asked.has(name)) continue;
    const raw = entity?.attributes[index];
    if (raw === undefined && store.sourceKind === 'tabular') {
      if (name === 'Name') values.push([name, row.name]);
      if (name === 'GlobalId') values.push([name, row.id]);
      continue;
    }
    const type = getAttributeTypeForSchema(row.ifcClass, name, store.schemaVersion);
    const convert = (value: unknown): Value => {
      if (value === null) return null;
      if (typeof value === 'string') return value.trim() ? value : null;
      if (typeof value === 'boolean') return value;
      if (typeof value === 'number') {
        const result = scaled(value, type, unitsOf(state, key));
        if (result !== null) return result;
      }
      unread.add(name);
      return null;
    };
    if (Array.isArray(raw)) {
      if (raw.length === 2 && typeof raw[0] === 'string' && /^IFC[A-Z]+$/.test(raw[0])) {
        values.push([name, convert(raw[1])]);
      } else {
        const items = raw.map(convert).filter((item): item is string | boolean | number => item !== null);
        values.push([name, unread.has(name) ? null : items]);
      }
    } else values.push([name, convert(raw)]);
  }
  return Object.fromEntries(values);
}
