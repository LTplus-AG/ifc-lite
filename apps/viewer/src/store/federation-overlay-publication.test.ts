/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FederationRegistry } from '../../../../packages/renderer/src/federation-registry.js';
import { preparePreparedOverlayPublication, previewPreparedOverlayGlobalId, publishPreparedOverlayRange, toPreparedOverlayGlobalId, toPublishedGlobalId } from './federation-overlay-publication.js';

describe('mutation overlay federation publication', () => {
  it('publishes contiguous authored records before resolving a new entity in a two-model session (#5050)', () => {
    const registry = new FederationRegistry();
    registry.registerModel('editable', 100);
    const otherOffset = registry.registerModel('other', 50);
    const models = new Map([
      ['editable', { maxExpressId: 100 }],
      ['other', { maxExpressId: 50 }],
    ]);
    const authored = new Set([101, 102, 103]);
    const views = new Map([
      ['editable', { getNewEntity: (id: number) => authored.has(id) ? { expressId: id } : null }],
    ]);

    assert.equal(toPublishedGlobalId(registry, models, views, 'editable', 103), 103);
    assert.deepEqual(registry.fromGlobalId(102), { modelId: 'editable', expressId: 102 });
    assert.deepEqual(registry.fromGlobalId(otherOffset + 1), { modelId: 'other', expressId: 1 });

    // Published ownership is permanent. Mutation-view liveness is resolved
    // separately so undo/history/remote references cannot be remapped.
    authored.delete(102);
    assert.equal(toPublishedGlobalId(registry, models, views, 'editable', 102), 102);
    assert.deepEqual(registry.fromGlobalId(102), { modelId: 'editable', expressId: 102 });
  });

  it('does not publish a reserved hole without an owned overlay record (#5050)', () => {
    const registry = new FederationRegistry();
    registry.registerModel('editable', 100);
    const models = new Map([['editable', { maxExpressId: 100 }]]);
    const views = new Map([
      ['editable', { getNewEntity: (id: number) => id === 102 ? { expressId: id } : null }],
    ]);

    assert.throws(
      () => toPublishedGlobalId(registry, models, views, 'editable', 102),
      /not published/,
    );
    assert.equal(registry.fromGlobalId(101), null);
  });

  it('counts a created-then-removed record as an owned id, not a hole (#6232)', () => {
    // A join rewrites a wall's profile: the profile the wall was built with is removed again
    // before anything published its id, and the wall placed after it still has to resolve.
    const registry = new FederationRegistry();
    registry.registerModel('editable', 100);
    const models = new Map([['editable', { maxExpressId: 100 }]]);
    const live = new Set([101, 103]);
    const forgotten = new Set([102]);
    const views = new Map([['editable', {
      getNewEntity: (id: number) => live.has(id) ? { expressId: id } : null,
      isDeleted: (id: number) => forgotten.has(id),
    }]]);

    assert.equal(toPublishedGlobalId(registry, models, views, 'editable', 103), 103);
    assert.equal(registry.toGlobalId('editable', 102), 102, 'the removed record kept its id');
  });

  it('resolves what a rebuilt shared model holds past the end it was joined with (#14874)', () => {
    const registry = new FederationRegistry();
    registry.registerModel('room', 5);
    const models = new Map([['room', { maxExpressId: 16 }]]);
    const views = new Map([['room', { getNewEntity: (id: number) => id === 6 || id === 17 ? { expressId: id } : null }]]);

    assert.equal(toPublishedGlobalId(registry, models, views, 'room', 6), 6, 'a record that an undo brought back');
    assert.equal(toPublishedGlobalId(registry, models, new Map(), 'room', 9), 9, 'an element of the rebuilt model');
    assert.equal(toPublishedGlobalId(registry, models, views, 'room', 17), 17, 'a record added since');
    assert.throws(() => toPublishedGlobalId(registry, models, views, 'room', 18), /not published/);
  });

  it('does not resolve the rest of a source that is still being published (#14874)', () => {
    const registry = new FederationRegistry();
    registry.reserveModel('loading', 100);
    registry.publishRange('loading', 0, 50);
    const models = new Map([['loading', { maxExpressId: 100 }]]);
    assert.throws(() => toPublishedGlobalId(registry, models, new Map(), 'loading', 60), /not published/);
    assert.equal(registry.getGlobalIdRange('loading')?.end, 50);
  });

  it('previews a detached contiguous creation batch without publishing it (#4308)', () => {
    const registry = new FederationRegistry();
    registry.registerModel('editable', 100);
    const otherOffset = registry.registerModel('other', 50);
    const models = new Map([
      ['editable', { maxExpressId: 100 }],
      ['other', { maxExpressId: 50 }],
    ]);
    const created = [{ expressId: 101 }, { expressId: 102 }, { expressId: 103 }];

    assert.equal(previewPreparedOverlayGlobalId(registry, models, 'editable', created, 103), 103);
    assert.equal(registry.fromGlobalId(103), null, 'previewed IDs remain unpickable before their transaction commits');
    assert.throws(() => registry.toGlobalId('editable', 103), /not published/);
    assert.deepEqual(registry.fromGlobalId(otherOffset + 1), { modelId: 'other', expressId: 1 });
    assert.throws(
      () => previewPreparedOverlayGlobalId(registry, models, 'editable', [{ expressId: 101 }, { expressId: 103 }], 103),
      /contiguous/,
    );
    const views = new Map([['editable', { getNewEntity: (id: number) => created.some(entity => entity.expressId === id) ? { expressId: id } : null }]]);
    publishPreparedOverlayRange(registry, models, views, 'editable', created);
    assert.equal(registry.toGlobalId('editable', 101), 101);
    assert.equal(registry.toGlobalId('editable', 103), 103);
  });

  it('maps only an exact detached plan range while keeping it unpickable (#5050)', () => {
    const registry = new FederationRegistry();
    registry.registerModel('prior', 10);
    const offset = registry.registerModel('editable', 100);
    const models = new Map([['editable', { maxExpressId: 100 }]]);
    const views = new Map([['editable', { getNewEntity: () => null }]]);
    const created = [{ expressId: 101 }, { expressId: 102 }];

    assert.equal(toPreparedOverlayGlobalId(registry, { models, mutationViews: views }, 'editable', created, 102), offset + 102);
    assert.equal(registry.fromGlobalId(offset + 102), null, 'a review preview cannot become selectable before commit');
    assert.throws(
      () => toPreparedOverlayGlobalId(registry, { models, mutationViews: views }, 'editable', created, 103),
      /not published/,
      'a reserved hole outside the reviewed plan remains unresolvable',
    );
  });

  it('publishes an owned prefix before previewing a later detached plan (#5050)', () => {
    const registry = new FederationRegistry();
    registry.registerModel('editable', 100);
    const models = new Map([['editable', { maxExpressId: 100 }]]);
    const owned = new Set([101, 102]);
    const views = new Map([['editable', { getNewEntity: (id: number) => owned.has(id) ? { expressId: id } : null }]]);
    const created = [{ expressId: 103 }, { expressId: 104 }];

    assert.equal(toPreparedOverlayGlobalId(registry, { models, mutationViews: views }, 'editable', created, 102), 102,
      'an already committed product resolves through the normal publication path');
    assert.equal(toPreparedOverlayGlobalId(registry, { models, mutationViews: views }, 'editable', created, 104), 104);
    assert.equal(registry.toGlobalId('editable', 102), 102, 'the committed prefix is now published');
    assert.equal(registry.fromGlobalId(104), null, 'the detached tail is still not owned');
  });

  it('preflights a live detached range before GPU publication without granting ownership (#5050)', () => {
    const registry = new FederationRegistry();
    registry.registerModel('editable', 100);
    const models = new Map([['editable', { maxExpressId: 100 }]]);
    const created = [{ expressId: 101 }, { expressId: 102 }];
    const views = new Map([['editable', {
      getNewEntity: (id: number) => created.some(entity => entity.expressId === id) ? { expressId: id } : null,
    }]]);

    const publish = preparePreparedOverlayPublication(registry, { models, mutationViews: views }, 'editable', created);
    assert.notEqual(publish, null);
    assert.throws(() => registry.toGlobalId('editable', 101), /not published/);
    publish?.();
    assert.equal(registry.toGlobalId('editable', 102), 102);
  });

  it('leaves an unregistered single model on the canonical local-ID fallback (#5050)', () => {
    const registry = new FederationRegistry();
    const models = new Map([['primary', { maxExpressId: 100 }]]);
    const created = [{ expressId: 101 }];
    const views = new Map([['primary', { getNewEntity: () => ({ expressId: 101 }) }]]);

    assert.equal(preparePreparedOverlayPublication(registry, { models, mutationViews: views }, 'primary', created), null);
  });

  it('rejects an overlay beyond reserved federation headroom before GPU commit (#5050)', () => {
    const registry = new FederationRegistry();
    registry.registerModel('editable', 100);
    registry.registerModel('later', 10);
    registry.publishOverlayRange('editable', 101, 1_000_100);
    const models = new Map([['editable', { maxExpressId: 100 }]]);
    const created = [{ expressId: 1_000_101 }];
    const views = new Map([['editable', { getNewEntity: () => ({ expressId: 1_000_101 }) }]]);

    assert.throws(
      () => preparePreparedOverlayPublication(registry, { models, mutationViews: views }, 'editable', created),
      /not have enough safe entity IDs/i,
    );
    assert.throws(() => registry.toGlobalId('editable', 1_000_101), /not published/);
  });

  it('rejects a registered model whose base range has not been published (#5050)', () => {
    const registry = new FederationRegistry();
    registry.reserveModel('editable', 100);
    const models = new Map([['editable', { maxExpressId: 100 }]]);
    const created = [{ expressId: 101 }];
    const views = new Map([['editable', { getNewEntity: () => ({ expressId: 101 }) }]]);

    assert.throws(
      () => preparePreparedOverlayPublication(registry, { models, mutationViews: views }, 'editable', created),
      /published federation base range/,
    );
  });
});

