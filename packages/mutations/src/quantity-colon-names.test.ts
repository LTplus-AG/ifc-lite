/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, expect, it, vi } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { cooperativeOverlay } from './cooperative-overlay-access.js';
import * as journal from './indexed-mutation-history.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { elementAnswers } from './overlay-change-tracker.js';
import { editsHaveColon } from './quantity-colon-names.js';
import type { SetOverlaySnapshot } from './types.js';

vi.mock('./indexed-mutation-history.js', async original => {
  const actual = await original<typeof journal>();
  return { ...actual, historyForEntity: vi.fn(actual.historyForEntity) };
});
const reads = vi.mocked(journal.historyForEntity);
beforeEach(() => { reads.mockClear(); });

function open() {
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(() => [{ name: 'Q', quantities: [{ name: 'Gross', type: QuantityType.Area, value: 9 }] }]);
  return view;
}

/** Work, not time: reading the journal of an element visits all its edits. */
it.each([100, 200])('%s writes into a deleted set, and their deletions, read the journal once', count => {
  const view = open();
  view.deleteQuantitySet(1, 'Q');
  for (let i = 0; i < count; i++) view.setQuantity(1, 'Q', `N${i}`, i);
  expect(reads.mock.calls.length).toBeLessThanOrEqual(1);
  expect(view.getQuantitiesForEntity(1)[0].quantities).toHaveLength(count);
  view.deleteQuantitySet(2, 'R');
  for (let i = 0; i < count; i++) view.setQuantity(2, 'Q', `N${i}`, i);
  reads.mockClear();
  for (let i = 0; i < count; i++) expect(view.deleteQuantity(2, 'Q', `N${i}`)).not.toBeNull();
  expect(reads.mock.calls.length).toBeLessThanOrEqual(1);
});

it('what is remembered is what the edits say, after any order of edits and undos', () => {
  let seed = 7;
  const pick = <T>(...from: T[]): T => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return from[Math.floor(seed / 2 ** 31 * from.length)]; };
  const compared = { yes: 0, no: 0 };
  for (let session = 0; session < 120; session++) {
    const view = open(), snapshots: SetOverlaySnapshot[] = [];
    const edit = (on: MutablePropertyView) => {
      const id = pick(1, 2), set = pick('Q', 'Q', 'Q', 'Q', 'R', 'R', 'R', 'Q:Part'), name = pick('Own', 'Own', 'Own', 'Gross', 'Gross', 'Net', 'Net', 'Part:Net');
      return pick(
        () => on.setQuantity(id, set, name, 1),
        () => on.setQuantity(id, set, name, 2),
        () => on.setQuantity(id, set, name, 3, QuantityType.Count, undefined, true),
        () => on.deleteQuantity(id, set, name),
        () => on.deleteQuantitySet(id, set),
        () => on.createQuantitySet(id, set, [{ name, value: 4, quantityType: QuantityType.Count }]),
        () => on.setProperty(id, 'Pset', 'P', 1),
      )();
    };
    for (let step = 0; step < 60; step++) {
      pick(
        () => { const made = edit(view); if (made?.setOverlay) snapshots.push(made.setOverlay.before, made.setOverlay.after); },
        () => { const made = edit(view); if (made?.setOverlay) snapshots.push(made.setOverlay.before); },
        () => { if (snapshots.length) view.restoreSetOverlay(pick(...snapshots)); },
        () => view.removeQuantityMutation(pick(1, 2), pick('Q', 'R', 'Q:Part'), pick('Own', 'Part:Net', undefined)),
        () => view.runAtomic(draft => { edit(draft); edit(draft); }),
        () => expect(() => view.runAtomic(draft => { edit(draft); throw new Error('refused'); })).toThrow('refused'),
        () => { const other = open(); edit(other); edit(other); view.applyMutations(other.getMutations()); },
        () => { if (step % 7 === 0) view.clear(); },
      )();
      const state = cooperativeOverlay(view).capture();
      for (const [id, answer] of elementAnswers(view)) {
        expect(answer, `session ${session}, step ${step}, element ${id}`).toBe(editsHaveColon(state, id));
        compared[answer ? 'yes' : 'no']++;
      }
    }
  }
  expect(compared.yes).toBeGreaterThan(50);
  expect(compared.no).toBeGreaterThan(50);
});
