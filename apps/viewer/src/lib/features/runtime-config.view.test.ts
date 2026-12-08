/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `open.view`: the saved view a host names to open at. Additive to version 1:
 * it rides beside the start model or federation, a malformed one refuses the
 * whole configuration (fail closed), and viewers that predate it drop it.
 */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseViewerRuntimeConfig, ViewerConfigError } from './runtime-config';
import { applyProcessingConfig, resetProcessedModelRequestsForTests, takeProcessedModelRequest } from '../processed-model';
import { onStartView, resetHostViewsForTests, type StartViewOutcome } from '../host-view/host-view-bridge';

const SHA = 'a91f9cf15d3f70fdd707d8567b5ade051e706af3a807367fa23fc9813f31d96a';
const PAGE = 'https://host.example/';
const slot = (id: string) => ({ slot: id, label: id, sha256: SHA, bytes: 1, name: `${id}.ifc`, visible: true });
const VIEW = {
  version: 1,
  camera: { projection: 'perspective', position: [10, -20, 8], direction: [-0.4, 0.8, -0.3], up: [0, 0, 1], fieldOfView: 55 },
  models: { visible: ['arch', 'struct'] },
  hidden: [{ model: 'struct', globalId: '1hOSvn6df7F8_7GcBWlRGQ' }],
  isolated: [{ model: 'arch', globalId: '0K7w7JN4X3Ae9wq8z_zF2v' }, { globalId: '2O2Fr$t4X7Zf8NOew3FLOH' }],
  section: { planes: [{ location: [0, 0, 3], direction: [0, 0, 1] }] },
};

/** A copy of `values` with a hole at `index` (a sparse array, as a host can send one). */
const withHole = <T>(values: T[], index: number): T[] => { const copy = [...values]; delete copy[index]; return copy; };

const refused = (value: unknown): ViewerConfigError => {
  try { parseViewerRuntimeConfig(value, PAGE); } catch (error) {
    assert.ok(error instanceof ViewerConfigError, `expected a ViewerConfigError, got ${String(error)}`);
    return error;
  }
  assert.fail('expected the configuration to be refused');
};

describe('open.view in a shape this viewer cannot read', () => {
  afterEach(() => { resetHostViewsForTests(); resetProcessedModelRequestsForTests(); });
  it('tells the host the view was refused as invalid, and still files the models', () => {
    const outcomes: StartViewOutcome[] = [];
    onStartView((outcome) => { outcomes.push(outcome); });
    const config = parseViewerRuntimeConfig({ version: 1, server: { url: '/srv' }, open: { federation: { id: 'f', slots: [slot('arch')] }, view: { version: 2, camera: {} } } }, PAGE);
    applyProcessingConfig(config);
    assert.deepEqual(outcomes, [{ state: 'refused', reason: 'invalid-view', error: 'Invalid saved view: version' }]);
    const request = takeProcessedModelRequest();
    assert.ok(request && 'kind' in request && request.kind === 'federation', 'the federation is still opened');
  });
});

