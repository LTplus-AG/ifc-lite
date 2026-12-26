// SPDX-License-Identifier: MPL-2.0
import { expect, it } from 'vitest';
import { indexedHistory } from './indexed-mutation-history.js';
import { restoredPropertySets } from './restored-property-sets.js';
import { quantityRecordDeletion } from './quantity-ownership.js';
import type { Mutation } from './types.js';

// Count actual row inspections, not time. Stop a regressed scan early (#15365).
it.each(['property', 'quantity'])('reading 10,000 walls after bulk %s deletion takes linear work', kind => {
  const count = 10_000;
  let visits = 0;
  const history = indexedHistory(Array.from({ length: count }, (_, i): Mutation => ({
    id: String(i), timestamp: i, modelId: 'm', psetName: 'P',
    type: kind === 'property' ? 'DELETE_PROPERTY_SET' : 'DELETE_QUANTITY_SET',
    get entityId() {
      if (++visits > count * 20) throw new Error('Repeated full journal scan');
      return i + 1;
    },
  })));
  visits = 0;
  for (let id = 1; id <= count; id++) {
    if (kind === 'quantity') {
      if (!quantityRecordDeletion(history, id, count + id, 'P')) throw new Error('Missing deletion');
    } else {
      const sets = restoredPropertySets(id, [], () => [], history, undefined, () => null);
      if (sets) throw new Error('Unexpected restoration');
    }
  }
  expect(visits).toBeLessThanOrEqual(count * 20);
});
