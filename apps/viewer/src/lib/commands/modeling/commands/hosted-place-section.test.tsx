/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15251: in an L-, T- or C-shaped or stepped wall, the door goes into the wall
 * at the pointer. It used to take the middle of the box around the whole wall,
 * so an L-shaped wall's door stood about 1 m beside it, in the room.
 *
 * An interior wall of AC20-FZK-Haus, 0.24 m thick, gets each outline.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { placedBodyExtent } from '@ifc-lite/create';
import { useViewerStore } from '@/store';
import { addHostedFillIn, editHostedFillIn } from '@/store/slices/mutation-hosted-fill';
import { toGlobalIdFromModels } from '@/store/globalId';
import { getToasts } from '@/components/ui/toast-store';
import { resolve as translate } from '@/i18n/registry';
import { cleanup } from '@/test/render.js';
import { MODEL_ID, seedModelingSession } from '@/test/modeling-session-fixture';
import type { SnapResult } from '@/lib/snap/types';
import '../builtin.js';
import { commandPointerDown, commandPointerMove, commitCommand, getCommandRuntime } from '../runtime.js';
import { setRequestRemesh } from '../transaction.js';
import type { CommandContext } from '../types.js';
import { DOOR_PLACE, type HostedPlaceGesture } from './hosted-place.js';
import { beginHostedSlide, HOSTED_SLIDE, readHostedSlide, slideHandlePoint } from './hosted-slide.js';

const FZK = readFileSync(new URL('../../../../../public/_fixtures/AC20-FZK-Haus.ifc', import.meta.url), 'latin1');
const GROUND = 479;
/** Interior wall from x = 0.30 to 7.41 m; its body starts at y = 5.75 m on the storey. */
const WALL = 18698, WALL_Y = 5.75, MIDDLE = WALL_Y + 0.12;
type P = [number, number];
const L: P[] = [[0.3, 0], [7.41, 0], [7.41, 0.24], [0.54, 0.24], [0.54, 2.25], [0.3, 2.25]];
const C: P[] = [[0.3, 0], [7.41, 0], [7.41, 0.24], [0.54, 0.24], [0.54, 2], [6, 2], [6, 2.24], [0.3, 2.24]];

const STEP: P[] = [[0.3, 0], [7.41, 0], [7.41, 0.5], [4, 0.5], [4, 0.24], [0.3, 0.24]];

const s = () => useViewerStore.getState();
const at = (x: number, y: number): SnapResult => ({ local: [x, y], winner: null, guides: [], locked: false });
const move = (x: number) => act(() => { commandPointerMove(at(x, MIDDLE)); });
const click = (x: number) => act(() => { commandPointerMove(at(x, MIDDLE)); commandPointerDown(at(x, MIDDLE)); });
const gesture = () => getCommandRuntime().gesture as HostedPlaceGesture;
const ctx = () => getCommandRuntime().ctx as CommandContext;
const doors = () => (s().mutationViews.get(MODEL_ID)?.getNewEntities() ?? []).filter((e) => e.type.toUpperCase() === 'IFCDOOR');
const near = (actual: number, expected: number, message: string) => assert.ok(Math.abs(actual - expected) < 1e-3, `${message}: ${actual}, expected ${expected}`);

