/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ownership check before the first move of a session reads only records
 * that can hold a placement (#15459), and still finds every one of them (#15403).
 */

import { describe, expect, it, vi } from 'vitest';
import { StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import {
  compressSource,
  compressSourceInPlace,
  sourceBlockStats,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { parse, session, type Session } from '../__test__/storey-fixtures.oracle.js';
import { ensureOwnedRecord, resolvePlacementChain, translateProduct } from './placement-core.js';
import { rotateProductYaw } from './placement-rotate.js';

const WALL = 50, OPENING = 60, DOOR = 70, SHELF = 80, NEIGHBOUR = 90;

/** A wall with an opening and a door, a shelf and a second wall, each on its own placement records. `extra` adds records. */
const model = (extra = '', schema = 'IFC4'): string => `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('move.ifc','2026-12-27T00:00:00',(''),(''),'','','');FILE_SCHEMA(('${schema}'));ENDSEC;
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
#51=IFCLOCALPLACEMENT(#41,#52);
#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);
#53=IFCCARTESIANPOINT((2.,1.,0.));
#54=IFCDIRECTION((0.,0.,1.));
#55=IFCDIRECTION((1.,0.,0.));
#60=IFCOPENINGELEMENT('1cUkl32yn9qRSPvBJVyWYq',$,'Opening',$,$,#61,$,$,.OPENING.);
#61=IFCLOCALPLACEMENT(#51,#62);
#62=IFCAXIS2PLACEMENT3D(#63,$,$);
#63=IFCCARTESIANPOINT((1.,0.,0.));
#64=IFCRELVOIDSELEMENT('0cUkl32yn9qRSPvBJVyWYr',$,$,$,#50,#60);
#70=IFCDOOR('0dUkl32yn9qRSPvBJVyWYs',$,'Door',$,$,#71,$,$,2.,1.,$,$,$);
#71=IFCLOCALPLACEMENT(#61,#72);
#72=IFCAXIS2PLACEMENT3D(#73,$,$);
#73=IFCCARTESIANPOINT((0.,0.,0.5));
#74=IFCRELFILLSELEMENT('0eUkl32yn9qRSPvBJVyWYt',$,$,$,#60,#70);
#80=IFCFURNISHINGELEMENT('2cUkl32yn9qRSPvBJVyWYo',$,'Shelf',$,$,#81,$,$);
#81=IFCLOCALPLACEMENT(#41,#82);
#82=IFCAXIS2PLACEMENT3D(#83,$,$);
#83=IFCCARTESIANPOINT((5.,5.,0.));
#90=IFCWALL('1aUkl32yn9qRSPvBJVyWYq',$,'Neighbour',$,$,#91,$,$,.STANDARD.);
#91=IFCLOCALPLACEMENT(#41,#92);
#92=IFCAXIS2PLACEMENT3D(#93,$,$);
#93=IFCCARTESIANPOINT((0.,9.,0.));
${extra}
ENDSEC;
END-ISO-10303-21;`;

/** Records no placement question needs: they make up most of a real file. */
const BULK = Array.from({ length: 40 }, (_, i) => {
  const id = 1000 + i * 10;
  return `#${id}=IFCPROPERTYSINGLEVALUE('P${i}',$,IFCLABEL('#53'),$);
#${id + 1}=IFCQUANTITYLENGTH('L${i}',$,$,1.,$);
#${id + 2}=IFCPROPERTYSET('0pUkl32yn9qRSPvBJV${String(i).padStart(4, '0')}',$,'Set${i}',$,(#${id}));
#${id + 3}=IFCRELDEFINESBYPROPERTIES('0rUkl32yn9qRSPvBJV${String(i).padStart(4, '0')}',$,$,$,(#50),#${id + 2});
#${id + 4}=IFCMATERIAL('M${i}',$,$);`;
}).join('\n');

/** Classes of the records whose bytes a reference scan asked for since `run` started. */
function scannedBy(store: IfcDataStore, run: () => void): Set<string> {
  const reads = vi.spyOn(store.source, 'slice');
  try {
    run();
    const starts = new Set(reads.mock.calls.map(([start]) => start));
    const classes = new Set<string>();
    for (const [, record] of store.entityIndex.byId) if (starts.has(record.byteOffset)) classes.add(record.type.toUpperCase());
    return classes;
  } finally {
    reads.mockRestore();
  }
}

const move = (s: Session, id: number, delta: [number, number, number] = [1, 0, 0]) => {
  const result = translateProduct(s.store, s.view, s.editor, id, delta);
  expect(result.ok, result.ok ? '' : result.reason).toBe(true);
  return result.ok ? result : null;
};
const pointOf = (s: Session, id: number) => resolvePlacementChain(s.store, s.view, s.editor, id)!;
const sorted = (ids: readonly number[] | undefined) => [...(ids ?? [])].sort((a, b) => a - b);

const UNRELATED = ['IFCPROPERTYSINGLEVALUE', 'IFCQUANTITYLENGTH', 'IFCPROPERTYSET', 'IFCRELDEFINESBYPROPERTIES', 'IFCMATERIAL',
  'IFCSIUNIT', 'IFCUNITASSIGNMENT'];
const expectNoFullScan = (classes: ReadonlySet<string>) => {
  expect([...classes]).toContain('IFCLOCALPLACEMENT');
  for (const unrelated of UNRELATED) expect([...classes]).not.toContain(unrelated);
};

describe('the first move of an element (#15459)', () => {
  it('scans only possible placement holders, and the next move and the next element scan nothing', async () => {
    const s = session(await parse(model(BULK)));
    expectNoFullScan(scannedBy(s.store, () => { expect(sorted(move(s, WALL)?.carried)).toEqual([OPENING, DOOR]); }));
    expect(scannedBy(s.store, () => { move(s, WALL, [0, 2, 0]); })).toEqual(new Set());
    expect(scannedBy(s.store, () => { move(s, SHELF); })).toEqual(new Set());
    expect(pointOf(s, WALL).coordinates).toEqual([3, 3, 0]);
    expect(s.view.getNewEntities()).toHaveLength(0);
  });

  it('holds for a non-wall move and for a rotation on a fresh store', async () => {
    const shelf = session(await parse(model(BULK)));
    expectNoFullScan(scannedBy(shelf.store, () => { move(shelf, SHELF); }));
    expect(pointOf(shelf, SHELF).coordinates).toEqual([6, 5, 0]);

    const turned = session(await parse(model(BULK)));
    expectNoFullScan(scannedBy(turned.store, () => {
      expect(rotateProductYaw(turned.store, turned.view, turned.editor, WALL, Math.PI / 2).ok).toBe(true);
    }));
  });

  it('answers for parts that stand on a linear and a grid placement in the same scan', async () => {
    const s = session(await parse(model(`${BULK}
#95=IFCAXIS2PLACEMENTLINEAR(#4,$,$);
#96=IFCLINEARPLACEMENT(#51,#95,$);
#97=IFCSIGNAL('7aUkl32yn9qRSPvBJVyWYa',$,'Signal',$,$,#96,$,$,$);
#98=IFCVIRTUALGRIDINTERSECTION((#4,#4),(0.,0.,0.));
#99=IFCGRIDPLACEMENT(#51,#98,$);
#100=IFCCOLUMN('7bUkl32yn9qRSPvBJVyWYb',$,'Grid column',$,$,#99,$,$,.COLUMN.);`, 'IFC4X3')));
    expectNoFullScan(scannedBy(s.store, () => { expect(sorted(move(s, WALL)?.carried)).toEqual([OPENING, DOOR, 97, 100]); }));
  });

  it('copies a record outside the placement chain although no schema lets its other holder name it', async () => {
    const s = session(await parse(model(`${BULK}
#94=IFCGROUP('7cUkl32yn9qRSPvBJVyWYc',$,'Group',$,$);
#95=IFCSHAPEREPRESENTATION(#10,'Reference','Point',(#4));
#96=IFCSHAPEASPECT((#95),'Core',$,.T.,$);
#97=IFCRELASSIGNSTOGROUP('7aUkl32yn9qRSPvBJVyWYa',$,$,$,(#96),$,#94);
#98=IFCRELASSIGNSTOGROUP('7bUkl32yn9qRSPvBJVyWYb',$,$,$,(#96),$,#94);`)));
    // The placement scan runs first: its answers must not stand in for the complete ones.
    move(s, SHELF);
    const owned = ensureOwnedRecord(s.store, s.view, s.editor, 96, 97, 4);
    expect(owned.ok && owned.copied).toBe(true);
    expect(s.view.getPositionalMutationsForEntity(98)?.size ?? 0).toBe(0);
  });

  it('undoes to the file and exports the placement of the moved wall alone', async () => {
    const s = session(await parse(model(`${BULK}
#95=IFCAXIS2PLACEMENT3D(#53,$,$);
#96=IFCLOCALPLACEMENT(#41,#95);
#97=IFCBUILDINGELEMENTPROXY('7aUkl32yn9qRSPvBJVyWYa',$,'Same point',$,$,#96,$,$,$);`)));
    const before = s.text();
    recordCompoundMutation(s.view, (draft) => {
      const result = translateProduct(s.store, draft, new StoreEditor(s.store, draft), WALL, [1, 0, 0]);
      expect(result.ok).toBe(true);
    });
    const reopened = session(await parse(s.text()));
    expect(pointOf(reopened, WALL).coordinates).toEqual([3, 1, 0]);
    expect(pointOf(reopened, 97).coordinates).toEqual([2, 1, 0]);
    expect(pointOf(reopened, NEIGHBOUR).coordinates).toEqual([0, 9, 0]);
    for (const [id, point] of [[OPENING, [1, 0, 0]], [DOOR, [0, 0, 0.5]]] as const) expect(pointOf(reopened, id).coordinates).toEqual(point);

    undoRecordedMutationOperations(s.view, 1, () => { throw new Error('Expected one compound edit'); });
    expect(s.view.getNewEntities()).toHaveLength(0);
    expect(s.text()).toBe(before);
  });

  it.each([
    ['a face loop', '#95=IFCPOLYLOOP((#53,#4,#63));', 'IFC4'],
    ['a trimming point (select)', '#94=IFCLINE(#4,#99);\n#99=IFCVECTOR(#55,1.);\n#95=IFCTRIMMEDCURVE(#94,(#53),(#63),.T.,.CARTESIAN.);', 'IFC4'],
    ['a control point (nested list)', '#95=IFCBSPLINESURFACEWITHKNOTS(1,1,((#53,#4),(#63,#73)),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);', 'IFC4'],
    ['a class the declared schema lacks', '#95=IFCBSPLINESURFACEWITHKNOTS(1,1,((#53,#4),(#63,#73)),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);', 'IFC2X3'],
    ['a shape (supertype slot)', "#95=IFCSHAPEREPRESENTATION(#10,'Reference','Point',(#53));", 'IFC4X3'],
    ['a class no schema knows', "#95=ACMEROBOT('arm',#53);", 'IFC4'],
  ])('copies the point when it is also %s', async (_name, records, schema) => {
    const s = session(await parse(model(`${BULK}\n${records}`, schema)));
    move(s, WALL);
    expect(s.view.getNewEntities().map((entity) => entity.type.toUpperCase())).toEqual(['IFCCARTESIANPOINT']);
    expect(pointOf(s, WALL).coordinates).toEqual([3, 1, 0]);
    expect(s.view.getPositionalMutationsForEntity(53)?.size ?? 0).toBe(0);
  });

  it('keeps a direction held in a slot that only a later schema than the declared one has', async () => {
    const s = session(await parse(model(`${BULK}
#95=IFCGRIDPLACEMENT(#4,#55);`, 'IFC2X3')));
    expect(rotateProductYaw(s.store, s.view, s.editor, WALL, Math.PI / 2).ok).toBe(true);
    expect(s.view.getNewEntities().map((entity) => entity.type.toUpperCase())).toContain('IFCDIRECTION');
    expect(s.view.getPositionalMutationsForEntity(55)?.size ?? 0).toBe(0);
  });

  it('carries a part whose relation became an aggregation in this session', async () => {
    const s = session(await parse(model(`${BULK}
#95=IFCBUILDINGELEMENTPART('7aUkl32yn9qRSPvBJVyWYa',$,'Part',$,$,#51,$,$,$);
#96=IFCRELDEFINESBYOBJECT('7bUkl32yn9qRSPvBJVyWYb',$,$,$,(#95),#50);`)));
    s.view.setEntityType(96, 'IfcRelAggregates');
    expect(sorted(move(s, WALL)?.carried)).toEqual([OPENING, DOOR, 95]);
    expect(pointOf(s, 95).localPlacementId).toBe(51);
  });

  it('inflates only matching blocks on a compressed multi-geometry model across move, resize, and retype (#15459)', async () => {
    const geom = Array.from({ length: 420 }, (_, i) => {
      const pId = 2000 + i * 3;
      return `#${pId}=IFCCARTESIANPOINT((${i}.0,${i + 1}.0,0.));
#${pId + 1}=IFCCARTESIANPOINT((${i + 2}.0,${i + 3}.0,0.));
#${pId + 2}=IFCPOLYLOOP((#${pId},#${pId + 1},#${pId}));`;
    }).join('\n');
    const text = model(`${BULK}
#95=IFCBUILDINGELEMENTPART('7aUkl32yn9qRSPvBJVyWYa',$,'Part',$,$,#51,$,$,$);
#96=IFCRELDEFINESBYOBJECT('7bUkl32yn9qRSPvBJVyWYb',$,$,$,(#95),#50);
#110=IFCPOLYLINE((#53,#63));
#111=IFCSHAPEREPRESENTATION(#10,'Axis','Curve2D',(#110));
#112=IFCSHAPEREPRESENTATION(#10,'Axis','Curve2D',(#110));
${geom}`);
    const s = session(await parse(text));
    const raw = s.store.source.materialize();
    const payload = compressSource(raw, 512);
    const totalBlocks = payload.storedMask.length;
    expect(totalBlocks).toBeGreaterThanOrEqual(80);
    expect(compressSourceInPlace(s.store.source, payload)).toBe(true);

    const inflates = () => sourceBlockStats(s.store.source)!.counters.inflates;
    expect(sorted(move(s, WALL)?.carried)).toEqual([OPENING, DOOR]);
    expect(pointOf(s, WALL).coordinates).toEqual([3, 1, 0]);
    const afterFirstMove = inflates();
    // The 40 property relations of the wall alone fill more than 25 blocks.
    expect(afterFirstMove).toBeLessThanOrEqual(45);

    // Non-placement record ownership (e.g. wall axis IfcPolyline) stays targeted too.
    const owned = ensureOwnedRecord(s.store, s.view, s.editor, 110, 111, 3);
    expect(owned.ok && owned.copied).toBe(true);
    expect(inflates() - afterFirstMove).toBeLessThanOrEqual(15);

    // Second element move and post-retype move both avoid full-file scans.
    const beforeShelf = inflates();
    move(s, SHELF);
    expect(pointOf(s, SHELF).coordinates).toEqual([6, 5, 0]);
    expect(inflates() - beforeShelf).toBeLessThanOrEqual(20);

    const beforeRetypeMove = inflates();
    s.view.setEntityType(96, 'IfcRelAggregates');
    expect(sorted(move(s, WALL, [0, 1, 0])?.carried)).toEqual([OPENING, DOOR]);
    expect(inflates() - beforeRetypeMove).toBeLessThanOrEqual(20);
  });

  it('builds and reuses the reverse index on a large uncompressed file without repeated passes (#15459)', async () => {
    const windows = [0, 1, 2, 3, 4].map((i) => 200 + i * 20);
    const parts = windows.map((id, i) => `#${id}=IFCOPENINGELEMENT('1cUkl32yn9qRSPvBJVyW${i}a',$,'Opening',$,$,#${id + 1},$,$,.OPENING.);
#${id + 1}=IFCLOCALPLACEMENT(#51,#62);
#${id + 2}=IFCRELVOIDSELEMENT('0cUkl32yn9qRSPvBJVyW${i}b',$,$,$,#50,#${id});
#${id + 3}=IFCWINDOW('0dUkl32yn9qRSPvBJVyW${i}c',$,'Window',$,$,#${id + 4},$,$,2.,1.,$,$,$);
#${id + 4}=IFCLOCALPLACEMENT(#${id + 1},#72);
#${id + 5}=IFCRELFILLSELEMENT('0eUkl32yn9qRSPvBJVyW${i}d',$,$,$,#${id},#${id + 3});`).join('\n');
    const s = session(await parse(model(`${BULK}\n${parts}\n/*${' '.repeat(256 * 1024)}*/`)));
    const slices = vi.spyOn(s.store.source, 'slice');
    try {
      expect(sorted(move(s, WALL)?.carried)).toEqual(sorted([OPENING, DOOR, ...windows, ...windows.map((id) => id + 3)]));
      expect(slices.mock.calls.filter(([start, end]) => end - start >= s.store.source.byteLength).length).toBe(0);
    } finally {
      slices.mockRestore();
    }
    expect(scannedBy(s.store, () => { move(s, SHELF); })).toEqual(new Set());
    expect(pointOf(s, WALL).coordinates).toEqual([3, 1, 0]);
    expect(pointOf(s, SHELF).coordinates).toEqual([6, 5, 0]);
    expect(s.view.getNewEntities()).toHaveLength(0);
  });

  it('early-exits on a globally shared origin point without inflating every block (#15459)', async () => {
    const sharedOriginGeom = Array.from({ length: 500 }, (_, i) => {
      const pId = 2000 + i * 2;
      return `#${pId}=IFCCARTESIANPOINT((${i}.0,1.,0.));
#${pId + 1}=IFCPOLYLOOP((#4,#${pId},#4));`;
    }).join('\n');
    const text = model(`${BULK}
#95=IFCWALL('5aUkl32yn9qRSPvBJVyWYa',$,'OriginWall',$,$,#96,$,$,.STANDARD.);
#96=IFCLOCALPLACEMENT(#41,#97);
#97=IFCAXIS2PLACEMENT3D(#4,#54,#55);
#98=IFCWALL('5bUkl32yn9qRSPvBJVyWYb',$,'OriginPeer',$,$,#99,$,$,.STANDARD.);
#99=IFCLOCALPLACEMENT(#41,#100);
#100=IFCAXIS2PLACEMENT3D(#4,#54,#55);
${sharedOriginGeom}`);
    const s = session(await parse(text));
    const payload = compressSource(s.store.source.materialize(), 512);
    expect(payload.storedMask.length).toBeGreaterThanOrEqual(80);
    expect(compressSourceInPlace(s.store.source, payload)).toBe(true);

    const before = session(await parse(text)).text();
    recordCompoundMutation(s.view, (draft) => {
      const result = translateProduct(s.store, draft, new StoreEditor(s.store, draft), 95, [1, 0, 0]);
      expect(result.ok).toBe(true);
    });
    // `#4` appears in every single block; early-exit must stop after the first other holder.
    expect(sourceBlockStats(s.store.source)!.counters.inflates).toBeLessThanOrEqual(25);
    expect(s.view.getNewEntities().map((e) => e.type.toUpperCase())).toContain('IFCCARTESIANPOINT');
    expect(s.view.getPositionalMutationsForEntity(4)?.size ?? 0).toBe(0);
    expect(pointOf(s, 95).coordinates).toEqual([1, 0, 0]);
    expect(pointOf(s, 98).coordinates).toEqual([0, 0, 0]);

    undoRecordedMutationOperations(s.view, 1, () => { throw new Error('Expected one compound edit'); });
    expect(s.text()).toBe(before);
  });

  it('copies a shared point when its reference straddles a compressed block boundary or uses leading zeros (#15459)', async () => {
    const baseText = model(BULK);
    const tail = 'ENDSEC;\nEND-ISO-10303-21;';
    const prefix = baseText.slice(0, baseText.indexOf(tail));
    const encoder = new TextEncoder();
    const beforePad = `${prefix}/*`;
    const afterPad = '*/\n#95=IFCPOLYLOOP((';
    const minOffset = encoder.encode(beforePad).byteLength + encoder.encode(afterPad).byteLength + 2;
    const targetBoundary = Math.ceil(minOffset / 512) * 512;
    const padLen = targetBoundary - minOffset;
    const splitText = `${beforePad}${'x'.repeat(padLen)}${afterPad}#53,#4,#63));\n${tail}`;
    const splitBytes = encoder.encode(splitText);
    expect(splitBytes[targetBoundary - 2]).toBe(0x23); // '#'
    expect(splitBytes[targetBoundary - 1]).toBe(0x35); // '5'
    expect(splitBytes[targetBoundary]).toBe(0x33);     // '3'

    const splitSession = session(await parse(splitText));
    expect(compressSourceInPlace(splitSession.store.source, compressSource(splitSession.store.source.materialize(), 512))).toBe(true);
    move(splitSession, WALL);
    expect(splitSession.view.getNewEntities().map((e) => e.type.toUpperCase())).toEqual(['IFCCARTESIANPOINT']);
    expect(splitSession.view.getPositionalMutationsForEntity(53)?.size ?? 0).toBe(0);
    expect(pointOf(splitSession, WALL).coordinates).toEqual([3, 1, 0]);

    const leadingZeroSession = session(await parse(model(`${BULK}\n#95=IFCPOLYLOOP((#053,#4,#63));`)));
    expect(compressSourceInPlace(
      leadingZeroSession.store.source,
      compressSource(leadingZeroSession.store.source.materialize(), 512),
    )).toBe(true);
    move(leadingZeroSession, WALL);
    expect(leadingZeroSession.view.getNewEntities().map((e) => e.type.toUpperCase())).toEqual(['IFCCARTESIANPOINT']);
    expect(leadingZeroSession.view.getPositionalMutationsForEntity(53)?.size ?? 0).toBe(0);
  });
});
