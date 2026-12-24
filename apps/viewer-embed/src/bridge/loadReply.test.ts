/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14917: the answer to a load is about the file of that load, whichever model is active when it returns. */
import { describe, expect, it } from 'vitest';
import type { FederatedModel } from '@/store/types.js';
import { loadAndCount } from './loadReply.js';

type LoadFile = Parameters<typeof loadAndCount>[0];

const model = (entities: number, totalTriangles: number, totalVertices: number) =>
  ({ ifcDataStore: { entities: { count: entities } }, geometryResult: { totalTriangles, totalVertices } }) as unknown as FederatedModel;
const FIGURES: Record<string, [number, number, number]> = { 'a.ifc': [19, 12, 24], 'b.ifc': [23, 60, 120] };

/** Like the viewer's loader: a new load removes the model of the one before, and that one returns without an error. */
function viewer() {
  const state = { models: new Map<string, FederatedModel>() };
  const finish = new Map<string, () => void>();
  let newest: string | undefined;
  const loadFile: LoadFile = async (file, target) => {
    const id = target!.modelId!;
    newest = id;
    state.models = new Map([[id, model(0, 0, 0)]]);
    await new Promise<void>((done) => finish.set(file.name, done));
    if (newest === id) state.models = new Map([[id, model(...FIGURES[file.name]!)]]);
  };
  return { load: (name: string) => loadAndCount(loadFile, () => state, new File([], name)), finish: (name: string) => finish.get(name)!() };
}

describe('loadAndCount', () => {
  it('gives the figures of the file', async () => {
    const { load, finish } = viewer();
    const a = load('a.ifc');
    finish('a.ifc');
    await expect(a).resolves.toEqual({ entities: 19, triangles: 12, vertices: 24 });
  });

  for (const order of [['a.ifc', 'b.ifc'], ['b.ifc', 'a.ifc']]) {
    it(`rejects a load that a newer one replaced (${order[0]} ends first)`, async () => {
      const { load, finish } = viewer();
      const a = expect(load('a.ifc')).rejects.toThrow('replaced by a newer one');
      const b = load('b.ifc');
      for (const name of order) finish(name);
      await a;
      await expect(b).resolves.toEqual({ entities: 23, triangles: 60, vertices: 120 });
    });
  }

  it('rejects with the reason when the file left no model', async () => {
    const loadFile: LoadFile = async (_file, _target, options) => { options?.onLoadError?.('Not an IFC file'); };
    await expect(loadAndCount(loadFile, () => ({ models: new Map() }), new File([], 'x'))).rejects.toThrow('Not an IFC file');
  });
});
