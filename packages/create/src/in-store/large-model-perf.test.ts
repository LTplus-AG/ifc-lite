/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import {
  IfcCreator,
  applyStylesInStore,
  detectEnclosedAreas,
  type AutoSpaceSegment,
} from '../index.js';

/** Build an NxN grid of rooms (each cell 2m x 2m = 4 m^2) using continuous outer + interior walls. */
function makeRoomGrid(cols: number, rows: number, cellSize = 2): AutoSpaceSegment[] {
  const segs: AutoSpaceSegment[] = [];
  // Horizontal walls (with interior T-junction partitions per row).
  for (let r = 0; r <= rows; r++) {
    const y = r * cellSize;
    segs.push({ a: [0, y], b: [cols * cellSize, y] });
  }
  // Vertical partition segments per cell row (each creates T-junctions on horizontal walls).
  for (let c = 0; c <= cols; c++) {
    const x = c * cellSize;
    for (let r = 0; r < rows; r++) {
      segs.push({ a: [x, r * cellSize], b: [x, (r + 1) * cellSize] });
    }
  }
  return segs;
}

function makeStyleModel(wallCount: number): string {
  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('perf.ifc','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
    '#5=IFCCARTESIANPOINT((0.,0.,0.));',
    '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
    "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
    '#9=IFCUNITASSIGNMENT((#91));',
    '#91=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
    '#20=IFCLOCALPLACEMENT($,#6);',
  ];
  for (let i = 0; i < wallCount; i++) {
    const base = 100 + i * 4;
    const guid = `guid${String(i).padStart(18, '0')}`;
    lines.push(`#${base}=IFCWALL('${guid}',$,'Wall${i}',$,$,#20,#${base + 1},$,.STANDARD.);`);
    lines.push(`#${base + 1}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${base + 2}));`);
    lines.push(`#${base + 2}=IFCSHAPEREPRESENTATION(#7,'Body','SweptSolid',(#${base + 3}));`);
    lines.push(`#${base + 3}=IFCEXTRUDEDAREASOLID($,$,$,1.);`);
  }
  lines.push('ENDSEC;', 'END-ISO-10303-21;');
  return lines.join('\n');
}

async function parseStep(content: string): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(
    new TextEncoder().encode(content).buffer as ArrayBuffer,
    { disableWorkerScan: true },
  );
}

