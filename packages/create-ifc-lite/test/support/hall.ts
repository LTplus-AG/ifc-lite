/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A hall whose right answer is known from the file itself: one floor, beams of
 * different length and many equal posts. A viewer shows these. The file also holds
 * what a viewer leaves out: a room, a zone, openings, a virtual element and a
 * column type with a shape of its own.
 * Every placement is a plain number, so no geometry engine is needed to say
 * where a part belongs.
 */
export interface Box {
  min: [number, number, number];
  max: [number, number, number];
  /** How many triangles it has. Drawn twice, a part fills the same box with twice as many. */
  triangles: number;
}

export interface Hall {
  bytes: Uint8Array;
  /** Right box of every element a viewer shows, by express id, in viewer axes (Y up, metres). */
  places: Map<number, Box>;
  /** Express id of every element a viewer shows, by its name. */
  ids: Map<string, number>;
}

export interface HallOptions {
  posts?: number;
  beams?: number;
  /** Where the hall stands in the file, in metres: x is east, y is north. */
  at?: { x: number; y: number };
  /** Posts 500 m further east, first in the file. Far from zero, they give the model another shift. */
  annexPosts?: number;
  /** Only rooms, openings and the like, and a type: nothing that a viewer may draw. */
  nothingBuilt?: boolean;
  /** Length unit whose conversion factor cannot be used, so the engine refuses the scale. */
  refusedLengthUnit?: boolean;
  /** Add a second IfcProject whose length unit cannot be used, with one wall in it. */
  extraRefusedProject?: boolean;
  /** Leave the file under 2 MiB, so `processAdaptive` takes the one-batch path instead of the worker pool. */
  small?: boolean;
}

/** Away from zero, in another direction on each axis, but too near for a shift. */
const NEAR = { x: 30, y: -12 };
/** Like a hall in national map coordinates: so far that the engine moves the model towards zero. */
export const FAR = { x: 2_600_030, y: 1_199_988 };
/** How many attributes follow the shape in IFC4, where it isn't two. */
const LAST_ATTRIBUTES: Record<string, number> = { IFCSPACE: 4, IFCVIRTUALELEMENT: 1 };
/** `processAdaptive()` uses its worker pool from 2 MiB. */
const POOL_SIZE = 2.1 * 1024 * 1024;

