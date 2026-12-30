/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { create } from 'zustand';
import { createCesiumSlice, type CesiumCrossSliceState, type CesiumSlice } from './cesiumSlice';

const SOURCE = 'ifc-lite:cesium-data-source', TOKEN = 'ifc-lite:cesium-ion-token';
/** The slice as a page load builds it from what this browser kept. */
const reload = () => create<CesiumSlice & CesiumCrossSliceState>()((...args) => ({ enterModelWorkspace: () => true, ...createCesiumSlice(...args) })).getState;

beforeEach(() => localStorage.clear());

test('a first visit gets the open globe', () => {
  assert.deepEqual([reload()().cesiumDataSource, reload()().cesiumIonToken], ['osm-buildings', '']);
});

test('photorealistic tiles kept from before fall back to the open globe without a token', () => {
  localStorage.setItem(SOURCE, 'google-photorealistic');
  assert.equal(reload()().cesiumDataSource, 'osm-buildings');
  localStorage.setItem(TOKEN, 'own-token');
  assert.equal(reload()().cesiumDataSource, 'google-photorealistic', 'with a token they stay');
});

test('photorealistic tiles cannot be chosen without a token', () => {
  const get = reload();
  get().setCesiumDataSource('google-photorealistic');
  assert.equal(get().cesiumDataSource, 'osm-buildings');
  get().setCesiumIonToken(' own-token ');
  get().setCesiumDataSource('google-photorealistic');
  assert.deepEqual([get().cesiumIonToken, get().cesiumDataSource], ['own-token', 'google-photorealistic']);
});
