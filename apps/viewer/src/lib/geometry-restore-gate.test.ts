/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The reopen hold (#10218): a load end releases it, a browser test can keep it until it says so, and the backstop ends one that is forgotten. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { markModelLoadEnded } from '../hooks/modelLoadEnd.js';
import { useViewerStore } from '../store/index.js';
import { fixtureModel, fixtureModels } from '../test/store-fixture.js';
import { beginGeometryRestore, geometryRestoreBackstopFires, RESTORE_BACKSTOP_MS } from './geometry-restore-gate.js';

type Hook = { holdRelease?: boolean; releaseHeld?: () => void; backstopFires?: number };
const host = globalThis as typeof globalThis & { __ifc_lite_geometry_restore_test__?: Hook };
const MODEL = 'reopened';
const held = () => Boolean(useViewerStore.getState().models.get(MODEL)?.geometryRestorePending);

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  mock.method(console, 'warn', () => {});
  useViewerStore.setState(fixtureModels(fixtureModel(MODEL)));
});

afterEach(() => {
  delete host.__ifc_lite_geometry_restore_test__;
  markModelLoadEnded(MODEL);
  mock.timers.reset();
  mock.restoreAll();
});

it('a load end releases the model at once', () => {
  beginGeometryRestore(MODEL);
  assert.equal(held(), true);
  markModelLoadEnded(MODEL);
  assert.equal(held(), false);
});

it('a test hold outlives the load end until the test releases it', () => {
  const hook: Hook = { holdRelease: true };
  host.__ifc_lite_geometry_restore_test__ = hook;
  const fires = geometryRestoreBackstopFires();
  beginGeometryRestore(MODEL);
  markModelLoadEnded(MODEL);
  mock.timers.tick(RESTORE_BACKSTOP_MS - 1);
  assert.equal(held(), true, 'no timer of its own ends the hold');
  hook.releaseHeld!();
  assert.equal(held(), false);
  mock.timers.tick(RESTORE_BACKSTOP_MS);
  assert.equal(geometryRestoreBackstopFires(), fires, 'an explicit release stops the backstop');
});

it('released before the load end, the hold still waits for the load end', () => {
  const hook: Hook = { holdRelease: true };
  host.__ifc_lite_geometry_restore_test__ = hook;
  beginGeometryRestore(MODEL);
  hook.releaseHeld!();
  assert.equal(held(), true, 'the geometry is not restored yet');
  markModelLoadEnded(MODEL);
  assert.equal(held(), false);
});

it('the backstop ends and counts a test hold that is never released', () => {
  const hook: Hook = { holdRelease: true };
  host.__ifc_lite_geometry_restore_test__ = hook;
  const fires = geometryRestoreBackstopFires();
  beginGeometryRestore(MODEL);
  markModelLoadEnded(MODEL);
  mock.timers.tick(RESTORE_BACKSTOP_MS);
  assert.equal(held(), false);
  assert.equal(geometryRestoreBackstopFires(), fires + 1);
  assert.equal(hook.backstopFires, fires + 1);
});