describe('create large-model spatial detection, styling, and authoring performance', () => {
  it('detectEnclosedAreas spatially indexes corner snap, T-junctions, crossings, and half-edge linking', () => {
    // 10x10 room grid = 100 rooms, 121 segments with 180+ T-junctions.
    const segs = makeRoomGrid(10, 10, 2);

    const absSpy = vi.spyOn(Math, 'abs');
    const indexOfSpy = vi.spyOn(Array.prototype, 'indexOf');
    let spaces: ReturnType<typeof detectEnclosedAreas>;
    let absCalls: number;
    let indexOfCalls: number;
    try {
      spaces = detectEnclosedAreas(segs, { snapTolerance: 0.05, minArea: 0.5 });
      absCalls = absSpy.mock.calls.length;
      indexOfCalls = indexOfSpy.mock.calls.length;
    } finally {
      absSpy.mockRestore();
      indexOfSpy.mockRestore();
    }

    expect(spaces).toHaveLength(100);
    for (const room of spaces) {
      expect(room.area).toBeCloseTo(4, 5);
    }
    // Without spatial indexing, Stage 0 calls `lineIntersection` (and `Math.abs`)
    // 2 * 121 * 120 = 29,040 times before Stage 1b/2 even start.
    expect(absCalls).toBeLessThan(8000);
    // Direct half-edge linking avoids `fan.indexOf(e.twin)` per half-edge.
    expect(indexOfCalls).toBe(0);
  });

  it('detectEnclosedAreas terminates on extreme coordinates above MAX_SAFE_INTEGER', () => {
    const big = 2 ** 53;
    const segs: AutoSpaceSegment[] = [
      { a: [big, 0], b: [big, 1] },
      { a: [big, 1], b: [big, 2] },
      { a: [big, 2], b: [big, 3] },
    ];
    expect(detectEnclosedAreas(segs, { snapTolerance: 0.05, minArea: 0.5 })).toEqual([]);
  });

  it('detectEnclosedAreas preserves exact T-junction endpoint insertion order across splits', () => {
    // Counterexample where splitting segment 1 moves endpoint (5, 0.09) behind (5, -0.09),
    // so (5, -0.09) must split the top wall first (yielding 39.505 m^2, not 40.45 m^2).
    const segs: AutoSpaceSegment[] = [
      { a: [2, 1.59], b: [2, 2.59] },
      { a: [0, 2.59], b: [5, 0.09] },
      { a: [0, 0], b: [10, 0] },
      { a: [5, -0.09], b: [6, -0.09] },
      { a: [0, 0], b: [0, -4] },
      { a: [0, -4], b: [10, -4] },
      { a: [10, -4], b: [10, 0] },
    ];
    const spaces = detectEnclosedAreas(segs, { snapTolerance: 0.1, minArea: 0.5 });
    expect(spaces).toHaveLength(1);
    expect(spaces[0].area).toBeCloseTo(39.505, 5);
  });

  it('detectEnclosedAreas keeps T-junction heap pushes linear on a long wall with many perpendicular partitions', () => {
    // 351m wall with 350 evenly spaced 0.1m partitions triggers >256-cell full dirty-set
    // fallbacks while splitting; an indexed heap must not accumulate O(N^2) duplicate entries.
    const partitions = 350;
    const segs: AutoSpaceSegment[] = [
      { a: [0, 0], b: [partitions + 1, 0] },
      { a: [0, 0], b: [0, -2] },
      { a: [0, -2], b: [2, -2] },
      { a: [2, -2], b: [2, 0] },
    ];
    for (let x = 1; x <= partitions; x++) {
      segs.push({ a: [x, 0], b: [x, 0.1] });
    }

    const pushSpy = vi.spyOn(Array.prototype, 'push');
    let spaces: ReturnType<typeof detectEnclosedAreas>;
    let pushCalls: number;
    try {
      spaces = detectEnclosedAreas(segs, { snapTolerance: 0.05, minArea: 0.5 });
      pushCalls = pushSpy.mock.calls.length;
    } finally {
      pushSpy.mockRestore();
    }

    expect(spaces).toHaveLength(1);
    expect(spaces[0].area).toBeCloseTo(4, 5);
    // Duplicate heap pushes on dirty vertices accumulate >100,000 push calls; indexed heap stays linear (<20,000).
    expect(pushCalls).toBeLessThan(20_000);
  });

  it('detectEnclosedAreas preserves squared-tolerance parity for negative snapTolerance', () => {
    const segs: AutoSpaceSegment[] = [
      { a: [-0.1, 8.0], b: [8.1, 8.0] },
      { a: [8.0, 7.9], b: [8.0, -0.1] },
      { a: [8.1, 0.0], b: [-0.1, 0.0] },
      { a: [0.0, 8.1], b: [0.0, 0.1] },
    ];
    const spaces = detectEnclosedAreas(segs, { snapTolerance: -0.25, minArea: 0.5 });
    expect(spaces).toHaveLength(1);
    expect(spaces[0].area).toBeCloseTo(64, 5);
  });

  it('detectEnclosedAreas preserves offset corner snapping and corridor multi-T-junction splitting', () => {
    // A 12m x 4m corridor divided into 4 rooms of 3m x 4m = 12 m^2 with short internal axes (0.04m gaps).
    const segs: AutoSpaceSegment[] = [
      { a: [0, 0], b: [12, 0] },
      { a: [12, 0], b: [12, 4] },
      { a: [12, 4], b: [0, 4] },
      { a: [0, 4], b: [0, 0] },
      { a: [3, 0.04], b: [3, 3.96] },
      { a: [6, 0.04], b: [6, 3.96] },
      { a: [9, 0.04], b: [9, 3.96] },
    ];
    const spaces = detectEnclosedAreas(segs, { snapTolerance: 0.08, minArea: 0.5 });
    expect(spaces).toHaveLength(4);
    for (const room of spaces) {
      expect(room.area).toBeCloseTo(12, 2);
    }
  });

  it('applyStylesInStore checks liveness without scanning getNewEntities or exposing overlay entities', async () => {
    const wallCount = 30;
    const store = await parseStep(makeStyleModel(wallCount));
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    // Pre-populate unrelated overlay-created entities to ensure styling never scans/exposes them.
    for (let i = 0; i < 60; i++) {
      editor.addEntity('IfcBuildingElementProxy', [`proxy-${i}`, null, `Proxy ${i}`]);
    }
    expect(view.getReferenceLookupSize()).toBe(0);

    const wallIds = Array.from({ length: wallCount }, (_, i) => 100 + i * 4);
    const getNewEntitiesSpy = vi.spyOn(editor, 'getNewEntities');
    let results: ReturnType<typeof applyStylesInStore>;
    let getNewEntitiesCalls: number;
    try {
      results = applyStylesInStore(editor, store, [
        { products: wallIds.slice(0, 15), color: { red: 0.8, green: 0.2, blue: 0.2 }, name: 'Red' },
        { products: wallIds.slice(10, 30), color: { red: 0.2, green: 0.4, blue: 0.8 }, name: 'Blue' },
      ]);
      getNewEntitiesCalls = getNewEntitiesSpy.mock.calls.length;
    } finally {
      getNewEntitiesSpy.mockRestore();
    }

    expect(results).toHaveLength(2);
    // Batch 1 styled 15 walls, 5 of which were replaced by Batch 2.
    expect(results[0].styledItemIds).toHaveLength(10);
    expect(results[1].styledItemIds).toHaveLength(20);
    expect(results[1].replacedStyledItemIds).toHaveLength(5);
    expect(getNewEntitiesCalls).toBe(0);
    expect(view.getReferenceLookupSize()).toBe(0);
  });

  it('IfcCreator builds large storey models with cached emitter contexts and exact spatial containment', () => {
    const creator = new IfcCreator({ Name: 'PerfProj', Schema: 'IFC4', Timestamp: 1_700_000_000_000 });
    const storey = creator.addIfcBuildingStorey({ Name: 'L0', Elevation: 0 });
    const wallIds: number[] = [];
    for (let i = 0; i < 80; i++) {
      const id = creator.addIfcWall(storey, {
        Name: `W-${i}`,
        Start: [i * 2, 0, 0],
        End: [i * 2 + 1.5, 0, 0],
        Thickness: 0.2,
        Height: 3,
      });
      wallIds.push(id);
      creator.addIfcPropertySet(id, {
        Name: 'Pset_WallCommon',
        Properties: [{ Name: 'IsExternal', NominalValue: true }],
      });
    }
    const { content, entities } = creator.toIfc();
    expect(entities.filter((e) => e.type === 'IfcWall')).toHaveLength(80);
    expect(content).toContain(`IFCRELCONTAINEDINSPATIALSTRUCTURE(`);
    expect(content).toContain(`#${wallIds[0]},`);
    expect(content).toContain(`#${wallIds[79]})`);
  });
});
