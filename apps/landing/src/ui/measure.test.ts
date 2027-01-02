/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measure, type Engine } from './measure.ts';

/** An engine that keeps count of what it gave out and got back. */
function engine({ failsAt = '', elements = 2 } = {}) {
  const freed: string[] = [];
  const asked: number[] = [];
  const at = (step: string): void => { if (step === failsAt) throw new Error(step); };
  const mesh = (expressId: number) => ({
    expressId,
    get indices() { at('mesh'); return new Uint32Array(6); },
    free: () => void freed.push('mesh'),
  });
  const api: Engine = {
    scanEntitiesFastBytes: () => [1, 2, 3],
    buildPrePassOnce: () => { at('pre'); return { jobs: new Uint32Array(elements * 3) }; },
    processGeometryBatch: (_bytes, jobs) => {
      at('batch');
      asked.push(jobs.length / 3);
      return { length: 2, takeMesh: (i: number) => mesh(i % 2), free: () => void freed.push('batch') };
    },
    clearPrePassCache: () => void freed.push('cache'),
  };
  return { api, freed, asked };
}

test('counts entities, triangles and elements, and frees everything', () => {
  const { api, freed } = engine();
  const { entities, triangles, elements, bytes } = measure(api, new Uint8Array(9), 'a.ifc');
  assert.deepEqual({ entities, triangles, elements, bytes }, { entities: 3, triangles: 4, elements: 2, bytes: 9 });
  assert.deepEqual(freed, ['mesh', 'mesh', 'batch', 'cache']);
});

test('frees what the engine gave out when a step fails', () => {
  for (const [failsAt, expected] of [['pre', ['cache']], ['batch', ['cache']], ['mesh', ['mesh', 'batch', 'cache']]] as const) {
    const { api, freed } = engine({ failsAt });
    assert.throws(() => measure(api, new Uint8Array(9), 'a.ifc'), new RegExp(failsAt));
    assert.deepEqual(freed, expected);
  }
});

test('a large file is made in parts, with a sign of life after each', () => {
  const { api, asked, freed } = engine({ elements: 1200 });
  let signs = 0;
  const { triangles } = measure(api, new Uint8Array(9), 'a.ifc', () => { signs += 1; });
  assert.deepEqual(asked, [500, 500, 200]);
  assert.equal(signs, 5, 'read, prepared, and three parts');
  assert.equal(triangles, 12);
  assert.equal(freed.filter((what) => what === 'batch').length, 3);
});

test('each project of a merged file is made in its own units (#14634)', () => {
  const { api, freed } = engine();
  const asked: unknown[] = [];
  const merged: Engine = {
    ...api,
    buildPrePassOnce: () => ({
      jobs: Uint32Array.from([7, 0, 1, 8, 1, 2, 9, 2, 3]), unitScale: 0.001, planeAngleToRadians: 1,
      projectUnits: {
        jobIds: Uint32Array.of(8), jobClasses: Uint32Array.of(1),
        lengthScales: Float64Array.of(0.001, 1), planeAngles: Float64Array.of(1, 0.5),
      },
    }),
    processGeometryBatch: (...args) => {
      asked.push([Array.from(args[1]).filter((_, i) => i % 3 === 0), args[2], args[12]]);
      return api.processGeometryBatch(...args);
    },
  };
  let signs = 0;
  measure(merged, new Uint8Array(9), 'a.ifc', () => { signs += 1; });
  assert.deepEqual(asked, [[[7, 9], 0.001, 1], [[8], 1, 0.5]]);
  assert.equal(signs, 3, 'read, prepared, and one part');
  assert.equal(freed.filter((what) => what === 'batch').length, 2);
});
