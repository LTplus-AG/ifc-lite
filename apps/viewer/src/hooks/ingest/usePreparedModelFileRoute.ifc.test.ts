/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import 'fake-indexeddb/auto';
import '../../test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { prepareModelFiles } from './usePreparedModelFileRoute.js';

it('#12962 routes a single plain IFC synchronously on an idle queue', async () => {
  let syncRouted = false;
  const ifc = new File(['ISO-10303-21;'], 'house.ifc');
  const done = prepareModelFiles([ifc], undefined, () => { syncRouted = true; });
  assert.equal(syncRouted, true, 'the idle route must let the scout start at file pick');
  await done;
});
