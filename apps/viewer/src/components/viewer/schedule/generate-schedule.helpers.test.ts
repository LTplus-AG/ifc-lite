/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MeshData } from '@ifc-lite/geometry';
import {
  DEFAULT_OPTIONS,
  generateScheduleFromSpatialHierarchy,
  resolveActiveDataStore,
} from './generate-schedule.js';

function makeStoreStub(
  entries: Map<number, { name: string; globalId: string; typeName: string }>,
): IfcDataStore {
  return {
    spatialHierarchy: undefined,
    entities: {
      getName: (id: number) => entries.get(id)?.name ?? '',
      getGlobalId: (id: number) => entries.get(id)?.globalId ?? '',
      getTypeName: (id: number) => entries.get(id)?.typeName ?? '',
    },
  } as unknown as IfcDataStore;
}

function makeSpanningMesh(
  expressId: number,
  minY: number,
  maxY: number,
  ifcType = 'IfcColumn',
): MeshData {
  return {
    expressId,
    ifcType,
    positions: new Float32Array([0, minY, 0, 1, minY, 0, 0, maxY, 1]),
    normals: new Float32Array(9),
    indices: new Uint32Array([0, 1, 2]),
    color: [1, 1, 1, 1],
  };
}

describe('resolveActiveDataStore', () => {
  const legacy = makeStoreStub(new Map());
  const modelA = makeStoreStub(new Map());
  const modelB = makeStoreStub(new Map());

  it('prefers explicit legacy store over activeModelId and federated map', () => {
    const models = new Map([
      ['a', { ifcDataStore: modelA }],
      ['b', { ifcDataStore: modelB }],
    ]);
    assert.strictEqual(resolveActiveDataStore(legacy, 'b', models), legacy);
  });

  it('resolves activeModelId when no legacy store is set', () => {
    const models = new Map([
      ['a', { ifcDataStore: modelA }],
      ['b', { ifcDataStore: modelB }],
    ]);
    assert.strictEqual(resolveActiveDataStore(null, 'b', models), modelB);
  });

  it('falls back to the sole loaded model when activeModelId is unset', () => {
    const models = new Map([['only', { ifcDataStore: modelA }]]);
    assert.strictEqual(resolveActiveDataStore(null, null, models), modelA);
  });

  it('returns null instead of guessing when multiple models exist without activeModelId', () => {
    const models = new Map([
      ['a', { ifcDataStore: modelA }],
      ['b', { ifcDataStore: modelB }],
    ]);
    assert.strictEqual(resolveActiveDataStore(null, null, models), null);
    assert.strictEqual(resolveActiveDataStore(null, 'missing', models), null);
  });
});

describe('IfcElement Z-slice containers and schedule helpers', () => {
  it('bins spanning vertical meshes by (minY + maxY) * 0.5 centroid and formats Z labels', () => {
    const store = makeStoreStub(
      new Map([
        [10, { name: 'Tower Column', globalId: 'COL-10', typeName: 'ColType-A' }],
        [11, { name: 'Roof Beam', globalId: 'BM-11', typeName: '' }],
      ]),
    );
    // Mesh 10 spans Y = [1.0, 7.0]: minY is in bin 0 (0-3m), maxY is in bin 2 (6-9m),
    // while centroid Y = 4.0 lands cleanly in bin 1 (+3 m – +6 m).
    // Mesh 11 spans Y = [7.5, 8.5]: centroid Y = 8.0 lands in bin 2 (+6 m – +9 m).
    const meshes = [
      makeSpanningMesh(10, 1.0, 7.0, 'IfcColumn'),
      makeSpanningMesh(11, 7.5, 8.5, 'IfcBeam'),
    ];

    const preview = generateScheduleFromSpatialHierarchy(
      store,
      {
        ...DEFAULT_OPTIONS,
        strategy: 'IfcElement',
        heightTolerance: 3,
        elementZSubgroup: 'type',
        order: 'top-down',
        startDate: '2024-05-01T08:00:00',
        daysPerGroup: 0.5,
        lagDays: 0.25,
      },
      { meshes, idOffset: 0 },
    );

    assert.strictEqual(preview.empty, false);
    assert.strictEqual(preview.groupCount, 2);
    assert.strictEqual(
      preview.extraction.workSchedules[0]?.description,
      'Generated from element Z slices (3 m bands, grouped by type)',
    );

    // Top-down order puts bin 2 first (fallback to ifcType when getTypeName is empty),
    // then bin 1 using the resolved type name.
    assert.deepStrictEqual(
      preview.extraction.tasks.map((t) => t.name),
      ['IfcBeam · +6\u00a0m – +9\u00a0m', 'ColType-A · +3\u00a0m – +6\u00a0m'],
    );
    assert.deepStrictEqual(preview.extraction.tasks[1]?.productExpressIds, [10]);
    assert.deepStrictEqual(preview.extraction.tasks[1]?.productGlobalIds, ['COL-10']);

    // Fractional day duration (0.5d = 12h) and lag (0.25d = 6h) stay byte-consistent.
    assert.strictEqual(preview.extraction.tasks[0]?.taskTime?.scheduleDuration, 'PT12H');
    assert.strictEqual(preview.extraction.tasks[0]?.taskTime?.scheduleStart, '2024-05-01T08:00:00');
    assert.strictEqual(preview.extraction.tasks[0]?.taskTime?.scheduleFinish, '2024-05-01T20:00:00');
    assert.strictEqual(preview.extraction.tasks[1]?.taskTime?.scheduleStart, '2024-05-02T02:00:00');
    assert.strictEqual(preview.extraction.sequences[0]?.timeLagDuration, 'PT6H');
    assert.strictEqual(preview.extraction.sequences[0]?.timeLagSeconds, 21_600);
  });

  it('subdivides Z slices by element Name when elementZSubgroup is name', () => {
    const store = makeStoreStub(
      new Map([
        [1, { name: 'North Wall', globalId: 'NW-1', typeName: '' }],
        [2, { name: 'South Wall', globalId: 'SW-2', typeName: '' }],
      ]),
    );
    const meshes = [
      makeSpanningMesh(1, 3.2, 5.8, 'IfcWall'),
      makeSpanningMesh(2, 3.4, 5.6, 'IfcWall'),
    ];
    const preview = generateScheduleFromSpatialHierarchy(
      store,
      {
        ...DEFAULT_OPTIONS,
        strategy: 'IfcElement',
        heightTolerance: 3,
        elementZSubgroup: 'name',
        startDate: '2024-05-01T08:00:00',
      },
      { meshes, idOffset: 0 },
    );

    assert.deepStrictEqual(
      preview.extraction.tasks.map((t) => t.name),
      ['North Wall · +3\u00a0m – +6\u00a0m', 'South Wall · +3\u00a0m – +6\u00a0m'],
    );
  });
});
