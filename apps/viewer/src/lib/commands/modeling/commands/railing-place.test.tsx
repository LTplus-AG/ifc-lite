/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import { blur, cleanup, press, render, type as typeInput } from '@/test/render.js';
import { MODEL_ID, seedModelingSession } from '@/test/modeling-session-fixture';
import { CommandFieldsBar } from '@/components/viewer/tools/command/CommandFieldsBar';
import { CommandBarContent } from '@/components/viewer/tools/command/CommandHud';
import type { SnapCandidate, SnapResult } from '@/lib/snap/types';
import '../builtin.js';
import {
  commandPointerDown, commandPointerMove, getCommandRuntime, writeCommandField,
} from '../runtime.js';
import { setRequestRemesh } from '../transaction.js';
import type { CommandContext } from '../types.js';
import { RAILING_PLACE } from './railing-place.js';
import { MIN_RAILING_SEGMENT, pathOf, type RailingPlaceGesture } from './railing-place-geometry.js';

import { resetStairRailingSettings } from './stair-railing-settings.js';

// Use the specified limit so the tests also run against the unfixed code.
const MAX_RAILING_SEGMENT = 9999;

const at = (x: number, y: number, winner: SnapCandidate | null = null): SnapResult => ({ local: [x, y], winner, guides: [], locked: false });
const click = (x: number, y: number, winner: SnapCandidate | null = null) => act(() => { commandPointerMove(at(x, y, winner)); commandPointerDown(at(x, y, winner)); });
const move = (x: number, y: number) => act(() => { commandPointerMove(at(x, y)); });
const gesture = <G,>() => getCommandRuntime().gesture as G;
const ctx = () => getCommandRuntime().ctx as CommandContext;
const field = (command: { fields?: readonly { id: string }[] }, id: string) => command.fields!.findIndex((f) => f.id === id);
const type = (command: { fields?: readonly { id: string }[] }, id: string, value: number) => act(() => { writeCommandField(field(command, id), value); });
const round = (v: unknown, places = 6) => +num(v).toFixed(places);
/** An overlay REAL is `{ real }`. */
const num = (v: unknown): number => (typeof v === 'object' && v !== null ? (v as { real: number }).real : (v as number));

const live = () => {
  const s = useViewerStore.getState();
  return { dataStore: s.models.get(MODEL_ID)!.ifcDataStore!, view: s.mutationViews.get(MODEL_ID)! };
};
function created(ifcClass: string): number[] {
  const { view } = live();
  return view.getNewEntities().filter((e) => e.type.toUpperCase() === ifcClass && !view.isDeleted(e.expressId)).map((e) => e.expressId);
}
const deref = (view: MutablePropertyView, v: unknown) => view.getNewEntity(Number(String(v).slice(1)))!;
const point = (view: MutablePropertyView, ref: unknown) => (deref(view, ref).attributes[0] as unknown[]).map(num);

/** The body items of an overlay product: IfcProduct.Representation → shape → body → items. */
function bodyItems(id: number): number[] {
  const { view } = live();
  const shape = deref(view, view.getNewEntity(id)!.attributes[6]);
  const rep = deref(view, (shape.attributes[2] as unknown[])[0]);
  return (rep.attributes[3] as unknown[]).map((ref) => Number(String(ref).slice(1)));
}

let restoreRemesh: () => void = () => {};

beforeEach(async () => {
  await seedModelingSession();
  resetStairRailingSettings();
  restoreRemesh = setRequestRemesh(() => {});
});
afterEach(() => {
  restoreRemesh();
  useViewerStore.getState().exitModelWorkspace();
  cleanup();
});

