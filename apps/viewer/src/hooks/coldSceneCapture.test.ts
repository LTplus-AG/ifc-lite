/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SceneContents } from '@ifc-lite/renderer';
import { snapshotKey, snapshotsEnabled } from './coldSceneCapture.js';

describe('coldSceneCapture', () => {
  it('derives the all-meshes snapshot key from sceneSnapshotPolicy', () => {
    const stubScene = { sceneSnapshotPolicy: () => '5|28|q|lod500|40' } as unknown as SceneContents;
    assert.strictEqual(snapshotKey(stubScene), '5|28|q|lod500|40~all-meshes');
  });

  it('defaults scene snapshot capture on when no perf flag disables it', () => {
    assert.strictEqual(snapshotsEnabled(), true);
  });
});
