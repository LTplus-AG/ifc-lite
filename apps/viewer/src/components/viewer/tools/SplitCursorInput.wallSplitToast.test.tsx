/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A wall split can be committed from TWO places: a click while the
 * `element.split` command aims (covered by
 * `lib/commands/modeling/commands/element-split.test.ts`) and the
 * cursor-anchored distance entry's Enter key. Both call the same
 * `MutationSlice.splitWallAtDistance`, so both see the same `openings.skipped`
 * count — openings that stay attached to the source wall the split has just
 * tombstoned, and can end up orphaned.
 *
 * #3023 taught only the click handler to surface that count, leaving the
 * typed path with its own inlined copy of the success wording and no warning
 * at all, so typing a distance instead of clicking hid a data problem that
 * clicking reported. These tests drive the real input through the real store
 * and assert the EXACT strings the click path's test asserts, so the two
 * commit paths cannot come apart again.
 *
 * Since #5503 the entry is the scene kernel's `CursorInput`, so it needs the
 * scene harness (`renderScene`: real portal layers, a stub projector) and
 * one projector flush before the input is visible.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { useViewerStore } from '@/store';
import { toast } from '@/components/ui/toast';
import { toGlobalIdFromModels } from '@/store/globalId';
import { blur, cleanup, click, type } from '@/test/render';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import '@/lib/commands/modeling/builtin';
import { commandPointerMove, getCommandRuntime } from '@/lib/commands/modeling/runtime';
import type { SplitGesture } from '@/lib/commands/modeling/commands/element-split';
import { renderScene } from '../../viewport-ui/scene/test/scene-test-support.js';
import { SplitCursorInput, parseCutDistance } from './SplitCursorInput.js';

let wallGlobalId = 0;

/** Start `element.split` on a real 3 m wall, aiming 1.5 m along it. */
async function aimAtWall(): Promise<void> {
  await seedModelingSession();
  const s = useViewerStore.getState();
  const wall = s.addWall(MODEL_ID, STOREY, { Start: [0, 0, 0], End: [3, 0, 0], Thickness: 0.2, Height: 3 });
  assert.ok('expressId' in wall);
  wallGlobalId = toGlobalIdFromModels(s.models, MODEL_ID, wall.expressId);
  reaim();
}

/** (Re)target the wall — the stubbed split selects a fake half — and aim. */
function reaim(): void {
  useViewerStore.getState().setSelectedEntityId(wallGlobalId);
  useViewerStore.getState().startCommand('element.split');
  const plane = (getCommandRuntime().gesture as SplitGesture).plane;
  assert.ok(plane);
  commandPointerMove({ local: [1.5, 0], render: plane.localToRender([1.5, 0, 0]), winner: null, guides: [], locked: false });
}

/** The mounted entry, after one projector flush so the anchor has projected. */
function mountInput(): HTMLInputElement {
  const scene = renderScene(<SplitCursorInput gesture={getCommandRuntime().gesture as SplitGesture} />);
  scene.flush();
  const input = scene.container.querySelector('[data-scene-primitive="cursor-input"] input');
  assert.ok(input, 'expected the cursor input to render while aiming at a wall');
  return input as HTMLInputElement;
}

