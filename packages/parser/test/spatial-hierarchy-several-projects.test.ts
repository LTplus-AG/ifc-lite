/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16085: a file can hold several `IfcProject`s, for example two models merged
 * into one file. Every one of them is in the hierarchy, with its storeys, their
 * elevations in the unit of their own project, and the elements on them.
 */

import { describe, expect, it } from 'vitest';
import { IfcTypeEnum, type SpatialHierarchy, type SpatialNode } from '@ifc-lite/data';
import {
  effectiveSpatialMemberIds, IfcParser, spatialContainerPath, SpatialHierarchyBuilder, type IfcDataStore,
} from '../src/index.js';
import { spatialHierarchyFromColumns, spatialHierarchyToColumns } from '../src/spatial-hierarchy-transport.js';

const METRE = 'IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)';
const MILLIMETRE = 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)';
const guid = (id: number) => `'${String(id).padStart(22, '0')}'`;

interface Project { unit: string | null; elevation: string; walls: number }

/** Project n: #n01 > building #n03 > storey #n04, with the walls #n10 and up on it. */
function records({ unit, elevation, walls }: Project, n: number): string[] {
  const id = (k: number) => n * 100 + k;
  const wallIds = Array.from({ length: walls }, (_, i) => id(10 + i));
  return [
    `#${id(1)}=IFCPROJECT(${guid(id(1))},$,'P${n}',$,$,$,$,$,${unit ? `#${id(2)}` : '$'});`,
    ...(unit ? [`#${id(2)}=IFCUNITASSIGNMENT((#${id(9)}));`, `#${id(9)}=${unit};`] : []),
    `#${id(3)}=IFCBUILDING(${guid(id(3))},$,'B${n}',$,$,$,$,$,.ELEMENT.,$,$,$);`,
    `#${id(4)}=IFCBUILDINGSTOREY(${guid(id(4))},$,'S${n}',$,$,$,$,$,.ELEMENT.,${elevation});`,
    `#${id(5)}=IFCRELAGGREGATES(${guid(id(5))},$,$,$,#${id(1)},(#${id(3)}));`,
    `#${id(6)}=IFCRELAGGREGATES(${guid(id(6))},$,$,$,#${id(3)},(#${id(4)}));`,
    ...wallIds.map((wall) => `#${wall}=IFCWALL(${guid(wall)},$,'W${wall}',$,$,$,$,$,$);`),
    `#${id(7)}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(id(7))},$,$,$,(${wallIds.map((wall) => `#${wall}`).join()}),#${id(4)});`,
  ];
}

const parse = (projects: Project[], extra: string[] = []): Promise<IfcDataStore> => new IfcParser().parseColumnar(
  new TextEncoder().encode(`ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2027',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
${[...projects.flatMap((project, i) => records(project, i + 1)), ...extra].join('\n')}
ENDSEC;END-ISO-10303-21;`).buffer as ArrayBuffer, { disableWorkerScan: true });

const FIRST: Project = { unit: METRE, elevation: '3.', walls: 2 };
const shape = (node: SpatialNode): unknown => [node.expressId, node.elements, node.children.map(shape)];
const roots = (hierarchy: SpatialHierarchy) => [hierarchy.project, ...(hierarchy.laterProjects ?? [])].map(shape);

const BOTH = [
  [101, [], [[103, [], [[104, [110, 111], []]]]]],
  [201, [], [[203, [], [[204, [210, 211, 212], []]]]]],
];

