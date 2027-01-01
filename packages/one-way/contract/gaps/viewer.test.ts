/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect } from 'vitest';
import type { View } from '../../src/bcf.js';
import { makeViewer } from '../../src/viewer/open-viewer.js';
import { houseWithShapes, ID } from '../house.js';
import { ListStage } from '../list-stage.js';
import { openGap } from '../open-gap.js';

const GREY = '#cccccc';
const view = (ids: string[], camera: View['camera'] = null): View => ({ camera, ids, image: null });

openGap('2: a second file chosen while the first is still being drawn: only the second one is in the picture', async () => {
  const stage = new ListStage();
  const viewer = makeViewer(stage);
  let release = (): void => {};
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const first = new AbortController();
  const adding = viewer.add(await houseWithShapes({ signal: first.signal, hold, name: 'first.ifc' }));
  const outcome = adding.then(() => 'drawn', (error: unknown) => (error as Error).name);
  first.abort();
  const second = await viewer.add(await houseWithShapes({ name: 'second.ifc' }));
  release();
  expect(await outcome).toBe('AbortError');
  expect(second.model?.name).toBe('second.ifc');
  expect(stage.ids()).toEqual([ID.wall, ID.wallBroken, ID.wallPlain, ID.flightA, ID.flightB].sort());
});

openGap("3: the marks of one BCF view are gone with the next view, and with 'all'", async () => {
  const stage = new ListStage();
  const viewer = makeViewer(stage);
  await viewer.add(await houseWithShapes());
  await viewer.go(view([ID.wall]));
  expect(stage.colors()[ID.wall]).not.toBe(GREY);
  await viewer.go(view([ID.wallPlain]));
  expect(stage.colors()[ID.wall]).toBe(GREY);
  expect(stage.colors()[ID.wallPlain]).not.toBe(GREY);
  await viewer.go('all');
  expect(new Set(Object.values(stage.colors()))).toEqual(new Set([GREY]));
});

openGap("5: a colour for a storey reaches everything in it, a piece keeps its own, and 'all' replaces everything", async () => {
  const stage = new ListStage();
  const shown = await makeViewer(stage).add(await houseWithShapes());
  shown.style([ID.flightA], { color: '#0000ff' });
  shown.style([ID.ground], { color: '#ff0000' });
  expect(stage.colors()).toEqual({ [ID.wall]: '#ff0000', [ID.wallBroken]: '#ff0000', [ID.wallPlain]: GREY, [ID.flightA]: '#0000ff', [ID.flightB]: '#ff0000' });
  shown.style('all', { color: '#00ff00' });
  expect(new Set(Object.values(stage.colors()))).toEqual(new Set(['#00ff00']));
  shown.style('all', null);
  expect(new Set(Object.values(stage.colors()))).toEqual(new Set([GREY]));
});

openGap('7: a click says whether it found a corner or an edge', async () => {
  const stage = new ListStage();
  const viewer = makeViewer(stage);
  await viewer.add(await houseWithShapes());
  for (const snapped of ['corner', 'edge', null] as const) {
    stage.nextHit = { handle: stage.handle(ID.wall), point: { x: 20, y: 0, height: 0 }, snapped };
    expect(await viewer.pick({ clientX: 1, clientY: 1 }, { snap: true })).toMatchObject({ id: ID.wall, snapped });
  }
});

openGap('8b: a view without a camera and without elements shows everything and says so', async () => {
  const stage = new ListStage();
  const viewer = makeViewer(stage);
  await viewer.add(await houseWithShapes());
  const { problems } = await viewer.go(view([]));
  expect(problems).toHaveLength(1);
  expect(stage.ids()).toHaveLength(5);
});