it('a two-id action with one id left reports id-space-exhausted on every authoring publication path', () => {
  const registry = new FederationRegistry();
  registry.registerModel('editable', 100);
  registry.registerModel('later', 10);
  registry.publishOverlayRange('editable', 101, 1_000_099);
  const models = new Map([['editable', { maxExpressId: 100 }]]);
  const created = [{ expressId: 1_000_100 }, { expressId: 1_000_101 }];
  const views = new Map([['editable', { getNewEntity: () => ({}) }]]);
  const state = { models, mutationViews: views };
  for (const action of [
    () => preparePreparedOverlayPublication(registry, state, 'editable', created),
    () => previewPreparedOverlayGlobalId(registry, models, 'editable', created, 1_000_100),
    () => toPreparedOverlayGlobalId(registry, { models, mutationViews: new Map([['editable', { getNewEntity: () => null }]]) }, 'editable', created, 1_000_100),
    () => publishPreparedOverlayRange(registry, models, views, 'editable', created),
    () => toPublishedGlobalId(registry, models, views, 'editable', 1_000_101),
  ]) {
    assert.throws(action, (error: unknown) => error instanceof Error
      && 'reason' in error && error.reason === 'id-space-exhausted'
      && /not have enough safe entity IDs/i.test(error.message));
    assert.equal(registry.getGlobalIdRange('editable')?.end, 1_000_099, 'failed batches publish no prefix');
  }
});

