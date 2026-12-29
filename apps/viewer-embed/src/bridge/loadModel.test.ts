/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14917: the answer to a load is about the file of that load, whichever model is active when it returns. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FederatedModel } from '@/store/types.js';
import { loadPrimaryModel } from './loadModel.js';

const store = vi.hoisted(() => ({ models: new Map<string, unknown>() }));
vi.mock('@/store/index.js', () => ({ useViewerStore: { getState: () => store } }));

type LoadFile = Parameters<typeof loadPrimaryModel>[0];

const model = (entities: number, totalTriangles: number, totalVertices: number) =>
  ({ ifcDataStore: { entities: { count: entities } }, geometryResult: { totalTriangles, totalVertices } }) as unknown as FederatedModel;
const FIGURES: Record<string, [number, number, number]> = { 'a.ifc': [19, 12, 24], 'b.ifc': [23, 60, 120] };
const show = (...models: [string, FederatedModel][]) => { store.models = new Map(models); };

/** Like the viewer's loader: a new load removes the model of the one before, and that one returns without an error. */
function viewer() {
  const finish = new Map<string, () => void>();
  let newest: string | undefined;
  const loadFile: LoadFile = async (file, target) => {
    const id = target!.modelId!;
    newest = id;
    show([id, model(0, 0, 0)]);
    await new Promise<void>((done) => finish.set(file.name, done));
    if (newest === id) show([id, model(...FIGURES[file.name]!)]);
  };
  return { load: (name: string) => loadPrimaryModel(loadFile, new File([], name)), finish: (name: string) => finish.get(name)!() };
}

afterEach(() => show());

describe('loadPrimaryModel', () => {
  it('gives the figures of the file', async () => {
    const { load, finish } = viewer();
    const a = load('a.ifc');
    finish('a.ifc');
    await expect(a).resolves.toEqual({ entities: 19, triangles: 12, vertices: 24 });
  });

  for (const order of [['a.ifc', 'b.ifc'], ['b.ifc', 'a.ifc']]) {
    it(`rejects a load that a newer one replaced (${order[0]} ends first)`, async () => {
      const { load, finish } = viewer();
      const a = expect(load('a.ifc')).rejects.toThrow('"a.ifc" was not loaded');
      const b = load('b.ifc');
      for (const name of order) finish(name);
      await a;
      await expect(b).resolves.toEqual({ entities: 23, triangles: 60, vertices: 120 });
    });
  }

  it('rejects with the reason when the file left no model', async () => {
    const loadFile: LoadFile = async (_file, _target, options) => { options?.onLoadError?.('Not an IFC file'); };
    await expect(loadPrimaryModel(loadFile, new File([], 'x'))).rejects.toThrow('Not an IFC file');
  });
});
