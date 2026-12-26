/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { UsdzExportError } from '@ifc-lite/export';
import { translateUsdzWarnings, usdzRefusalReason } from './usdz-export-messages';

describe('usdz-export-messages', () => {
  it('translates known USDZ warnings and passes unknown warnings through verbatim', () => {
    const out = translateUsdzWarnings([
      'Skipped mesh #42 containing non-finite vertices.',
      'Omitted textures on 2 mesh(es) without UV coordinates (exported with solid diffuse color).',
    ]);
    assert.match(out[0], /element #42 has invalid coordinates/);
    assert.equal(
      out[1],
      'Omitted textures on 2 mesh(es) without UV coordinates (exported with solid diffuse color).',
    );
  });

  it('maps typed UsdzExportError codes to user-facing guidance and returns null for other errors', () => {
    const missing = new UsdzExportError('INVALID_TEXTURE', 'External texture "brick.png" was not provided.');
    const msg = usdzRefusalReason(missing);
    assert.ok(msg);
    assert.match(msg, /brick\.png/);
    assert.match(msg, /\.ifczip/);

    const unsafe = new UsdzExportError('UNSAFE_TEXTURE_PATH', 'Refusing unsafe IFC texture URLReference: "../secret.png"');
    const unsafeMsg = usdzRefusalReason(unsafe);
    assert.ok(unsafeMsg);
    assert.match(unsafeMsg, /\.\.\/secret\.png/);

    assert.equal(usdzRefusalReason(new Error('generic')), null);
  });
});
