/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Somebody looks at the drawing or the meshes and comes to a level that is not there yet: its still is, not empty ground. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Mesh, type Object3D, ShaderMaterial, type WebGLRenderer } from 'three';
import { STOPS } from './journey.js';
import { testPage } from './test-page.js';
import { drew, Engine, FILES, pass, slow } from './test/slow.js';

/** What the last pass was told about the stills, in the last picture. */
function finishing(renderer: WebGLRenderer): () => { mode: number; instead: number } {
  let last = { mode: -1, instead: 0 };
  const draw = renderer.render.bind(renderer);
  Object.assign(renderer, {
    render(scene: Object3D, camera: Parameters<WebGLRenderer['render']>[1]) {
      scene.traverse((object) => {
        if (!(object instanceof Mesh) || !(object.material instanceof ShaderMaterial) || !object.material.uniforms.plateInstead) return;
        const { modeTo, plateA, plateInstead } = object.material.uniforms;
        last = { mode: modeTo.value, instead: plateA.value ? plateInstead.value.x : 0 };
      });
      draw(scene, camera);
    },
  });
  return () => last;
}

test('in the drawing and in the meshes the still of a level stands in while it loads, and goes when it is there', async () => {
  for (const [mode, number] of [['drawing', 1], ['mesh', 2]] as const) {
    FILES.set(STOPS[5].id, 5000);
    const { canvas, renderer, frame } = testPage();
    const card = slow(renderer);
    const last = finishing(renderer);
    const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
    await pass(frame, 3000);
    engine.setMode(mode);
    await pass(frame, 3000);
    assert.deepEqual(last(), { mode: number, instead: 0 }, 'the still covers a level that is there');
    engine.setPosition(5);
    await pass(frame, 1000);
    assert.deepEqual(last(), { mode: number, instead: 1 }, 'there is nothing to see');
    // White letters lie on a photograph, black ones on the paper of a drawing.
    assert.deepEqual([engine.state.mode, engine.state.shown, engine.state.ink], [mode, 'render', 'light']);
    await pass(frame, 9000);
    assert.ok(drew(card.drawn, STOPS[5].id));
    assert.deepEqual(last(), { mode: number, instead: 0 });
    assert.deepEqual([engine.state.mode, engine.state.shown, engine.state.ink, card.early], [mode, mode, mode === 'drawing' ? 'dark' : 'light', []]);
    engine.dispose();
    await pass(frame, 500);
  }
});