export function makeHall({
  posts = 200,
  beams = 12,
  at = NEAR,
  annexPosts = 0,
  nothingBuilt = false,
  refusedLengthUnit = false,
  extraRefusedProject = false,
  small = false,
}: HallOptions = {}): Hall {
  if (nothingBuilt) posts = beams = 0;
  const lines: string[] = [];
  const places = new Map<number, Box>();
  const ids = new Map<string, number>();
  const elements: string[] = [];
  const columns: string[] = [];
  let guids = 0;

  const add = (entity: string): string => `#${lines.push(`#${lines.length + 1}=${entity};`)}`;
  const guid = (): string => `'0${(++guids).toString(36).toUpperCase().padStart(21, '0')}'`;
  const num = (value: number): string => (Number.isInteger(value) ? `${value}.` : String(+value.toFixed(6)));
  const point = (...values: number[]): string => add(`IFCCARTESIANPOINT((${values.map(num).join(',')}))`);
  const axes = (x: number, y: number, z: number): string => add(`IFCAXIS2PLACEMENT3D(${point(x, y, z)},$,$)`);

  const zero = axes(0, 0, 0);
  const context = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,${zero},$)`);
  const metre = add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)');
  // A conversion-based length unit whose factor overflows: the engine refuses the scale (#7678).
  const overflowingLengthUnit = (): string => {
    const dims = add('IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0)');
    const measure = add(`IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.E400),${metre})`);
    return add(`IFCCONVERSIONBASEDUNIT(${dims},.LENGTHUNIT.,'CUSTOM',${measure})`);
  };
  const lengthUnit = refusedLengthUnit ? overflowingLengthUnit() : metre;
  const units = add(`IFCUNITASSIGNMENT((${lengthUnit}))`);
  const project = add(`IFCPROJECT(${guid()},$,'Hall',$,$,$,$,(${context}),${units})`);
  const ground = add(`IFCLOCALPLACEMENT($,${zero})`);
  const building = add(`IFCBUILDING(${guid()},$,'Hall',$,$,${ground},$,$,.ELEMENT.,$,$,$)`);
  const storey = add(`IFCBUILDINGSTOREY(${guid()},$,'Ground',$,$,${ground},$,$,.ELEMENT.,0.)`);
  add(`IFCRELAGGREGATES(${guid()},$,$,$,${project},(${building}))`);
  add(`IFCRELAGGREGATES(${guid()},$,$,$,${building},(${storey}))`);

  const up = add('IFCDIRECTION((0.,0.,1.))');
  const centre = add(`IFCAXIS2PLACEMENT2D(${point(0, 0)},$)`);
  const body = (item: string, kind: string): string => add(`IFCSHAPEREPRESENTATION(${context},'Body','${kind}',(${item}))`);
  const block = (w: number, d: number, h: number): string => {
    const profile = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${centre},${num(w)},${num(d)})`);
    return body(add(`IFCEXTRUDEDAREASOLID(${profile},${zero},${up},${num(h)})`), 'SweptSolid');
  };

  const place = (
    entity: string, name: string, shape: string,
    [x, y, z]: [number, number, number], [w, d, h]: [number, number, number],
  ): string => {
    const product = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shape}))`);
    const placement = add(`IFCLOCALPLACEMENT(${ground},${axes(x + at.x, y + at.y, z)})`);
    const id = add(`${entity}(${guid()},$,'${name}',$,$,${placement},${product}${',$'.repeat(LAST_ATTRIBUTES[entity] ?? 2)})`);
    elements.push(id);
    // IFC is Z up, the viewer is Y up: (x, y, z) becomes (x, z, -y).
    places.set(Number(id.slice(1)), {
      min: [x + at.x - w / 2, z, -(y + at.y) - d / 2],
      max: [x + at.x + w / 2, z + h, -(y + at.y) + d / 2],
      triangles: 12, // every part is a block
    });
    ids.set(name, Number(id.slice(1)));
    return id;
  };

  // New GlobalIds for the new posts: the hall's own elements keep theirs.
  const hallGuids = guids;
  guids += 10_000;
  for (let i = 0; i < annexPosts; i++) {
    place('IFCCOLUMN', `Annex post ${i + 1}`, block(0.3, 0.3, 3), [500 + i, 0, 0], [0.3, 0.3, 3]);
  }
  guids = hallGuids;
  if (!nothingBuilt) place('IFCSLAB', 'Floor', block(42, 32, 0.3), [20, 15, -0.3], [42, 32, 0.3]);
  for (let i = 0; i < beams; i++) {
    const length = 20 + i * 1.5;
    place('IFCBEAM', `Beam ${i + 1}`, block(length, 0.3, 0.4), [20, 1 + i * 2.5, 3], [length, 0.3, 0.4]);
  }
  const postShape = add(`IFCREPRESENTATIONMAP(${zero},${block(0.3, 0.3, 3)})`);
  const same = add(`IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,${point(0, 0, 0)},$,$)`);
  for (let i = 0; i < posts; i++) {
    const shape = body(add(`IFCMAPPEDITEM(${postShape},${same})`), 'MappedRepresentation');
    const spot: [number, number, number] = [1 + (i % 20) * 2, 1 + Math.floor(i / 20) * 3, 0];
    columns.push(place('IFCCOLUMN', `Post ${i + 1}`, shape, spot, [0.3, 0.3, 3]));
  }
  const typeShape = add(`IFCREPRESENTATIONMAP(${zero},${block(0.3, 0.3, 3)})`);
  const type = add(`IFCCOLUMNTYPE(${guid()},$,'Post',$,$,$,(${typeShape}),$,$,.COLUMN.)`);
  if (columns.length > 0) add(`IFCRELDEFINESBYTYPE(${guid()},$,$,$,(${columns}),${type})`);
  // Each of these covers a good part of the hall.
  const notBuilt = ['IFCSPACE', 'IFCSPATIALZONE', 'IFCOPENINGELEMENT', 'IFCOPENINGSTANDARDCASE', 'IFCVIRTUALELEMENT'];
  for (const entity of notBuilt) {
    const id = place(entity, entity, block(38, 26, 2.9), [20, 15, 0], [38, 26, 2.9]);
    places.delete(Number(id.slice(1)));
    ids.delete(entity);
    elements.pop();
  }
  if (elements.length > 0) add(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid()},$,$,$,(${elements}),${storey})`);

  // Intentionally nonconforming: IFC4 allows only one IfcProject per file,
  // but real exports can emit several and the engine handles units per project (#14634).
  if (extraRefusedProject) {
    const badUnits = add(`IFCUNITASSIGNMENT((${overflowingLengthUnit()}))`);
    const badContext = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,${zero},$)`);
    const badProject = add(`IFCPROJECT(${guid()},$,'Unusable',$,$,$,$,(${badContext}),${badUnits})`);
    const badStorey = add(`IFCBUILDINGSTOREY(${guid()},$,'Unusable',$,$,${ground},$,$,.ELEMENT.,0.)`);
    add(`IFCRELAGGREGATES(${guid()},$,$,$,${badProject},(${badStorey}))`);
    const badProfile = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${centre},1.,1.)`);
    const badSolid = add(`IFCEXTRUDEDAREASOLID(${badProfile},${zero},${up},3.)`);
    const badShape = add(`IFCSHAPEREPRESENTATION(${badContext},'Body','SweptSolid',(${badSolid}))`);
    const badProduct = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${badShape}))`);
    const badPlacement = add(`IFCLOCALPLACEMENT(${ground},${axes(at.x, at.y, 0)})`);
    const badWall = add(`IFCWALL(${guid()},$,'Refused wall',$,$,${badPlacement},${badProduct},$,$)`);
    add(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid()},$,$,$,(${badWall}),${badStorey})`);
  }

  // Fill the file up with property records until the worker pool takes it.
  if (!small) {
    const filler = 'x'.repeat(200);
    let size = lines.reduce((sum, line) => sum + line.length + 1, 0);
    while (size < POOL_SIZE) {
      add(`IFCPROPERTYSINGLEVALUE('Note',$,IFCTEXT('${filler}'),$)`);
      size += lines[lines.length - 1].length + 1;
    }
  }

  const text = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('hall.ifc','2027-01-01T00:00:00',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
    ...lines, 'ENDSEC;', 'END-ISO-10303-21;', '',
  ].join('\n');
  return { bytes: new TextEncoder().encode(text), places, ids };
}