/** The wall as a polygonal mesh of this outline, 2.5 m high. */
async function openMeshWall(outline: P[]): Promise<void> {
  const n = outline.length, bottom = outline.map((_, i) => i + 1), top = bottom.map((i) => i + n);
  const faces = [[...bottom].reverse(), top, ...bottom.map((i) => [i, (i % n) + 1, (i % n) + 1 + n, i + n])];
  const step = FZK.replace(/^#18672=[^;]*;/m, () => `#18672= IFCPOLYGONALFACESET(#99990001,.T.,(${faces.map((_, i) => `#${99990002 + i}`).join(',')}),$);\n`
    + `#99990001= IFCCARTESIANPOINTLIST3D((${[0, 2.5].flatMap((z) => outline.map(([x, y]) => `(${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)})`)).join(',')}));\n`
    + faces.map((face, i) => `#${99990002 + i}= IFCINDEXEDPOLYGONALFACE((${face.join(',')}));`).join('\n'));
  assert.notEqual(step, FZK);
  await seedModelingSession({ step });
  assert.ok(s().enterModelWorkspace({ modelId: MODEL_ID, storeyId: GROUND }));
  s().startCommand('door.place');
}
async function openWall(outline: P[]): Promise<void> {
  const step = FZK.replace(/^#18660=[^;]*;/m, () => `#18660= IFCPOLYLINE((${[...outline, outline[0]].map((_, i) => `#${99990001 + (i % outline.length)}`).join(',')}));\n`
    + outline.map(([x, y], i) => `#${99990001 + i}= IFCCARTESIANPOINT((${x.toFixed(4)},${y.toFixed(4)}));`).join('\n'));
  assert.notEqual(step, FZK);
  await seedModelingSession({ step });
  assert.ok(s().enterModelWorkspace({ modelId: MODEL_ID, storeyId: GROUND }));
  s().startCommand('door.place');
}
/** The depth of the preview across the wall, which runs along the storey's x. */
function previewDepth(meshes = DOOR_PLACE.ghost!(gesture(), ctx())): number {
  const [mesh] = meshes;
  assert.ok(mesh, 'there is a preview');
  const ys = Array.from({ length: mesh.positions.length / 3 }, (_, i) => mesh.positions[3 * i + 2]);
  return Math.max(...ys) - Math.min(...ys);
}

const notices = () => getToasts().map((shown) => shown.message);

let restoreRemesh: () => void = () => {};
beforeEach(() => { restoreRemesh = setRequestRemesh(() => {}); });
afterEach(() => {
  restoreRemesh();
  s().exitModelWorkspace();
  cleanup();
});

