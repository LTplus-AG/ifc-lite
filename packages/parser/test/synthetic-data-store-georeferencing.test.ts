/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { EMPTY_SOURCE_BYTES } from '../src/source-bytes.js';
import { createSyntheticDataStore } from '../src/synthetic-data-store.js';

describe('georeferencing of a synthetic data store (#14848)', () => {
  it('is known to be none without source bytes', () => {
    expect(createSyntheticDataStore({ schemaVersion: 'IFC4', fileSize: 0 }).georeferencing).toBeNull();
    for (const source of [EMPTY_SOURCE_BYTES, new Uint8Array(0)]) {
      expect(createSyntheticDataStore({ schemaVersion: 'IFC4', fileSize: 0, source }).georeferencing).toBeNull();
    }
  });

  it('is left to be read when the store has source bytes', () => {
    const source = new TextEncoder().encode('ISO-10303-21;');
    expect(createSyntheticDataStore({ schemaVersion: 'IFC4', fileSize: source.length, source }).georeferencing).toBeUndefined();
  });
});