describe('every IfcProject of a file is in the spatial hierarchy (#16085)', () => {
  for (const [name, unit, elevation] of [['metres', METRE, '4.'], ['millimetres', MILLIMETRE, '4000.']] as const) {
    it(`lists the storeys and walls of a second project in ${name}`, async () => {
      const store = await parse([FIRST, { unit, elevation, walls: 3 }]);
      const hierarchy = store.spatialHierarchy!;

      expect(roots(hierarchy)).toEqual(BOTH);
      expect(hierarchy.project.expressId).toBe(101);
      expect([...hierarchy.byStorey]).toEqual([[104, [110, 111]], [204, [210, 211, 212]]]);
      expect([...hierarchy.byBuilding.keys()]).toEqual([103, 203]);
      expect([110, 111, 210, 211, 212].map((wall) => hierarchy.elementToStorey.get(wall))).toEqual([104, 104, 204, 204, 204]);
      expect(hierarchy.elementToContainer?.get(212)).toBe(204);
      expect(hierarchy.reachableSpatialNodes?.has(204)).toBe(true);
      expect(hierarchy.getPath(212).map((node) => node.expressId)).toEqual([201, 203, 204]);
      expect(spatialContainerPath(store, 212)).toBe('P2/B2/S2');

      // In metres, each from the unit of its own project.
      expect(hierarchy.storeyElevations.get(104)).toBeCloseTo(3, 9);
      expect(hierarchy.storeyElevations.get(204)).toBeCloseTo(4, 9);
      expect(hierarchy.laterProjects?.[0].children[0].children[0].elevation).toBeCloseTo(4, 9);
    });
  }

  it('takes the unit of the file where a later project declares none', async () => {
    const { spatialHierarchy } = await parse([{ ...FIRST, unit: MILLIMETRE, elevation: '3000.' }, { unit: null, elevation: '4000.', walls: 1 }]);
    expect(spatialHierarchy!.storeyElevations.get(204)).toBeCloseTo(4, 9);
  });

  it('gives no elevation where the unit of a later project cannot be read', async () => {
    const { spatialHierarchy } = await parse([FIRST, { unit: "IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'ODD',$)", elevation: '4.', walls: 1 }]);
    expect(spatialHierarchy!.byStorey.get(204)).toEqual([210]);
    expect(spatialHierarchy!.storeyElevations.has(204)).toBe(false);
    expect(spatialHierarchy!.storeyElevations.get(104)).toBeCloseTo(3, 9);
  });

  it.each([['0.', 4], ['1.', undefined]])('reads a later project in a unit with offset %s as the geometry does', async (offset, metres) => {
    const { spatialHierarchy } = await parse([FIRST, { unit: `IFCCONVERSIONBASEDUNITWITHOFFSET($,.LENGTHUNIT.,'LOCAL',#300,${offset})`, elevation: '4000.', walls: 1 }], [
      '#300=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.001),#109);',
    ]);
    expect(spatialHierarchy!.byStorey.get(204)).toEqual([210]);
    expect(spatialHierarchy!.storeyElevations.get(204)).toBe(metres);
  });

  it('keeps every project across the worker transport and a rebuild from the cache', async () => {
    const store = await parse([FIRST, { unit: METRE, elevation: '4.', walls: 3 }]);
    const sent = structuredClone(spatialHierarchyToColumns(store.spatialHierarchy!, true));
    const received = spatialHierarchyFromColumns(sent);
    expect(roots(received)).toEqual(BOTH);
    expect(received.getPath(212).map((node) => node.expressId)).toEqual([201, 203, 204]);
    expect(roots(new SpatialHierarchyBuilder().buildFromCache(store.entities, store.relationships)!)).toEqual(BOTH);
  });

  it.each([['plain scan', false], ['load with a ready index', true]])('gives each project its own unit where the first one has the higher id, in a %s', async (_load, ready) => {
    // A ready index lists the records by id, so the project named first is then not the first of the file.
    const text = `ISO-10303-21;\nHEADER;FILE_SCHEMA(('IFC4'));ENDSEC;\nDATA;\n${[
      ...records({ unit: MILLIMETRE, elevation: '4000.', walls: 3 }, 2), ...records(FIRST, 1)].join('\n')}\nENDSEC;\nEND-ISO-10303-21;`;
    const rows = [...text.matchAll(/^#(\d+)=.*;$/gm)].map((match) => ({ id: Number(match[1]), start: match.index, length: match[0].length }));
    const { spatialHierarchy } = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, {
      disableWorkerScan: true,
      ...(ready ? { preScannedEntityIndex: {
        ids: Uint32Array.from(rows, (row) => row.id), starts: Uint32Array.from(rows, (row) => row.start),
        lengths: Uint32Array.from(rows, (row) => row.length), oversizedIdCount: 0, malformedRecordCount: 0,
      } } : {}),
    });
    expect(roots(spatialHierarchy!)).toEqual(ready ? BOTH : [...BOTH].reverse());
    expect(spatialHierarchy!.storeyElevations.get(104)).toBeCloseTo(3, 9);
    expect(spatialHierarchy!.storeyElevations.get(204)).toBeCloseTo(4, 9);
  });

  it('lists what a later project aggregates directly', async () => {
    const store = await parse([FIRST, { unit: METRE, elevation: '4.', walls: 1 }], [
      `#300=IFCWALL(${guid(300)},$,'loose',$,$,$,$,$,$);`,
      `#301=IFCRELAGGREGATES(${guid(301)},$,$,$,#201,(#300));`,
    ]);
    expect(effectiveSpatialMemberIds(store, 201)).toEqual([300]);
  });

  it('shows a project that another one aggregates once, as a root of its own', async () => {
    const { spatialHierarchy } = await parse([FIRST, { unit: METRE, elevation: '4.', walls: 3 }], [
      `#300=IFCRELAGGREGATES(${guid(300)},$,$,$,#101,(#201));`,
    ]);
    expect(roots(spatialHierarchy!)).toEqual(BOTH);
  });

  it('adds nothing to a file with one project', async () => {
    const { spatialHierarchy } = await parse([FIRST]);
    expect(spatialHierarchy!.laterProjects).toBeUndefined();
    expect('laterProjects' in spatialHierarchyToColumns(spatialHierarchy!)).toBe(false);
    expect(shape(spatialHierarchy!.project)).toEqual(BOTH[0]);
    expect(spatialHierarchy!.project.type).toBe(IfcTypeEnum.IfcProject);
  });
});
