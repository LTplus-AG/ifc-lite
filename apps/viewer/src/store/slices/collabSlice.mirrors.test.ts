/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Outbound placement mirrors: which placement a translate/rotate builds on, and
 * what it hands to the room. The lookup order is live placement, then the seed
 * baseline, then the origin; translate must not invent a refDirection the room
 * never had.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { LocalPlacement } from '@ifc-lite/collab';
import { registerEntityMaps } from '@/lib/collab/entity-paths';
import {
  applyCollabRotateEntity,
  applyCollabTranslateEntity,
  readRoomEntityPlacement,
} from './collabSlice.mirrors.js';

const PATH = '/wall-guid';
const ENTITY_ID = 7;
/** Mapped locally but absent from the room doc, so only `hasEntity` can reject it. */
const UNSHARED_PATH = '/unshared-guid';
const UNSHARED_ID = 8;

function harness(stored: { live?: LocalPlacement; baseline?: LocalPlacement }) {
  const store = {};
  registerEntityMaps(
    store as never,
    new Map([[ENTITY_ID, PATH], [UNSHARED_ID, UNSHARED_PATH]]),
    new Map([[PATH, ENTITY_ID], [UNSHARED_PATH, UNSHARED_ID]]),
  );
  const mirrored: LocalPlacement[] = [];
  const reconciled: LocalPlacement[] = [];
  const params = {
    session: { doc: {} } as never,
    store: store as never,
    apis: {
      doc: { hasEntity: (_doc: unknown, path: string) => path === PATH },
      placement: {
        getEntityPlacement: (_doc: unknown, path: string) => (path === PATH ? stored.live ?? null : null),
        getPlacementBaseline: (_doc: unknown, path: string) => (path === PATH ? stored.baseline ?? null : null),
        setPlacementBaseline: (_doc: unknown, _path: string, start: LocalPlacement) => { stored.baseline = start; },
      },
    } as never,
    rt: {
      mirrorPlacement: (_api: unknown, _session: unknown, _store: unknown, _id: number, next: LocalPlacement) => {
        mirrored.push(next);
      },
    } as never,
    entityId: ENTITY_ID,
    reconcile: (next: LocalPlacement) => reconciled.push(next),
  };
  return { params, mirrored, reconciled };
}

describe('collabSlice mirrors: placement lookup for translate/rotate', () => {
  it('translates from the live placement when the room has one, not the baseline', () => {
    const { params, mirrored, reconciled } = harness({
      live: { location: [10, 0, 0], refDirection: [0, 1, 0] },
      baseline: { location: [1, 1, 1], refDirection: [1, 0, 0] },
    });
    assert.equal(applyCollabTranslateEntity({ ...params, deltaIfc: [1, 2, 3] }), true);
    assert.deepEqual(mirrored, [{ location: [11, 2, 3], axis: undefined, refDirection: [0, 1, 0] }]);
    assert.deepEqual(reconciled, mirrored);
  });

  it('falls back to the baseline, then to the origin', () => {
    const fromBaseline = harness({ baseline: { location: [1, 1, 1] } });
    applyCollabTranslateEntity({ ...fromBaseline.params, deltaIfc: [1, 0, 0] });
    assert.deepEqual(fromBaseline.mirrored[0]?.location, [2, 1, 1]);

    const fromOrigin = harness({});
    applyCollabTranslateEntity({ ...fromOrigin.params, deltaIfc: [0, 0, 5] });
    assert.deepEqual(fromOrigin.mirrored[0]?.location, [0, 0, 5]);
  });

  it('translate leaves a missing refDirection unset; rotate defaults it to +X before turning', () => {
    const translated = harness({ live: { location: [0, 0, 0] } });
    assert.equal(applyCollabTranslateEntity({ ...translated.params, deltaIfc: [1, 0, 0] }), true);
    assert.equal(translated.mirrored.length, 1);
    assert.equal(translated.mirrored[0]?.refDirection, undefined);

    const rotated = harness({ live: { location: [0, 0, 0] } });
    assert.equal(applyCollabRotateEntity({ ...rotated.params, deltaYaw: Math.PI / 2 }), true);
    assert.equal(rotated.mirrored.length, 1);
    const ref = rotated.mirrored[0]?.refDirection;
    assert.ok(ref);
    assert.ok(Math.abs(ref[0]) < 1e-9 && Math.abs(ref[1] - 1) < 1e-9);
  });

  it('readRoomEntityPlacement uses the same lookup and is null for an entity the room lacks', () => {
    const { params } = harness({ baseline: { location: [4, 5, 6] } });
    assert.deepEqual(readRoomEntityPlacement(params.session, params.store, params.apis, ENTITY_ID), {
      location: [4, 5, 6],
    });
    // Mapped locally but not in the room: only the `hasEntity` gate returns null here.
    assert.equal(readRoomEntityPlacement(params.session, params.store, params.apis, UNSHARED_ID), null);
    // Not mapped at all: no room path.
    assert.equal(readRoomEntityPlacement(params.session, params.store, params.apis, 99), null);
  });
});
