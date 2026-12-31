/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Files with two `IfcProject`s, one in metres and one in millimetres, far from
 * the origin (#14634). Used by the viewer spec beside this file and by the
 * engine test in `packages/geometry/src/mixed-unit-projects.test.ts`.
 */

export type LengthUnit = 'metres' | 'millimetres';
export interface PlacedWall { id: number; east: number; north: number }
export interface MixedUnitCase { first: LengthUnit; distance: '500 km' | '5,000 km'; far: readonly [east: number, north: number] }
export interface MixedUnitModel {
  text: string;
  /** Every wall in file order: express id and centre in metres. */
  walls: PlacedWall[];
  /** Per project: express id of its grid axis, which runs from the centre of its first wall to the east. */
  axes: Array<{ id: number; from: PlacedWall }>;
  /** The offset the native pipeline picks: the upper median of the first 50 walls, in metres. */
  offset: { x: number; y: number; z: number };
}
export interface MixedUnitOptions {
  /** Put the second `IFCPROJECT` record after all of its elements. */
  lateProject?: boolean;
  /** Blank lines are added up to this size; from 2 MiB on, the viewer streams through its workers. */
  minBytes?: number;
}

export const AXIS_LENGTH_M = 7;
export const WALL_SIZE_M = { east: 2, north: 1, up: 3 } as const;
const PER_METRE: Record<LengthUnit, number> = { metres: 1, millimetres: 1000 };
const PREFIX: Record<LengthUnit, string> = { metres: '$', millimetres: '.MILLI.' };
/** Rows of ten walls, 4 m apart; the second project starts 12 m north of the first. */
const WALLS_PER_ROW = 10, SPACING_M = 4, PROJECT_SPACING_M = 12;

const DISTANCES = [
  { distance: '500 km', far: [500_000, 500_000] },
  { distance: '5,000 km', far: [500_000, 5_000_000] },
] as const;
export const MIXED_UNIT_CASES: MixedUnitCase[] = (['metres', 'millimetres'] as const)
  .flatMap((first) => DISTANCES.map((place) => ({ first, ...place })));

export function mixedUnitModel({ first, far }: MixedUnitCase, counts: readonly [number, number], options: MixedUnitOptions = {}): MixedUnitModel {
  const lines = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('mixed-units.ifc','2026-12-31T00:00:00',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
    '#4=IFCCARTESIANPOINT((0.,0.,0.));', '#5=IFCAXIS2PLACEMENT3D(#4,$,$);', '#6=IFCDIRECTION((0.,0.,1.));',
    '#7=IFCCARTESIANPOINT((0.,0.));', '#8=IFCAXIS2PLACEMENT2D(#7,$);',
  ];
  const second: LengthUnit = first === 'metres' ? 'millimetres' : 'metres';
  const projects = [first, second].map((unit, index) =>
    addProject(lines, index, unit, counts[index]!, far, index === 1 && options.lateProject === true));
  const missing = (options.minBytes ?? 0) - lines.join('\n').length;
  if (missing > 0) lines.push('\n'.repeat(missing));
  lines.push('ENDSEC;', 'END-ISO-10303-21;', '');
  const walls = projects.flatMap((project) => project.walls), sampled = walls.slice(0, 50);
  return {
    text: lines.join('\n'),
    walls,
    axes: projects.map((project) => ({ id: project.axis, from: project.walls[0]! })),
    offset: { x: upperMedian(sampled.map((wall) => wall.east)), y: upperMedian(sampled.map((wall) => wall.north)), z: 0 },
  };
}

function upperMedian(values: number[]): number {
  return [...values].sort((a, b) => a - b)[values.length >> 1]!;
}

function addProject(lines: string[], index: number, unit: LengthUnit, count: number, far: MixedUnitCase['far'], late: boolean): { walls: PlacedWall[]; axis: number } {
  const p = 1000 + 100_000 * index, grid = p + 50;
  const guid = (id: number) => String(id).padStart(22, '0');
  const n = (metres: number) => `${metres * PER_METRE[unit]}.`; // whole metres only
  const place = (id: number, east: number, north: number) => lines.push(
    `#${id + 1}=IFCCARTESIANPOINT((${n(east)},${n(north)},0.));`, `#${id + 2}=IFCAXIS2PLACEMENT3D(#${id + 1},$,$);`,
    `#${id + 3}=IFCLOCALPLACEMENT(#${p + 4},#${id + 2});`);
  const project = `#${p}=IFCPROJECT('${guid(p)}',$,'${unit}',$,$,$,$,(#${p + 3}),#${p + 2});`;

  lines.push(`#${p + 1}=IFCSIUNIT(*,.LENGTHUNIT.,${PREFIX[unit]},.METRE.);`, `#${p + 2}=IFCUNITASSIGNMENT((#${p + 1}));`,
    `#${p + 3}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);`);
  if (!late) lines.push(project);
  lines.push(`#${p + 4}=IFCLOCALPLACEMENT($,#5);`,
    `#${p + 5}=IFCBUILDINGSTOREY('${guid(p + 5)}',$,'Storey',$,$,#${p + 4},$,$,.ELEMENT.,0.);`,
    `#${p + 6}=IFCRELAGGREGATES('${guid(p + 6)}',$,$,$,#${p},(#${p + 5}));`,
    `#${p + 7}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#8,${n(WALL_SIZE_M.east)},${n(WALL_SIZE_M.north)});`,
    `#${p + 8}=IFCEXTRUDEDAREASOLID(#${p + 7},#5,#6,${n(WALL_SIZE_M.up)});`,
    `#${p + 9}=IFCSHAPEREPRESENTATION(#${p + 3},'Body','SweptSolid',(#${p + 8}));`);
  const walls = Array.from({ length: count }, (_, wall) => ({
    id: p + 100 + 10 * wall,
    east: far[0] + (wall % WALLS_PER_ROW) * SPACING_M,
    north: far[1] + index * PROJECT_SPACING_M + Math.floor(wall / WALLS_PER_ROW) * SPACING_M,
  }));
  for (const { id, east, north } of walls) {
    place(id, east, north);
    lines.push(`#${id + 4}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${p + 9}));`, `#${id}=IFCWALL('${guid(id)}',$,'Wall',$,$,#${id + 3},#${id + 4},$,$);`);
  }
  place(grid, walls[0]!.east, walls[0]!.north);
  lines.push(`#${grid + 4}=IFCCARTESIANPOINT((${n(AXIS_LENGTH_M)},0.));`, `#${grid + 5}=IFCPOLYLINE((#7,#${grid + 4}));`,
    `#${grid + 6}=IFCGRIDAXIS('A',#${grid + 5},.T.);`, `#${grid}=IFCGRID('${guid(grid)}',$,'Grid',$,$,#${grid + 3},$,(#${grid + 6}),$,$);`,
    `#${p + 10}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(p + 10)}',$,$,$,(${[...walls.map((wall) => wall.id), grid].map((id) => `#${id}`).join(',')}),#${p + 5});`);
  if (late) lines.push(project);
  return { walls, axis: grid + 6 };
}
