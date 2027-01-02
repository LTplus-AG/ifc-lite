/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect } from 'vitest';
import type { View } from '../../src/bcf.js';
import { makeViewer } from '../../src/viewer/open-viewer.js';
import { houseWithShapes, ID, SHAPED_IDS } from '../house.js';
import { ListStage } from '../list-stage.js';
import { openGap } from '../open-gap.js';

const GREY = '#cccccc';
const view = (ids: string[], camera: View['camera'] = null): View => ({ camera, ids, image: null });
/** The whole picture in one colour, but for the ones named. */
const all = (color: string, others: Record<string, string> = {}) => ({ ...Object.fromEntries(SHAPED_IDS.map((id) => [id, color])), ...others });

function gate(): { open(): void; passed: Promise<void> } {
  let open = (): void => {};
  const passed = new Promise<void>((resolve) => { open = resolve; });
  return { open, passed };
}

openGap('2: a second file chosen while the first is still being drawn: only the second one is in the picture', 'createViewer', async () => {
  const stage = new ListStage();
  const viewer = makeViewer(stage);
  const first = new AbortController();
  const twoAreOut = gate();
  const goOn = gate();
  const adding = viewer.add(await houseWithShapes({
    name: 'first.ifc', signal: first.signal,
    async beforePart(out) {
      if (out !== 2) return;
      twoAreOut.open();
      await goOn.passed;
    },
  })).then(() => 'drawn', (error: unknown) => (error as Error).name);
  await twoAreOut.passed;
  const ofFirst = [...stage.drawn.keys()];
  expect(ofFirst.length).toBeGreaterThan(0);
  first.abort();
  const second = await viewer.add(await houseWithShapes({ name: 'second.ifc' }));
  goOn.open();
  expect(await adding).toBe('AbortError');
  expect(second.model?.name).toBe('second.ifc');
  expect(stage.ids()).toEqual(SHAPED_IDS);
  expect(ofFirst.filter((handle) => stage.drawn.has(handle))).toEqual([]);
});

openGap("3: the marks of one BCF view are gone with the next view, and with 'all'", 'createViewer', async () => {
  const stage = new ListStage();
  const viewer = makeViewer(stage);
  await viewer.add(await houseWithShapes());
  await viewer.go(view([ID.wall]));
  const mark = stage.colors()[ID.wall];
  expect(mark).not.toBe(GREY);
  expect(stage.colors()).toEqual(all(GREY, { [ID.wall]: mark }));
  await viewer.go(view([ID.wallPlain]));
  expect(stage.colors()).toEqual(all(GREY, { [ID.wallPlain]: mark }));
  await viewer.go('all');
  expect(stage.colors()).toEqual(all(GREY));
});

openGap("5: a colour for a storey reaches everything in it, a piece keeps its own, and 'all' replaces everything", 'createViewer', async () => {
  const stage = new ListStage();
  const shown = await makeViewer(stage).add(await houseWithShapes());
  shown.style([ID.flightA], { color: '#0000ff' });
  shown.style([ID.ground], { color: '#ff0000' });
  expect(stage.colors()).toEqual(all('#ff0000', { [ID.wallPlain]: GREY, [ID.flightA]: '#0000ff' }));
  shown.style('all', { color: '#00ff00' });
  expect(stage.colors()).toEqual(all('#00ff00'));
  shown.style('all', null);
  expect(stage.colors()).toEqual(all(GREY));
});

// Whether a spot really is a corner is decided by the real stage; that test belongs to it. Here: nothing is lost or made up on the way.
openGap('7: a click says whether it found a corner or an edge', 'createViewer', async () => {
  const stage = new ListStage();
  const viewer = makeViewer(stage);
  await viewer.add(await houseWithShapes());
  const at = { clientX: 1, clientY: 1 };
  for (const snapped of ['corner', 'edge', null] as const) {
    stage.under = { handle: stage.handle(ID.wall), point: { x: 20, y: 0, height: 0 }, snapped };
    expect(await viewer.pick(at, { snap: true })).toMatchObject({ id: ID.wall, point: { x: 20, y: 0, height: 0 }, snapped });
    expect(await viewer.pick(at)).toMatchObject({ id: ID.wall, snapped: null });
  }
});

openGap('8b: a view without a camera and without elements shows everything and says so', 'createViewer', async () => {
  const stage = new ListStage();
  const viewer = makeViewer(stage);
  await viewer.add(await houseWithShapes());
  await viewer.go(view([ID.wall]));
  await viewer.go({ from: { x: 1, y: 1, height: 1 }, to: { x: 0, y: 0, height: 0 }, scale: null });
  expect(stage.fitted).toBeNull();
  const { problems } = await viewer.go(view([]));
  expect(problems.map(({ code, ids }) => [code, ids])).toEqual([['unclear', []]]);
  expect(stage.fitted).toEqual(SHAPED_IDS);
  expect(stage.colors()).toEqual(all(GREY));
});