it('rejects a detached batch separated from published ownership as non-contiguous', () => {
  const registry = new FederationRegistry();
  registry.registerModel('editable', 100);
  const models = new Map([['editable', { maxExpressId: 100 }]]);
  const created = [{ expressId: 102 }];
  const views = new Map([['editable', { getNewEntity: () => created[0] }]]);
  assert.throws(() => previewPreparedOverlayGlobalId(registry, models, 'editable', created, 102), /contigu/);
  assert.throws(() => publishPreparedOverlayRange(registry, models, views, 'editable', created), /contigu/);
});

it('prepared publication uses registry contiguity validation (#10139)', () => {
  const registry = new FederationRegistry();
  registry.registerModel('editable', 100);
  const created = [{ expressId: 102 }];
  const state = { models: new Map([['editable', { maxExpressId: 100 }]]),
    mutationViews: new Map([['editable', { getNewEntity: (id: number) => id === 102 ? created[0] : null }]]) };
  assert.throws(() => preparePreparedOverlayPublication(registry, state, 'editable', created), /not published/);
  // A source-owned prefix resolves, letting the registry reject the skipped overlay ID.
  const previewOnly = { getOffset: registry.getOffset.bind(registry), getGlobalIdRange: registry.getGlobalIdRange.bind(registry),
    toGlobalId: (_model: string, id: number) => id, publishOverlayRange: registry.publishOverlayRange.bind(registry),
    previewOverlayGlobalId: registry.previewOverlayGlobalId.bind(registry) };
  assert.throws(() => preparePreparedOverlayPublication(previewOnly, state, 'editable', created), /contiguously/);
});

it('uses the registry invalid-range error for creations below the reserved source end (#10139)', () => {
  const registry = new FederationRegistry();
  registry.registerModel('m', 100);
  const state = { models: new Map([['m', { maxExpressId: 50 }]]),
    mutationViews: new Map([['m', { getNewEntity: (id: number) => ({ expressId: id }) }]]) };
  let registryMessage = '';
  assert.throws(() => registry.previewOverlayGlobalId('m', 90, 90, 90), error => {
    assert.ok(error instanceof Error);
    registryMessage = error.message;
    return /Invalid overlay range/.test(registryMessage);
  });
  assert.throws(() => preparePreparedOverlayPublication(registry, state, 'm', [{ expressId: 90 }]), error => {
    assert.ok(error instanceof Error);
    return error.message === registryMessage;
  });
});