describe('hosted placement in a wall that is not a box (#15251)', () => {
  for (const [name, open] of [['wall', openWall], ['wall stored as a mesh (#15254)', openMeshWall]] as const) it(`an L-shaped ${name}: preview, cut and slide handle are in the wall at the pointer`, async () => {
    await open(L);
    move(3.1);
    assert.deepEqual(DOOR_PLACE.validate!(gesture(), ctx()), { ok: true });
    near(previewDepth(), 0.26, 'the preview is as deep as the wall and 1 cm per side');
    click(3.1);
    assert.equal(doors().length, 1);
    const slide = readHostedSlide(s(), MODEL_ID, doors()[0].expressId)!;
    near(slideHandlePoint(slide)[1], MIDDLE, 'the handle lies in the wall');
    const store = s().models.get(MODEL_ID)!.ifcDataStore!, view = s().mutationViews.get(MODEL_ID)!;
    const opening = view.getNewEntities().find((e) => e.type.toUpperCase() === 'IFCOPENINGELEMENT')!;
    const cut = placedBodyExtent(store, opening.expressId, view)!;
    near(cut.min[1], -0.05, 'the cut starts 5 cm before the wall');
    near(cut.max[1], 0.29, 'the cut ends 5 cm behind the wall');
  });

  for (const [name, outline, x, reasonKey, open] of [
    ['on the leg of an L-shaped wall', L, 0.8, 'hostedPlace.unevenWall', openWall],
    ['where a second leg lies in line', C, 3.1, 'hostedPlace.splitWall', openWall],
    ['on the leg of an L-shaped mesh', L, 0.8, 'hostedPlace.unevenWall', openMeshWall],
  ] as const) {
    it(`${name}: says why, previews nothing and places nothing`, async () => {
      await open(outline);
      move(x);
      assert.equal(gesture().host?.expressId, WALL);
      assert.deepEqual(DOOR_PLACE.validate!(gesture(), ctx()), { ok: false, reasonKey });
      assert.deepEqual(DOOR_PLACE.ghost!(gesture(), ctx()), []);
      click(x);
      assert.deepEqual(doors(), []);
      // The same through the store, as the inspector and scripts do it: with a message to translate.
      const params = { Offset: x, Width: 0.9, Height: 2 };
      const placed = addHostedFillIn(useViewerStore, MODEL_ID, WALL, { kind: 'door', params });
      assert.ok('error' in placed);
      assert.deepEqual(placed.message, { labelKey: reasonKey });
    });
  }

  it('hides the preview and refuses a slide that leaves the door beside the thinner wall', async () => {
    await openWall([[0.3, 0], [7.41, 0], [7.41, 0.8], [4, 0.8], [4, 0.24], [0.3, 0.24]]);
    click(4.6);
    assert.equal(doors().length, 1);
    const door = doors()[0].expressId;
    const target = readHostedSlide(s(), MODEL_ID, door)!;
    const slide = { target, offset: 3.1 };
    assert.deepEqual(HOSTED_SLIDE.validate!(slide, ctx()), { ok: false, reasonKey: 'hostedPlace.detachedFill' });
    assert.deepEqual(HOSTED_SLIDE.ghost!(slide, ctx()), []);
    const moved = editHostedFillIn(useViewerStore, MODEL_ID, door, { Offset: slide.offset });
    assert.ok(!moved.ok);
    assert.deepEqual(moved.message, { labelKey: 'hostedPlace.detachedFill' });
    const actual = readHostedSlide(s(), MODEL_ID, door)!;
    near(actual.offset, target.offset, 'the refused move leaves the door in place');
    near(actual.fillY!, 0.4, 'the door remains centred in the thick section');
  });

  it('shows no door in a known gap in the wall', async () => {
    await openWall(L);
    move(3.1);
    const current = gesture();
    assert.ok(current.host);
    const gap = { ...current, offset: 3.1, host: { ...current.host, outlines: [
      [[0.3, 0], [2, 0], [2, 0.24], [0.3, 0.24]],
      [[4, 0], [7.41, 0], [7.41, 0.24], [4, 0.24]],
    ] as const } };
    assert.deepEqual(DOOR_PLACE.validate!(gap, ctx()), { ok: false, reasonKey: 'hostedPlace.wallGap' });
    assert.deepEqual(DOOR_PLACE.ghost!(gap, ctx()), []);
  });

  it('a slide previews the opening as it will be, and says before the commit where it cannot go', async () => {
    for (const [outline, x, reasonKey] of [[L, 0.8, 'hostedPlace.unevenWall'], [STEP, 4.6, 'hostedPlace.shallowCut']] as const) {
      await openWall(outline);
      click(3.1);
      const target = readHostedSlide(s(), MODEL_ID, doors()[0].expressId)!;
      const fine = { target, offset: 3.4 }, refused = { target, offset: x };
      assert.deepEqual(HOSTED_SLIDE.validate!(fine, ctx()), { ok: true });
      near(previewDepth(HOSTED_SLIDE.ghost!(fine, ctx())), 0.34, 'the preview is the cut');
      assert.deepEqual(HOSTED_SLIDE.validate!(refused, ctx()), { ok: false, reasonKey });
      assert.deepEqual(HOSTED_SLIDE.ghost!(refused, ctx()), []);
      const moved = editHostedFillIn(useViewerStore, MODEL_ID, doors()[0].expressId, { Offset: x });
      assert.ok(!moved.ok);
      assert.deepEqual(moved.message, { labelKey: reasonKey }, `the commit gives the same reason, not: ${moved.reason}`);
      s().exitModelWorkspace();
    }
  });

  it('a slide released where the door cannot go puts it back and still says why, until the next command', async () => {
    for (const [outline, x, reasonKey] of [[L, 0.8, 'hostedPlace.unevenWall'], [STEP, 4.6, 'hostedPlace.shallowCut']] as const) {
      await openWall(outline);
      click(3.1);
      const door = doors()[0].expressId;
      const undo = () => s().undoStacks.get(MODEL_ID) ?? [];
      const slideTo = (to: number) => {
        act(() => s().setSelectedEntityId(toGlobalIdFromModels(s().models, MODEL_ID, door)));
        act(() => beginHostedSlide());
        assert.deepEqual(notices(), [], 'a new command starts without the notice of the one before');
        move(to);
        act(() => { window.dispatchEvent(new window.PointerEvent('pointerup')); });
        assert.equal(getCommandRuntime().command, null, 'the release ended the command');
      };
      const start = readHostedSlide(s(), MODEL_ID, door)!.offset;
      const written = s().mutationViews.get(MODEL_ID)!.getMutations().length, steps = undo().length;

      slideTo(x);
      assert.equal(readHostedSlide(s(), MODEL_ID, door)!.offset, start, 'the door is where it was');
      assert.equal(s().mutationViews.get(MODEL_ID)!.getMutations().length, written, 'nothing was written');
      assert.equal(undo().length, steps, 'there is nothing to undo');
      assert.deepEqual(notices(), [translate(reasonKey)], 'the reason is still on screen');

      slideTo(3.4);
      near(readHostedSlide(s(), MODEL_ID, door)!.offset - start, 0.3, 'the next slide moved it');
      assert.ok(undo().length > steps);
      assert.deepEqual(notices(), [], 'a slide that succeeds says nothing');

      slideTo(x);
      assert.deepEqual(notices(), [translate(reasonKey)]);
      act(() => { s().startCommand('door.place'); });
      assert.deepEqual(notices(), [], 'the next command, whichever it is, clears it');
      s().exitModelWorkspace();
    }
  });

  it('a refusal by Enter goes with a release back at the start, which writes nothing', async () => {
    await openWall(L);
    click(3.1);
    const door = doors()[0].expressId, start = readHostedSlide(s(), MODEL_ID, door)!.offset;
    act(() => s().setSelectedEntityId(toGlobalIdFromModels(s().models, MODEL_ID, door)));
    act(() => beginHostedSlide());
    move(0.8);
    act(() => { commitCommand(); });
    assert.deepEqual(notices(), [translate('hostedPlace.unevenWall')], 'Enter says why');
    move(3.1);
    act(() => { window.dispatchEvent(new window.PointerEvent('pointerup')); });
    assert.equal(getCommandRuntime().command, null);
    assert.equal(readHostedSlide(s(), MODEL_ID, door)!.offset, start);
    assert.deepEqual(notices(), []);
  });

  for (const [name, leave] of [
    ['the workspace is left', () => s().exitModelWorkspace()],
    ['the model is closed', () => s().removeModel(MODEL_ID)],
    ['another model is edited', () => assert.ok(s().enterModelWorkspace({ modelId: 'other', storeyId: GROUND }))],
  ] as const) {
    it(`the reason for a refused slide goes when ${name}`, async () => {
      await openWall(L);
      click(3.1);
      act(() => useViewerStore.setState(({ models }) => ({ models: new Map(models).set('other', { ...models.get(MODEL_ID)!, id: 'other' }) })));
      act(() => s().setSelectedEntityId(toGlobalIdFromModels(s().models, MODEL_ID, doors()[0].expressId)));
      act(() => beginHostedSlide());
      move(0.8);
      act(() => { window.dispatchEvent(new window.PointerEvent('pointerup')); });
      assert.deepEqual(notices(), [translate('hostedPlace.unevenWall')]);
      act(() => { leave(); });
      assert.deepEqual(notices(), []);
    });
  }

  it('a door cannot be moved onto the leg, with a message to translate', async () => {
    await openWall(L);
    click(3.1);
    const moved = editHostedFillIn(useViewerStore, MODEL_ID, doors()[0].expressId, { Offset: 0.8 });
    assert.ok(!moved.ok);
    assert.deepEqual(moved.message, { labelKey: 'hostedPlace.unevenWall' });
  });
});
