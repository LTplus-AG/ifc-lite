/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Every move asks which products stand below a placement; that must not read the whole file record by record (#15459). */

import { describe, expect, it, vi } from 'vitest';
import { compressSource, compressSourceInPlace, sourceBlockStats } from '@ifc-lite/parser';
import { parse, session } from '../__test__/storey-fixtures.oracle.js';
import { placementGraph } from './placement-graph.js';

const WALL = 50, STOREY = 40, SHELF = 80, WINDOWS = [100, 110, 120, 130, 140, 150];
/** Each opening `#n` stands on the wall, its window `#n+3` on the opening. */
const PARTS = WINDOWS.flatMap((id) => [id, id + 3]);

/** A wall with six windows on a storey, a shelf beside it, and `loops` face loops that no placement question needs. */
const model = (loops: number): string => `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('graph.ifc','2026-12-28T00:00:00',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#10),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);
#40=IFCBUILDINGSTOREY('3BXk9GCxj5V9eCELW6qKoB',$,'Level 1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#5);
#50=IFCWALL('3cUkl32yn9qRSPvBJVyWYp',$,'Wall',$,$,#51,$,$,.STANDARD.);
#51=IFCLOCALPLACEMENT(#41,#5);
${WINDOWS.map((id, i) => `#${id}=IFCOPENINGELEMENT('1cUkl32yn9qRSPvBJVyW${i}a',$,'Opening',$,$,#${id + 1},$,$,.OPENING.);
#${id + 1}=IFCLOCALPLACEMENT(#51,#5);
#${id + 2}=IFCRELVOIDSELEMENT('0cUkl32yn9qRSPvBJVyW${i}b',$,$,$,#50,#${id});
#${id + 3}=IFCWINDOW('0dUkl32yn9qRSPvBJVyW${i}c',$,'Window',$,$,#${id + 4},$,$,2.,1.,$,$,$);
#${id + 4}=IFCLOCALPLACEMENT(#${id + 1},#5);
#${id + 5}=IFCRELFILLSELEMENT('0eUkl32yn9qRSPvBJVyW${i}d',$,$,$,#${id},#${id + 3});`).join('\n')}
#80=IFCFURNISHINGELEMENT('2cUkl32yn9qRSPvBJVyWYo',$,'Shelf',$,$,#81,$,$);
#81=IFCLOCALPLACEMENT(#41,#5);
#90=IFCGROUP('7cUkl32yn9qRSPvBJVyWYc',$,'Group',$,$);
${Array.from({ length: loops }, (_, i) => `#${1000 + i}=IFCPOLYLOOP((#4,#4,#4));`).join('\n')}
ENDSEC;
END-ISO-10303-21;`;

const sorted = (ids: Iterable<number>) => [...ids].sort((a, b) => a - b);

describe('placementGraph (#15459)', () => {
  it('builds and reuses the cached reverse index on a large uncompressed file without repeated passes', async () => {
    const loops = 10_000;
    const { store, view } = session(await parse(model(loops)));
    expect(store.source.byteLength).toBeGreaterThan(256 * 1024);
    const first = vi.spyOn(store.source, 'slice');
    try {
      expect(sorted(placementGraph(store, view).dependents([WALL]))).toEqual(PARTS);
      const whole = first.mock.calls.filter(([start, end]) => end - start >= store.source.byteLength);
      expect(whole.length).toBe(0);
    } finally {
      first.mockRestore();
    }
    const reuse = vi.spyOn(store.source, 'slice');
    try {
      expect(sorted(placementGraph(store, view).dependents([STOREY]))).toEqual(sorted([WALL, SHELF, ...PARTS]));
      expect(sorted(placementGraph(store, view).dependents([SHELF]))).toEqual([]);
      expect(sorted(placementGraph(store, view).carriers(WINDOWS[0] + 3))).toEqual([STOREY, WALL, WINDOWS[0]]);
      // Only point reads for the queried placement/product rows; the 10,000 loops are never rescanned.
      expect(reuse.mock.calls.length).toBeLessThan(loops / 100);
    } finally {
      reuse.mockRestore();
    }
  });

  it('inflates only matching blocks on a compressed file', async () => {
    const { store, view } = session(await parse(model(1000)));
    const payload = compressSource(store.source.materialize(), 512);
    expect(payload.storedMask.length).toBeGreaterThanOrEqual(40);
    expect(compressSourceInPlace(store.source, payload)).toBe(true);
    expect(sorted(placementGraph(store, view).dependents([WALL]))).toEqual(PARTS);
    expect(sourceBlockStats(store.source)!.counters.inflates).toBeLessThanOrEqual(20);
  });

  it.each(['small', 'large', 'compressed'] as const)('finds the same products in a %s source, with a view, without one and after a class change', async (kind) => {
    const { store, view } = session(await parse(model(kind === 'small' ? 10 : 10_000)));
    if (kind === 'compressed') {
      expect(compressSourceInPlace(store.source, compressSource(store.source.materialize(), 4096))).toBe(true);
    }
    for (const graph of [placementGraph(store, null), placementGraph(store, view)]) {
      expect(sorted(graph.dependents([WALL]))).toEqual(PARTS);
      expect(sorted(graph.dependents([STOREY]))).toEqual(sorted([WALL, SHELF, ...PARTS]));
      expect(sorted(graph.dependents([SHELF]))).toEqual([]);
      expect(sorted(graph.carriers(WINDOWS[0] + 3))).toEqual([STOREY, WALL, WINDOWS[0]]);
    }
    view.setEntityType(90, 'IfcZone');
    expect(sorted(placementGraph(store, view).dependents([WALL]))).toEqual(PARTS);
  });
});
