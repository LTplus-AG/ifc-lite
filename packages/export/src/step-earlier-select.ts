/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcAttributeValue } from '@ifc-lite/parser';
import { serializeAuthoredSelectSlot, serializeNamedSelectSlot } from './select-qualification.js';
import { serializeSlotValue, type SlotForm } from './step-serialization.js';

export interface SelectSource { view: MutablePropertyView | null; id: number }

function isPlainRecord(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// The overlay and journal snapshot nested markers independently. Track pairs
// so a shared child still gets checked against each distinct counterpart.
function sameInput(a: IfcAttributeValue | undefined, b: IfcAttributeValue): boolean {
  if (Object.is(a, b)) return true;
  const pending: [unknown, unknown][] = [[a, b]];
  const seen = new WeakMap<object, WeakSet<object>>();
  while (pending.length) {
    const [left, right] = pending.pop()!;
    if (Object.is(left, right)) continue;
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
    if (Array.isArray(left)) {
      if (!Array.isArray(right) || left.length !== right.length) return false;
    } else if (Array.isArray(right) || !isPlainRecord(left) || !isPlainRecord(right)) {
      // Non-plain children retain identity in snapshots and may hide state.
      return false;
    }
    const matches = seen.get(left) ?? new WeakSet<object>();
    if (matches.has(right)) continue;
    matches.add(right);
    seen.set(left, matches);
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) return false;
    for (const key of keys) {
      if (!Object.hasOwn(right, key)) return false;
      pending.push([Reflect.get(left, key), Reflect.get(right, key)]);
    }
  }
  return true;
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
