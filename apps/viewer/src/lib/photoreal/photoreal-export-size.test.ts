/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PHOTOREAL_UNKNOWN_LIMITS, photorealDeviceExportLimits, photorealExportSize, photorealExportSizeProblem } from './photoreal-export-size';

// WebGPU's default limits: 8192 px textures, 256 MiB buffers, 128 MiB storage bindings.
const defaults = photorealDeviceExportLimits({
  maxTextureDimension2D: 8192, maxBufferSize: 256 * 2 ** 20, maxStorageBufferBindingSize: 128 * 2 ** 20,
});

describe('photoreal still export size (#12437)', () => {
  it('resolves presets, the viewport and custom sizes', () => {
    const viewport = { width: 1439.6, height: 900.2 };
    const custom = { width: 2000, height: 1000 };
    assert.deepEqual(photorealExportSize('1080p', viewport, custom), { width: 1920, height: 1080 });
    assert.deepEqual(photorealExportSize('4k', viewport, custom), { width: 3840, height: 2160 });
    assert.deepEqual(photorealExportSize('viewport', viewport, custom), { width: 1440, height: 900 });
    assert.deepEqual(photorealExportSize('custom', viewport, custom), custom);
    const fractional = photorealExportSize('custom', viewport, { width: 800.5, height: 600 });
    assert.deepEqual(fractional, { width: 800.5, height: 600 }, 'a typed fraction is not rounded to a size the user did not ask for');
    assert.equal(photorealExportSizeProblem(fractional, PHOTOREAL_UNKNOWN_LIMITS), 'tooSmall', 'so the dialog refuses it');
  });

  it('fits 1080p in the default limits and 4K in a 512 MiB binding', () => {
    assert.equal(photorealExportSizeProblem({ width: 1920, height: 1080 }, defaults), null);
    assert.equal(photorealExportSizeProblem({ width: 3840, height: 2160 }, defaults), 'tooManyPixels');
    const large = photorealDeviceExportLimits({ maxTextureDimension2D: 8192, maxBufferSize: 2 ** 29, maxStorageBufferBindingSize: 2 ** 29 });
    assert.equal(photorealExportSizeProblem({ width: 3840, height: 2160 }, large), null);
  });

  it('refuses what one storage buffer or texture cannot hold', () => {
    assert.equal(photorealExportSizeProblem({ width: 2560, height: 1440 }, defaults), 'tooManyPixels');
    assert.equal(photorealExportSizeProblem({ width: 8200, height: 100 }, defaults), 'tooWide');
    assert.equal(photorealExportSizeProblem({ width: 8192, height: 100 }, defaults), null);
  });

  it('refuses tiny or non-integer sizes', () => {
    assert.equal(photorealExportSizeProblem({ width: 8, height: 600 }, defaults), 'tooSmall');
    assert.equal(photorealExportSizeProblem({ width: 800.5, height: 600 }, defaults), 'tooSmall');
    assert.equal(photorealExportSizeProblem({ width: Number.NaN, height: 600 }, defaults), 'tooSmall');
  });
});
