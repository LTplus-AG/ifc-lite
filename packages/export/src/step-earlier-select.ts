/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcAttributeValue } from '@ifc-lite/parser';
import { serializeAuthoredSelectSlot, serializeNamedSelectSlot } from './select-qualification.js';
import { serializeSlotValue, type SlotForm } from './step-serialization.js';

export interface SelectSource { view: MutablePropertyView | null; id: number }

// Marker objects and arrays are copied independently for the journal and
// the overlay. Compare the scalar forms without stringifying recursive lists.
function sameInput(a: IfcAttributeValue | undefined, b: IfcAttributeValue): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => Object.is(item, b[i]));
  }
  if ('real' in a && 'real' in b) return Object.is(a.real, b.real);
  if ('literal' in a && 'literal' in b) return a.literal === b.literal;
  if (!('typed' in a && 'typed' in b) || a.typed.type !== b.typed.type) return false;
  const left = a.typed.value, right = b.typed.value;
  return Object.is(left, right) || (Array.isArray(left) && Array.isArray(right)
    && left.length === right.length && left.every((item, i) => Object.is(item, right[i])));
}

/** A positional overlay stores only the last write. On refusal, follow its
 * live undo chain back to the nearest writable member. Do not cross a removed
 * override, a retype, or a gap in the journal. An explicit clear is a value. */
export function earlierSelect(
  source: SelectSource | undefined, type: string, index: number, rejected: IfcAttributeValue, form: SlotForm,
): string | null {
  if (!source?.view) return null;
  const history = source.view.getMutationsForEntity?.(source.id);
  if (!history) return null;
  let expected = rejected;
  for (let i = history.length - 1; i >= 0; i--) {
    const row = history[i];
    if (row.undone) continue;
    if (row.type === 'UPDATE_ENTITY_TYPE' || row.type === 'CREATE_ENTITY') break;
    if (row.type !== 'UPDATE_POSITIONAL_ATTRIBUTE' || row.attributeName !== `@${index}`) continue;
    if (!sameInput(row.newValue, expected)) break;
    if (row.displacedAttribute && 'name' in row.displacedAttribute) {
      const named = serializeNamedSelectSlot(type, index, row.displacedAttribute.value, form);
      return named.kind === 'written' ? named.token : null;
    }
    if (row.oldValue === undefined || (row.oldValue === null && !row.oldValueCleared)) break;
    expected = row.oldValue;
    const previous = serializeAuthoredSelectSlot(type, index, expected, form);
    if (previous.kind === 'written') return previous.token;
    if (previous.kind === 'not-numeric-select') return serializeSlotValue(expected, form);
  }
  return null;
}