function pressEnter(input: HTMLInputElement) {
  act(() => {
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
}

/** Stub `splitWallAtDistance` with a successful split reporting `openings`; records the distance it was asked for. */
function seedSplit(openings: { toLeft: number; toRight: number; skipped: number }, distances: number[] = []) {
  useViewerStore.setState({
    splitWallAtDistance: (_m: string, _e: number, distance: number) => {
      distances.push(distance);
      return {
        ok: true,
        left: { expressId: 1, globalId: 101 },
        right: { expressId: 2, globalId: 102 },
        openings,
      };
    },
  } as unknown as Partial<ReturnType<typeof useViewerStore.getState>>);
}

describe('parseCutDistance', () => {
  it('reads metres, a % of the element length, and blank as the live cursor distance', () => {
    assert.equal(parseCutDistance('1.2', 1.5, 3), 1.2);
    assert.equal(parseCutDistance('50%', 1.5, 3), 1.5);
    assert.equal(parseCutDistance(' 25 % '.replace(' %', '%'), 1.5, 4), 1);
    assert.equal(parseCutDistance('', 1.5, 3), 1.5);
    assert.equal(parseCutDistance('abc', 1.5, 3), null);
    assert.equal(parseCutDistance('%', 1.5, 3), null);
  });

  it('reads a decimal comma as a decimal point, never as its integer prefix (de/fr/it/ru keyboards)', () => {
    assert.equal(parseCutDistance('1,5', 0.5, 3), 1.5);
    assert.equal(parseCutDistance('12,5%', 0.5, 4), 0.5);
    assert.equal(parseCutDistance(',5', 0.2, 3), 0.5);
  });

  it('refuses text that only starts with a number instead of committing its prefix', () => {
    assert.equal(parseCutDistance('1.2.3', 0.5, 3), null);
    assert.equal(parseCutDistance('1,2,3', 0.5, 3), null);
    assert.equal(parseCutDistance('1.5 ft', 0.5, 3), null);
  });

  it('still accepts a trailing metre symbol', () => {
    assert.equal(parseCutDistance('1,5 m', 0.5, 3), 1.5);
    assert.equal(parseCutDistance('2m', 0.5, 3), 2);
  });
});

describe('SplitCursorInput: wall-split notices', () => {
  const original = {
    splitWallAtDistance: useViewerStore.getState().splitWallAtDistance,
    info: toast.info,
    success: toast.success,
  };
  let infoCalls: string[];
  let successCalls: string[];

  beforeEach(async () => {
    infoCalls = [];
    successCalls = [];
    (toast as { info: (m: string) => void }).info = (m: string) => infoCalls.push(m);
    (toast as { success: (m: string) => void }).success = (m: string) => successCalls.push(m);
    await aimAtWall();
  });

  afterEach(() => {
    cleanup();
    (toast as { info: (m: string) => void }).info = original.info;
    (toast as { success: (m: string) => void }).success = original.success;
    useViewerStore.getState().exitModelWorkspace();
    useViewerStore.setState({ splitWallAtDistance: original.splitWallAtDistance });
  });

  it('#12305 drops the typed cut distance when another model has the same express id', () => {
    const gesture = getCommandRuntime().gesture as SplitGesture;
    const target = gesture.target;
    assert.ok(target);
    const initialTarget = target;
    function Probe() {
      const [modelId, setModelId] = useState(initialTarget.modelId);
      return <>
        <button onClick={() => setModelId('other-model')}>Change target model</button>
        <SplitCursorInput gesture={{ ...gesture, target: { ...initialTarget, modelId } }} />
      </>;
    }
    const scene = renderScene(<Probe />);
    scene.flush();
    const input = scene.container.querySelector<HTMLInputElement>('input')!;
    type(input, '0.75');
    assert.equal(input.value, '0.75');
    click(scene.container.querySelector('button')!);
    assert.equal(input.value, '');
  });

  it('warns about openings the split could not reassign', () => {
    seedSplit({ toLeft: 1, toRight: 0, skipped: 2 });

    const input = mountInput();
    type(input, '1.2');
    pressEnter(input);

    assert.deepEqual(successCalls, ['Wall split (1 opening reassigned) — Ctrl+Z to undo']);
    assert.ok(
      infoCalls.some((m) => m.includes('2 openings could not be reassigned')),
      `expected a skipped-openings notice, got: ${JSON.stringify(infoCalls)}`,
    );
  });

  it('stays silent about skipped openings when none were skipped', () => {
    seedSplit({ toLeft: 1, toRight: 1, skipped: 0 });

    const input = mountInput();
    type(input, '1.2');
    pressEnter(input);

    assert.deepEqual(successCalls, ['Wall split (2 openings reassigned) — Ctrl+Z to undo']);
    assert.deepEqual(infoCalls, []);
  });

  it('cuts at a % of the element length, and at the cursor distance when blank (#5503)', () => {
    const distances: number[] = [];
    seedSplit({ toLeft: 0, toRight: 0, skipped: 0 }, distances);

    const input = mountInput();
    type(input, '25%');
    pressEnter(input);
    assert.deepEqual(distances, [0.75], '25% of a 3 m element is 0.75 m');

    // Blank + Enter is the same edit as a click: the live cursor distance.
    cleanup();
    reaim();
    const input2 = mountInput();
    pressEnter(input2);
    assert.deepEqual(distances, [0.75, 1.5]);
  });

  it('does not cut on blur — the canvas click that blurs it is itself the click-split (#5503)', () => {
    const distances: number[] = [];
    seedSplit({ toLeft: 0, toRight: 0, skipped: 0 }, distances);

    const input = mountInput();
    type(input, '1.2');
    blur(input);
    assert.deepEqual(distances, []);
  });
});