describe('railing placement bounds and Finish (#12479)', () => {
  const railPath = (railing: number): number[][] => {
    const { view } = live();
    const sweep = view.getNewEntity(bodyItems(railing)[0])!;
    const polyline = deref(view, sweep.attributes[0]);
    return (polyline.attributes[0] as unknown[]).map((ref) => point(view, ref));
  };

  it('a rubber band longer than MAX_RAILING_SEGMENT is not drawn or placed', () => {
    useViewerStore.getState().startCommand('railing.place');
    click(0, 0);
    move(MAX_RAILING_SEGMENT + 1, 0);
    assert.equal(pathOf(gesture<RailingPlaceGesture>()).length, 1, 'the rubber band stops');
    assert.equal(RAILING_PLACE.ghost!(gesture<RailingPlaceGesture>(), ctx()).length, 0);
    click(MAX_RAILING_SEGMENT + 1, 0);
    assert.equal(gesture<RailingPlaceGesture>().chain.length, 1, 'the click does not place it');
    move(10, 0);
    assert.equal(pathOf(gesture<RailingPlaceGesture>()).length, 2, 'a shorter band still draws');
  });

  it('a typed length outside the placeable range is rejected, so Finish never drops a typed segment', () => {
    useViewerStore.getState().startCommand('railing.place');
    click(0, 0);
    click(4, 0);
    move(4, 3);
    for (const bad of [MAX_RAILING_SEGMENT + 1, MIN_RAILING_SEGMENT / 2, 0]) {
      type(RAILING_PLACE, 'length', bad);
      assert.equal(gesture<RailingPlaceGesture>().length, null, `${bad} m is not a typed end`);
    }
    const bar = render(<CommandBarContent tier={0} />);
    const finish = [...bar.querySelectorAll('button')].find((b) => b.textContent === 'Finish') as HTMLButtonElement;
    act(() => { finish.click(); });
    assert.deepEqual(railPath(created('IFCRAILING')[0]).map((p) => p.map((v) => round(v))), [[0, 0, 0.975], [4, 0, 0.975]]);
    cleanup();

    useViewerStore.getState().startCommand('railing.place');
    click(0, 0);
    click(4, 0);
    type(RAILING_PLACE, 'length', MAX_RAILING_SEGMENT);
    assert.equal(gesture<RailingPlaceGesture>().length, MAX_RAILING_SEGMENT, 'the limit itself is a valid end');
    assert.equal(pathOf(gesture<RailingPlaceGesture>()).length, 3);

    // At a non-axis angle (e.g. 60 deg), floating-point hypot(cos, sin) * 9999 exceeds 9999 by ~2e-12;
    // the accepted typed length must stay finishable and click-placeable.
    useViewerStore.getState().startCommand('railing.place');
    click(0, 0);
    type(RAILING_PLACE, 'length', MAX_RAILING_SEGMENT);
    type(RAILING_PLACE, 'angle', 60);
    assert.equal(gesture<RailingPlaceGesture>().length, MAX_RAILING_SEGMENT);
    assert.equal(pathOf(gesture<RailingPlaceGesture>()).length, 2, 'non-axis max length grows the path');
    const angledBar = render(<CommandBarContent tier={0} />);
    const angledFinish = [...angledBar.querySelectorAll('button')].find((b) => b.textContent === 'Finish') as HTMLButtonElement;
    assert.equal(angledFinish.disabled, false, 'Finish stays enabled at non-axis max length');
    cleanup();
    click(1, 1);
    assert.equal(gesture<RailingPlaceGesture>().chain.length, 2, 'clicking places the accepted non-axis max-length segment');
  });

  it('Finish leaves a free cursor off the railing and keeps a typed length', () => {
    useViewerStore.getState().startCommand('railing.place');
    click(0, 0);
    move(4, 0);
    let bar = render(<CommandBarContent tier={0} />);
    let finish = [...bar.querySelectorAll('button')].find((b) => b.textContent === 'Finish') as HTMLButtonElement;
    assert.equal(finish.disabled, true, 'one point and a free cursor is not a railing');
    cleanup();

    click(4, 0);
    move(4, 3);
    bar = render(<CommandBarContent tier={0} />);
    finish = [...bar.querySelectorAll('button')].find((b) => b.textContent === 'Finish') as HTMLButtonElement;
    act(() => { finish.click(); });
    assert.deepEqual(railPath(created('IFCRAILING')[0]).map((p) => p.map((v) => round(v))), [[0, 0, 0.975], [4, 0, 0.975]]);
    cleanup();

    useViewerStore.getState().startCommand('railing.place');
    click(0, 0);
    move(0, 5);
    type(RAILING_PLACE, 'length', 2);
    bar = render(<CommandBarContent tier={0} />);
    finish = [...bar.querySelectorAll('button')].find((b) => b.textContent === 'Finish') as HTMLButtonElement;
    assert.equal(finish.disabled, false, 'a typed length is an end');
    act(() => { finish.click(); });
    assert.deepEqual(railPath(created('IFCRAILING')[1]).map((p) => p.map((v) => round(v))), [[0, 0, 0.975], [0, 2, 0.975]]);
  });

  it('Enter after typing an out-of-range Length does not commit the previous locked Length, while blur redraws it', () => {
    useViewerStore.getState().startCommand('railing.place');
    click(0, 0);
    move(4, 0);
    type(RAILING_PLACE, 'length', 2);
    const bar = render(<CommandFieldsBar />);
    const lengthField = bar.querySelector('[role="spinbutton"][aria-label="Length"]') as HTMLElement;
    assert.ok(lengthField, 'Length field is mounted');
    press(lengthField, 'Enter');
    const input = bar.querySelector('input[aria-label="Length"]') as HTMLInputElement;
    assert.ok(input, 'Length editor opens');
    typeInput(input, String(MAX_RAILING_SEGMENT + 1));
    press(input, 'Enter');

    assert.deepEqual(created('IFCRAILING'), [], 'Enter on a rejected Length must not commit the prior 2 m segment');
    assert.equal(gesture<RailingPlaceGesture>().length, 2, 'stored length lock stays at 2 m');
    const stillOpen = bar.querySelector('input[aria-label="Length"]') as HTMLInputElement | null;
    assert.ok(stillOpen, 'editor stays open after rejected Enter');
    assert.equal(stillOpen.value, String(MAX_RAILING_SEGMENT + 1));

    // Blur closes the editor and redraws the stored 2 m value without committing.
    blur(stillOpen);
    assert.equal(bar.querySelector('input[aria-label="Length"]'), null, 'blur closes the editor');
    assert.equal(bar.querySelector('[role="spinbutton"][aria-label="Length"]')?.getAttribute('aria-valuenow'), '2');
    assert.deepEqual(created('IFCRAILING'), []);

    // Typing a valid length and pressing Enter commits that typed length.
    press(bar.querySelector('[role="spinbutton"][aria-label="Length"]') as HTMLElement, 'Enter');
    const validInput = bar.querySelector('input[aria-label="Length"]') as HTMLInputElement;
    typeInput(validInput, '5');
    press(validInput, 'Enter');
    assert.equal(created('IFCRAILING').length, 1);
    assert.deepEqual(railPath(created('IFCRAILING')[0]).map((p) => p.map((v) => round(v))), [[0, 0, 0.975], [5, 0, 0.975]]);
    cleanup();
  });
});
