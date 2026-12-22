/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { IfcDataStore } from '@ifc-lite/parser';
import { resetSpatialBucketSnapshotsForTests, seedSourceSpatialDigest, sourceSpatialDigest, spatialBucketKey, spatialBucketSnapshotFor } from './symbolic-parse-cache-keys.js';

const storeOf = (elementToStorey: Map<number, number>) =>
  ({ spatialHierarchy: { elementToStorey, storeyElevations: new Map([[1, 0], [2, 3.5]]) } }) as unknown as IfcDataStore;

it('#12980 a stored digest names the same annotation bucket until the hierarchy is edited', () => {
  resetSpatialBucketSnapshotsForTests();
  const elementToStorey = new Map([[30, 1], [10, 2]]);
  const written = storeOf(elementToStorey);
  const digest = sourceSpatialDigest(written, 4);
  assert.equal(digest, spatialBucketKey(elementToStorey, written.spatialHierarchy!.storeyElevations));

  const reopened = storeOf(new Map([[10, 2], [30, 1]]));
  seedSourceSpatialDigest(reopened, 0, digest);
  assert.equal(spatialBucketSnapshotFor(reopened, 0).key, spatialBucketSnapshotFor(written, 4).key);
  reopened.spatialHierarchy!.elementToStorey.set(10, 1); // an in-place edit bumps the version
  assert.equal(sourceSpatialDigest(reopened, 1), spatialBucketKey(new Map([[10, 1], [30, 1]]), written.spatialHierarchy!.storeyElevations));

  const probe = storeOf(elementToStorey);
  seedSourceSpatialDigest(probe, 0, 'seeded');
  assert.equal(sourceSpatialDigest(probe, 0), 'seeded', 'the stored digest is used, not recomputed');
  resetSpatialBucketSnapshotsForTests();
});
