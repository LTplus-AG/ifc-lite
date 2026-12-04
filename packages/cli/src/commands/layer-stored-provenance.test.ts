/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `layer rebase` on layers whose stored provenance manifest another tool or
 * older history wrote: no author, a principal that is not a string, or an
 * author with no kind. `layer log` on such layers is tested in
 * layer-history.test.ts (#12203).
 */

import { initDiff } from '@ifc-lite/diff';
import { beforeAll, describe, expect, it } from 'vitest';
import { PROVENANCE_KEY, computeLayerId, computeStackHash, getProvenance } from '@ifc-lite/ifcx';
import { getRef, loadLayer, setRef, storeLayer, type LayerStore } from './layer-store.js';
import { rebaseLayerOnto } from './layer-history.js';
import { mergeIntoRef } from './layer-merge.js';
import { FIRE, makeDelta, setupMain, tmpStore } from './layer-test-helpers.js';

beforeAll(async () => { await initDiff(); });

const created = '2026-01-01T00:00:00.000Z';

/** Store a layer whose header carries `manifest` as written, unvalidated. */
function storeForeign(store: LayerStore, manifest: unknown, version: number): string {
  const bare = makeDelta([{ path: 'wall-1', attributes: { [FIRE]: 'REI90' } }]);
  const file = { ...bare, header: { ...bare.header, dataVersion: `1.0.${version}`, [PROVENANCE_KEY]: manifest } };
  return storeLayer(store, { ...file, header: { ...file.header, id: computeLayerId(file) } });
}

describe('rebase of layers with a foreign manifest (#12390)', () => {
  /** A base matching main, so the rebase replays cleanly. */
  const onMain = (store: LayerStore) => ({ kind: 'stack', id: computeStackHash([setupMain(store)]) });

  it('never relaxes the approval gate: an unreadable kind becomes agent, a nameless principal the rebaser', () => {
    const store = tmpStore();
    const base = onMain(store);
    const cases: Array<[unknown, { kind: string; principal: string }]> = [
      [{ kind: 'agent', principal: 42 }, { kind: 'agent', principal: 'carol' }],
      [{ kind: 'human', principal: '  ', session: 'old-session' }, { kind: 'human', principal: 'carol' }],
      [{ principal: 'bob' }, { kind: 'agent', principal: 'bob' }], // no kind: the stored species is unknown
      ['bob', { kind: 'agent', principal: 'carol' }],
    ];
    const main = getRef(store, 'main')!;
    setRef(store, 'prod', { ...main, policy: { requireHumanApproval: true } });
    for (const [i, [author, expected]] of cases.entries()) {
      const id = storeForeign(store, { v: 1, base, author }, i);
      const outcome = rebaseLayerOnto(store, id, 'main', { principal: 'carol', created });
      if (outcome.status !== 'rebased') throw new Error(`expected rebased, got ${outcome.status}`);
      const manifest = getProvenance(loadLayer(store, outcome.layerId));
      expect(manifest?.author).toEqual(expected);
      expect(manifest?.intent).toBe(`Rebase ${id} (rebased)`);
      if (expected.kind === 'agent') {
        const merged = mergeIntoRef(store, { candidateId: outcome.layerId, into: 'prod', principal: 'carol', created });
        expect(merged.status).toBe('policy-failure');
      }
    }
  });

  it('copies a stored author with an unreadable optional field', () => {
    const store = tmpStore();
    const id = storeForeign(store, { v: 1, base: onMain(store), author: { kind: 'agent', principal: 'bot', model: 7 } }, 0);
    const outcome = rebaseLayerOnto(store, id, 'main', { principal: 'carol', created });
    if (outcome.status !== 'rebased') throw new Error(`expected rebased, got ${outcome.status}`);
    expect(getProvenance(loadLayer(store, outcome.layerId))?.author).toEqual({ kind: 'agent', principal: 'bot', model: 7 });
  });
});
