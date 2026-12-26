// SPDX-License-Identifier: MPL-2.0
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcAttributeValue } from '@ifc-lite/parser';
import { getAggregateSlots } from './attribute-slot-types.js';
import { getRealTypedSlots } from './attribute-real-slots.js';
import { serializeNamedAttribute } from './step-attribute-serializers.js';
import type { IfcSchemaVersion } from './schema-converter.js';

/** On refusal only, find the last list this schema could write. Reuse the
 * named serializer for eligibility, then feed the value to the positional
 * pass. The refusal of the visible edit is still reported exactly once. */
export function earlierList(
  view: MutablePropertyView | null | undefined, id: number, type: string, schema: IfcSchemaVersion,
  name: string, index: number,
): IfcAttributeValue | undefined {
  if (!view || !getAggregateSlots(type, schema).has(index)) return;
  const row = view.getAttributeMutationsForEntity?.(id, true).find(edit => edit.name === name);
  for (const edit of row?.earlierLists ?? []) {
    if (typeof edit !== 'string') return edit;
    const token = serializeNamedAttribute(type, index, edit, '$', getRealTypedSlots(type, schema), schema);
    if (token === null) continue;
    if (token === '$') return null;
    if (token === '*') return '*';
    return token === '()' ? [] : token.slice(1, -1).split(',');
  }
}
