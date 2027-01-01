/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IfcError, open } from '../src/index.js';
import { fileOf } from '../src/model.js';
import { houseFile, houseText, houseWithShapes, ID } from './house.js';

const bytes = (text: string) => new TextEncoder().encode(text);
const data = { shapes: 'none' } as const;

afterEach(() => { vi.unstubAllGlobals(); });

describe('open: where a file can come from', () => {
  it('takes a File, bytes, a path and a file address, and names the model after the file', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'one-way-'));
    try {
      const path = join(folder, 'my house 100%.ifc');
      await writeFile(path, houseText());
      const address = pathToFileURL(path);
      const models = await Promise.all([open(houseFile(), data), open(bytes(houseText()), data), open(path, data), open(address, data), open(address.href, data)]);
      expect(models.map((model) => model.name)).toEqual(['house.ifc', 'model', 'my house 100%.ifc', 'my house 100%.ifc', 'my house 100%.ifc']);
      expect(new Set(models.map((model) => model.schema))).toEqual(new Set(['IFC4']));
    } finally {
      await rm(folder, { recursive: true });
    }
  });

  it('leaves what follows the file name in a web address out of the name', async () => {
    vi.stubGlobal('fetch', async () => new Response(houseText()));
    expect((await open('https://example.com/files/a%20house.ifc?key=1#top', data)).name).toBe('a house.ifc');
    expect((await open('https://example.com/100%.ifc', data)).name).toBe('100%.ifc');
  });

  it("says not-found with the cause when a path, an address or a Blob can't be read", async () => {
    await expect(open(fileURLToPath(new URL('./no-such-file.ifc', import.meta.url)))).rejects.toMatchObject({ name: 'IfcError', code: 'not-found' });
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    await expect(open('https://example.com/a.ifc')).rejects.toMatchObject({ code: 'not-found' });
    vi.stubGlobal('fetch', async () => { throw new TypeError('network'); });
    const error = await open('https://example.com/a.ifc').catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'not-found', cause: { message: 'network' } });
  });

  it('keeps nothing of the bytes it was given', async () => {
    const own = bytes(houseText());
    const model = await open(own, data);
    own.fill(0);
    const { store } = await fileOf(model).now();
    expect(store.source.decodeUtf8(0, 13)).toBe('ISO-10303-21;');
  });
});

describe('open: files it refuses', () => {
  const wrap = (records: string) => `${houseText().split('DATA;')[0]}DATA;\n${records}\nENDSEC;\nEND-ISO-10303-21;\n`;
  it.each([
    ['cut off in the middle', houseText().slice(0, 900), 'damaged'],
    ['empty', '', 'damaged'],
    ['without any record', wrap(''), 'damaged'],
    ['without one readable record', wrap('#1=garbage;'), 'damaged'],
    ['another kind of file', 'hello, this is a letter', 'wrong-file'],
  ])('%s', async (_what, text, code) => {
    await expect(open(bytes(text), data)).rejects.toMatchObject({ name: 'IfcError', code });
  });
});

describe('the end of a model', () => {
  it('cancelling gives an AbortError, whatever reason the caller gives, also while the file is still being read', async () => {
    const control = new AbortController();
    const slow = new File([houseText()], 'slow.ifc');
    slow.arrayBuffer = () => new Promise(() => {});
    const waiting = open(slow, { signal: control.signal });
    control.abort('my own reason');
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    await expect(open(houseFile(), { signal: control.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('a cancelled model answers every later call with AbortError', async () => {
    const control = new AbortController();
    const model = await open(houseFile(), { ...data, signal: control.signal });
    control.abort();
    await expect(model.list('IfcWall')).rejects.toMatchObject({ name: 'AbortError' });
    expect(() => fileOf(model)).toThrow(expect.objectContaining({ name: 'AbortError' }));
  });

  it('a closed model says so, also for a stream that was asked for before, and closing twice is fine', async () => {
    const model = await houseWithShapes();
    const parts = model.shapes()[Symbol.asyncIterator]();
    model.close();
    model.close();
    for (const call of [model.storeys(), parts.next()]) {
      const error = await call.then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(IfcError);
      expect(error).toMatchObject({ code: 'closed' });
    }
  });
});

it('a call with two models ends when either of them is closed', async () => {
  for (const closed of [0, 1]) {
    const two = [await houseWithShapes(), await houseWithShapes()];
    two[closed].close();
    await expect(two[0].compare(two[1])).rejects.toMatchObject({ code: 'closed' });
    await expect(two[0].clash('IfcWall', 'IfcWall', { other: two[1] })).rejects.toMatchObject({ code: 'closed' });
  }
});

it('the small house has the ids it says', async () => {
  const { ids } = await fileOf(await open(houseFile(), data)).now();
  expect(Object.values(ID).filter((id) => id !== ID.besideGround && ids.key(id) === undefined)).toEqual([]);
  expect(ids.key(ID.besideGround)).toBeUndefined();
});