describe('open.view', () => {
  it('keeps the view beside a federation, as checked and copied data', () => {
    const parsed = parseViewerRuntimeConfig({ version: 1, open: { federation: { id: 'f', slots: [slot('arch'), slot('struct')] }, view: { ...VIEW, extra: true } } }, PAGE);
    // The direction is kept normalised; everything else as given.
    const [x, y, z] = VIEW.camera.direction, length = Math.hypot(x, y, z);
    assert.deepEqual(parsed.open?.view, { ...VIEW, camera: { ...VIEW.camera, direction: [x / length, y / length, z / length] } });
    assert.notEqual(parsed.open?.view?.camera.position, VIEW.camera.position, 'copied, not shared with the host object');
    assert.equal(parsed.open?.federation?.slots.length, 2);
  });

  it('keeps the view beside a single processed model', () => {
    const view = { version: 1, camera: { projection: 'orthographic', position: [0, 0, 50], direction: [0, 0, -1], up: [0, 1, 0], viewToWorldScale: 40 } };
    const parsed = parseViewerRuntimeConfig({ version: 1, open: { processedModel: { sha256: SHA, bytes: 0, name: 'a.ifc' }, view } }, PAGE);
    assert.deepEqual(parsed.open, { processedModel: { sha256: SHA, bytes: 0, name: 'a.ifc' }, view });
  });

  it('refuses a view without a model to open it on', () => {
    assert.equal(refused({ version: 1, open: { view: VIEW } }).code, 'invalid');
  });

  for (const [label, view] of [
    ['an unknown version', { ...VIEW, version: 2 }],
    ['no camera', { version: 1 }],
    ['an unknown projection', { ...VIEW, camera: { ...VIEW.camera, projection: 'fisheye' } }],
    ['a zero direction', { ...VIEW, camera: { ...VIEW.camera, direction: [0, 0, 0] } }],
    ['a non-finite position', { ...VIEW, camera: { ...VIEW.camera, position: [0, Number.NaN, 0] } }],
    ['an orthographic camera without its scale', { ...VIEW, camera: { projection: 'orthographic', position: [0, 0, 1], direction: [0, 0, -1], up: [0, 1, 0] } }],
    ['a field of view of 180 degrees', { ...VIEW, camera: { ...VIEW.camera, fieldOfView: 180 } }],
    ['an element without a GlobalId', { ...VIEW, hidden: [{ model: 'arch' }] }],
    ['an element whose model id has a control character', { ...VIEW, isolated: [{ model: 'a\u0000', globalId: 'x' }] }],
    ['a models list that is not ids', { ...VIEW, models: { visible: [1] } }],
    ['a section plane without a direction', { ...VIEW, section: { planes: [{ location: [0, 0, 0] }] } }],
    // Sparse arrays: `every` and `map` skip a hole, so each is read by index and a hole refuses the view.
    ['a sparse camera position', { ...VIEW, camera: { ...VIEW.camera, position: new Array(3) } }],
    ['a camera direction with a hole', { ...VIEW, camera: { ...VIEW.camera, direction: withHole([0, 0, -1], 1) } }],
    ['a models.visible list with a hole', { ...VIEW, models: { visible: withHole(['arch', 'x', 'struct'], 1) } }],
    ['a models.hidden list with a hole', { ...VIEW, models: { visible: ['arch'], hidden: new Array(1) } }],
    ['a section with a missing plane', { ...VIEW, section: { planes: withHole([VIEW.section.planes[0], VIEW.section.planes[0], VIEW.section.planes[0]], 1) } }],
    ['a hidden list with a hole', { ...VIEW, hidden: new Array(2) }],
  ] as const) {
    it(`opens the models without the view, and keeps why, for ${label}`, () => {
      const parsed = parseViewerRuntimeConfig({ version: 1, open: { processedModel: { sha256: SHA, bytes: 0, name: 'a.ifc' }, view } }, PAGE);
      assert.deepEqual(parsed.open?.processedModel, { sha256: SHA, bytes: 0, name: 'a.ifc' }, 'the model still opens');
      assert.equal(parsed.open?.view, undefined);
      assert.match(parsed.open?.viewError ?? '', /^Invalid saved view: /);
    });
  }
});

describe('open.view camera direction', () => {
  for (const [label, direction, expected] of [
    ['a long one', [0, 0, -50], [0, 0, -1]],
    ['a short one', [3e-4, 0, -4e-4], [0.6, 0, -0.8]],
    ['one whose length overflows', [1.2e308, 0, -1.6e308], [0.6, 0, -0.8]],
    ['one whose length underflows', [3e-310, 0, -4e-310], [0.6, 0, -0.8]],
  ] as const) {
    it(`is kept at unit length for ${label}, so the orbit target lands at the camera's distance along it`, () => {
      const parsed = parseViewerRuntimeConfig({ version: 1, open: { processedModel: { sha256: SHA, bytes: 0, name: 'a.ifc' }, view: { ...VIEW, camera: { ...VIEW.camera, direction } } } }, PAGE);
      const got = parsed.open?.view?.camera.direction ?? [];
      assert.equal(got.length, 3);
      got.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-12, `direction[${i}]: ${value} != ${expected[i]}`));
    });
  }
});

describe('open.federation slot ids the viewer reserves', () => {
  for (const reserved of ['default', 'legacy', '__legacy__']) {
    it(`refuses the slot id ${reserved}, with a clear reason`, () => {
      const error = refused({ version: 1, open: { federation: { id: 'f', slots: [slot('arch'), slot(reserved)] } } });
      assert.equal(error.code, 'invalid');
      assert.match(error.message, new RegExp(`slots\\[1\\]\\.slot: "${reserved}" is reserved`));
    });
  }
});
