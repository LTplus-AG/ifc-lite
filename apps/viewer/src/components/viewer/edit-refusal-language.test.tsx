/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Why an edit was refused reads in the user's language (#14777). The reason is
 * resolved when it is shown, so a language switch rewrites it, and scripts keep
 * reading the same English in every language.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, it } from 'node:test';
import { act } from 'react';
import { registerLocale, resolve, setLocale } from '@/i18n/registry';
import { requiredModule } from '@/i18n/__tests__/required-module';
import { setRequestRemesh } from '@/lib/commands/modeling/transaction';
import { mutationDenialKey } from '@/store/mutation-permission';
import { useViewerStore } from '@/store';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { cleanup, render, settle } from '@/test/render.js';
import { Toaster } from '@/components/ui/toast';
import { renameElement } from './model-inspector/inspector-edits.js';
import { WallTopRow } from './model-inspector/WallTopRow.js';

const s = () => useViewerStore.getState();
const wall = (z: number): number => {
  const added = s().addWall(MODEL_ID, STOREY, { Start: [0, 0, z], End: [4, 0, z], Thickness: 0.2, Height: 3 });
  assert.ok('expressId' in added);
  return added.expressId;
};

before(async () => {
  for (const tag of ['de', 'fr', 'it', 'ru'] as const) registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default);
});

let restoreRemesh: () => void;
beforeEach(async () => {
  await seedModelingSession();
  restoreRemesh = setRequestRemesh(() => {});
});
afterEach(() => {
  cleanup();
  act(() => setLocale('en'));
  restoreRemesh();
});

it('#14777 a refusal on screen follows a language switch', async () => {
  // L1 is 3 m up, so a wall that starts at 2.95 m would be a 5 cm sliver.
  const id = wall(2.95);
  act(() => setLocale('de'));
  const root = render(<WallTopRow modelId={MODEL_ID} wallId={id} />);
  await settle();
  const attach = [...root.querySelectorAll('label')]
    .find(option => option.textContent === resolve('modelingCommand.wall.topStoreyAbove'))?.querySelector('input');
  assert.ok(attach);
  act(() => attach.click());
  const shown = () => root.querySelector('[role="alert"]')?.textContent ?? '';
  assert.match(shown(), new RegExp(`^Wand #${id} wäre bis zum Geschoss darüber weniger als 0\\.1 m hoch`));
  act(() => setLocale('fr'));
  assert.match(shown(), new RegExp(`^Le mur #${id} aurait moins de 0\\.1 m de haut`));
  act(() => setLocale('en'));
  assert.equal(shown(), `Wall #${id} would reach the storey above at under 0.1 m: it stays fixed-height`);
});

it('#14777 a refused inspector edit says why in every language', async () => {
  const id = wall(0);
  const root = render(<Toaster />);
  await settle();
  s().setEditEnabled(false);
  for (const tag of ['de', 'fr', 'it', 'ru'] as const) {
    act(() => setLocale(tag));
    act(() => { assert.equal(renameElement(MODEL_ID, id, 'Renamed', ''), false); });
    const reason = resolve(mutationDenialKey('edit-mode'));
    assert.ok((root.ownerDocument.body.textContent ?? '').includes(reason), `${tag}: ${reason}`);
  }
});

it('#14777 scripts read the same English reason in every language', () => {
  const id = wall(0);
  const plate = s().addPlate(MODEL_ID, STOREY, { Position: [0, 0, 0], Width: 1, Depth: 1, Thickness: 0.1 });
  assert.ok('expressId' in plate);
  const reasons = () => {
    const outcomes = [s().splitWallAtDistance(MODEL_ID, plate.expressId, 0.5), s().splitSlabByLine(MODEL_ID, id, [0, 0], [1, 1])];
    return outcomes.map(outcome => (outcome.ok ? 'applied' : outcome.reason));
  };
  const english = reasons();
  assert.ok(english.every(reason => /split/i.test(reason)), english.join(' | '));
  setLocale('de');
  assert.deepEqual(reasons(), english);
});

it('#14777 a sentence that quotes a refusal is one language throughout', async () => {
  const { quotedRefusalError, refusalFrom, shownRefusal } = await requiredModule(() => import('@/lib/refusal'), 'refusals are carried as data');
  s().setEditEnabled(false);
  const refused = s().rotateEntity(MODEL_ID, wallId(), 1);
  assert.ok(!refused.ok);
  const quoted = refusalFrom(quotedRefusalError('splitTool.failed', refused));
  assert.equal(quoted.reason, `Couldn't split: ${refused.reason}`);
  setLocale('de');
  assert.equal(shownRefusal(quoted), resolve('splitTool.failed', { reason: resolve(mutationDenialKey('edit-mode')) }));
  assert.equal(shownRefusal({ reason: 'A package said no' }), 'A package said no');
});

function wallId(): number {
  s().setEditEnabled(true);
  const id = wall(0);
  s().setEditEnabled(false);
  return id;
}
