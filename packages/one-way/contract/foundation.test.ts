/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readIds } from '../src/core/ids.js';
import { NotBuiltError } from '../src/errors.js';
import { IfcError, open, type Model } from '../src/index.js';
import { fileOf } from '../src/model.js';
import { houseFile, houseText, houseWithShapes, ID } from './house.js';

describe('open', () => {
  it('reads the data of a file', async () => {
    const model = await open(houseFile(), { shapes: 'none' });
    expect([model.name, model.schema]).toEqual(['house.ifc', 'IFC4']);
    const ids = await fileOf(model).ids;
    expect(ids.record(ID.wall)).toBe(20);
    expect(ids.id(20)).toBe(ID.wall);
    expect(ids.record('not there')).toBeUndefined();
  });

  it('throws an IfcError with a code for a damaged, an empty and a missing file', async () => {
    const half = houseText().slice(0, 900);
    await expect(open(new Blob([half]))).rejects.toMatchObject({ name: 'IfcError', code: 'damaged' });
    await expect(open(new Uint8Array())).rejects.toMatchObject({ code: 'damaged' });
    await expect(open(fileURLToPath(new URL('./no-such-file.ifc', import.meta.url)))).rejects.toMatchObject({ code: 'not-found' });
  });

  it('a cancelled model answers every later call with the reason', async () => {
    const control = new AbortController();
    const model = await open(houseFile(), { shapes: 'none', signal: control.signal });
    control.abort();
    await expect(model.list('IfcWall')).rejects.toMatchObject({ name: 'AbortError' });
    await expect(open(houseFile(), { signal: control.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('a closed model says so, and closing twice is fine', async () => {
    const model = await open(houseFile(), { shapes: 'none' });
    model.close();
    model.close();
    const error = await model.storeys().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IfcError);
    expect(error).toMatchObject({ code: 'closed' });
  });
});

it("a call that isn't built throws, it never gives an empty answer", async () => {
  const model = await houseWithShapes();
  const calls: Partial<Record<keyof Model, () => Promise<unknown>>> = {
    checkSchema: () => model.checkSchema(),
    compare: () => model.compare(model),
    clash: () => model.clash('IfcWall', 'IfcStair'),
    write: () => model.write('glb'),
  };
  for (const [name, call] of Object.entries(calls)) await expect(call(), name).rejects.toBeInstanceOf(NotBuiltError);
});

it('ids: the second of two equal ones gets a number, one without an id gets its record', () => {
  const own = new Map([[5, 'A'], [7, 'A'], [9, ''], [11, 'A'], [13, 'B']]);
  const { ids, notes } = readIds({ count: own.size, expressId: new Uint32Array(own.keys()), getGlobalId: (record) => own.get(record) ?? '' });
  expect([5, 7, 9, 11, 13].map((record) => ids.id(record))).toEqual(['A', 'A~2', '#9', 'A~3', 'B']);
  expect(ids.record('A~2')).toBe(7);
  expect(notes.map(({ code, ids: named }) => [code, named])).toEqual([['same-id', ['A~2', 'A~3']], ['not-read', ['#9']]]);
});
