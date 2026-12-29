/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Somebody looks at the drawing or the meshes and comes to a level that is not there yet: its still is, not empty ground. */
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { Mesh, type Object3D, ShaderMaterial, type WebGLRenderer } from 'three';
import { STOPS } from './journey.js';
import { Pipeline } from './pipeline.js';
import type { Shot } from './shot.js';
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

/** What the page was told with each picture, or without one, next to what is really on the canvas: null while it is empty. */
function reading(start: number, reducedMotion: boolean) {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  /** Neither where a still is just coming in over a drawing. */
  let on: 'paper' | 'a photograph' | 'both' = 'a photograph';
  const draw = Pipeline.prototype.render;
  const watched = mock.method(Pipeline.prototype, 'render', function render(this: InstanceType<typeof Pipeline>, shot: Shot, ...rest: [never]) {
    const level = [shot.parent, shot.child].some((layer) => layer && layer.level.root.children.length > 0);
    const still = Math.max(0, ...shot.plates.map(({ instead }) => instead));
    if (shot.modeTo !== 'drawing' || !level || still === 1) on = 'a photograph';
    else on = still > 0 ? 'both' : 'paper';
    draw.call(this, shot, ...rest);
  });
  const wrong: string[] = [];
  const seen = new Set<string>();
  const engine = new Engine(canvas, renderer, {
    start, reducedMotion, quality: 'high',
    onFrame({ stop, t, ink, shown }) {
      seen.add(`${STOPS[stop].id} on ${on}`);
      const right = on === 'paper' ? 'dark, drawing' : 'light, render';
      if (on !== 'both' && `${ink}, ${shown}` !== right) wrong.push(`${stop} ${t.toFixed(2)}: ${ink}, ${shown}, on ${on}`);
    },
  });
  // The page puts its own still where the canvas is empty.
  const lose = (): void => { on = 'a photograph'; canvas.dispatchEvent(new Event('webglcontextlost')); card.forget(); };
  return { engine, canvas, frame, wrong, seen, lose, close: () => { watched.mock.restore(); engine.dispose(); } };
}

test('the letters suit the picture that is there, also where the next stop has neither a level nor a still yet', async () => {
  const [, , { id: next }, { id: after }] = STOPS;
  for (const reducedMotion of [false, true]) {
    globalThis.fetch = async (url) => {
      if ([next, after].some((id) => String(url).includes(`/${id}/`))) await new Promise((resolve) => { setTimeout(resolve, 20_000); });
      return new Response('a still');
    };
    // The one after it has nothing either, for that would be a picture.
    for (const { id } of STOPS.slice(0, 5)) FILES.set(id, 12_000);
    const { engine, frame, wrong, seen, close } = reading(6, reducedMotion);
    await pass(frame, 5000);
    engine.setMode('drawing');
    await pass(frame, 3000);
    engine.setPosition(1);
    await pass(frame, 2500);
    void engine.flyTo(2);
    await pass(frame, 3000);
    assert.deepEqual([engine.state.stop, seen.has(`${next} on a photograph`)], [2, true], 'the place goes on without a picture');
    await pass(frame, 20_000);
    assert.ok(seen.has(`${next} on paper`));
    assert.deepEqual(wrong.slice(0, 5), [], `${wrong.length} wrong, ${reducedMotion ? 'without' : 'with'} motion`);
    close();
    // Until the last still of this page has come, or its clock goes on in the next one.
    await pass(frame, 25_000, undefined, 100);
  }
});

test('an empty canvas is no drawing: the page has its still there from the moment the card is gone', async () => {
  const { engine, canvas, frame, wrong, seen, lose, close } = reading(1, false);
  await pass(frame, 5000);
  engine.setMode('drawing');
  await pass(frame, 3000);
  assert.deepEqual([engine.state.shown, engine.state.ink], ['drawing', 'dark']);
  seen.clear();
  lose();
  assert.deepEqual([engine.state.mode, engine.state.shown, engine.state.ink, seen.size], ['drawing', 'render', 'light', 1], 'nobody hears of it');
  await pass(frame, 1000);
  FILES.set(STOPS[1].id, 3000);
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  await pass(frame, 12_000);
  assert.deepEqual([engine.state.shown, engine.state.ink, wrong], ['drawing', 'dark', []]);
  close();
  await pass(frame, 500);
});

test('a picture that could not be drawn is not told of: the last one is still there', async () => {
  const { canvas, renderer, frame } = testPage();
  slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, reducedMotion: true, quality: 'high' });
  await pass(frame, 5000);
  mock.method(console, 'error', () => undefined);
  const draw = Pipeline.prototype.render;
  const broken = mock.method(Pipeline.prototype, 'render', function render(this: InstanceType<typeof Pipeline>, shot: Shot, ...rest: [never]) {
    if (shot.modeTo === 'drawing') throw new Error('this frame broke');
    draw.call(this, shot, ...rest);
  });
  engine.setMode('drawing');
  await pass(frame, 1000);
  assert.ok(broken.mock.callCount() > 0, 'nothing was tried');
  assert.deepEqual([engine.state.mode, engine.state.shown, engine.state.ink], ['drawing', 'render', 'light']);
  broken.mock.restore();
  await pass(frame, 1000);
  assert.deepEqual([engine.state.shown, engine.state.ink], ['drawing', 'dark']);
  engine.dispose();
  await pass(frame, 500);
});
