/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A region preview decodes its image before it can draw. Choosing "Select
 * region" while the image is still loading used to be lost: the upload resumed
 * with the drawing code of the render it started in and showed only the
 * triangles already chosen, so the rest of the surface could not be picked
 * (#13381).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it, mock } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { Renderer } from '@ifc-lite/renderer';
import { appearanceAssets } from '@/lib/appearance/model-assets';
import { deferred } from '@/test/race.js';
import { cleanup, click, render, waitFor } from '@/test/render.js';
import { AppearanceMeshPreview } from './AppearanceMeshPreview.js';

const mesh: MeshData = {
  expressId: 1,
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
  uvs: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
  color: [1, 1, 1, 1],
};
/** The region chosen so far: the first of the two triangles. */
const REGION: readonly number[] = [0];

afterEach(() => {
  cleanup();
  mock.restoreAll();
});

/** Mount the preview with its image held back, run `meanwhile`, then deliver the image and return the last drawn indices. */
async function drawnAfterDecode(meanwhile: (root: HTMLElement) => void): Promise<number[]> {
  const image = deferred<ImageBitmap>();
  const uploads: MeshData[][] = [];
  const ready: boolean[] = [];
  const errors: string[] = [];
  mock.method(Renderer.prototype, 'init', async () => undefined);
  mock.method(Renderer.prototype, 'render', () => undefined);
  mock.method(Renderer.prototype, 'requestRender', () => undefined);
  mock.method(Renderer.prototype, 'loadGeometry', (parts: MeshData[]) => { uploads.push(parts); return { ok: true, value: undefined }; });
  mock.method(appearanceAssets, 'retain', () => undefined);
  mock.method(appearanceAssets, 'releaseOwner', () => undefined);
  const decode = mock.method(appearanceAssets, 'decode', () => image.promise);

  const root = render(<AppearanceMeshPreview mesh={mesh} assetId="photo" triangles={REGION} disabled={false}
    onRegion={() => {}} onReady={(value) => { ready.push(value); }} onError={(message) => { errors.push(message); }} />);
  await waitFor(() => decode.mock.callCount() === 1, 'the preview asks for its image');
  assert.equal(uploads.length, 0, 'nothing is drawn before the image arrives');

  meanwhile(root);
  image.resolve({ width: 1, height: 1, close() {} });
  await waitFor(() => ready.at(-1) === true || errors.length > 0, 'the preview becomes ready');
  assert.deepEqual(errors, []);
  return [...(uploads.at(-1)?.[0]?.indices ?? [])];
}

it('#13381 shows the whole surface when region selection starts while the image is loading', async () => {
  const drawn = await drawnAfterDecode((root) => {
    const select = [...root.querySelectorAll('button')].find((button) => button.hasAttribute('aria-pressed'));
    assert.ok(select, 'the preview offers region selection');
    click(select);
    assert.equal(select.getAttribute('aria-pressed'), 'true');
  });
  assert.deepEqual(drawn, [0, 1, 2, 1, 3, 2], 'every triangle must be there to pick from');
});

it('shows only the chosen region when region selection was not started', async () => {
  assert.deepEqual(await drawnAfterDecode(() => {}), [0, 1, 2]);
});
