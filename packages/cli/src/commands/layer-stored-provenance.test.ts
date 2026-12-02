/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `layer log` and `layer rebase` on layers whose stored provenance manifest
 * another tool or older history wrote: no author, a principal that is not a
 * string, an author with no kind, no created/intent, or `null`.
 */

import { initDiff } from '@ifc-lite/diff';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { PROVENANCE_KEY, computeLayerId, computeStackHash, getProvenance } from '@ifc-lite/ifcx';
import { getRef, loadLayer, setRef, storeLayer, type LayerStore } from './layer-store.js';
import { layerLogCommand, logRef, rebaseLayerOnto } from './layer-history.js';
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

describe('log of layers with a foreign manifest (#12390)', () => {
  it('lists every layer, naming an absent or unreadable author unknown', async () => {
    const store = tmpStore();
    setupMain(store);
    const manifests: unknown[] = [
      { v: 1, intent: 'No author', created, base: null },
      { v: 1, intent: 'Blank principal', created, base: null, author: { kind: 'human', principal: '  ' } },
      { v: 1, intent: 'Numeric principal', created, base: null, author: { kind: 'agent', principal: 42 } },
      { v: 1, base: null, author: { kind: 'human', principal: 'bob' } },
      null,
    ];
    const stored = manifests.map((manifest, i) => storeForeign(store, manifest, i));
    const main = getRef(store, 'main')!;
    setRef(store, 'main', { ...main, layers: [...main.layers, ...stored] });

    expect(logRef(store, 'main').slice(0, 5).reverse()).toMatchObject([
      { hasManifest: true, authorKind: undefined, principal: undefined, intent: 'No author' },
      { hasManifest: true, authorKind: 'human', principal: undefined },
      { hasManifest: true, authorKind: 'agent', principal: undefined },
      { hasManifest: true, principal: 'bob', intent: undefined, created: undefined },
      { hasManifest: false },
    ]);
    const out: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out.push(String(chunk)); return true; });
    try {
      await layerLogCommand(['main', '--store', store.dir]);
    } finally {
      spy.mockRestore();
    }
    expect(out.slice(0, 5).reverse().map((line) => line.slice(line.indexOf('  ') + 2))).toEqual([
      `unknown  ${created}  No author\n`,
      `human:unknown  ${created}  Blank principal\n`,
      `agent:unknown  ${created}  Numeric principal\n`,
      'human:bob  -  -\n',
      '(no manifest)\n',
    ]);
  });
});

describe('rebase of layers with a foreign manifest (#12390)', () => {
  /** A base matching main, so the rebase replays cleanly. */
  const onMain = (store: LayerStore) => ({ kind: 'stack', id: computeStackHash([setupMain(store)]) });

  it('never relaxes the approval gate: an unreadable kind becomes agent, a nameless principal the rebaser', () => {
    const store = tmpStore();
    const base = onMain(store);
    const cases: Array<[unknown, { kind: string; principal: string }]> = [
      [{ kind: 'agent', principal: 42 }, { kind: 'agent', principal: 'carol' }],
      [{ kind: 'human', principal: '  ' }, { kind: 'human', principal: 'carol' }],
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

  it('keeps a readable stored author and drops its unreadable fields', () => {
    const store = tmpStore();
    const id = storeForeign(store, { v: 1, base: onMain(store), author: { kind: 'agent', principal: 'bot', model: 7 } }, 0);
    const outcome = rebaseLayerOnto(store, id, 'main', { principal: 'carol', created });
    if (outcome.status !== 'rebased') throw new Error(`expected rebased, got ${outcome.status}`);
    expect(getProvenance(loadLayer(store, outcome.layerId))?.author).toEqual({ kind: 'agent', principal: 'bot' });
  });
});
