/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';

/** The ids of project `i` start at `1000 * (i + 1)`. */
export const idIn = (project: number, offset: number): number => 1000 * (project + 1) + offset;
export const PROJECT = 0;
export const BUILDING = 1;
export const STOREY = 2;
export const WALL = 10;
export const OPENING = 20;
export const DOOR = 30;
export const COVERING = 40;
export const SURFACE_FEATURE = 42;
export const PROJECTION = 44;
export const ROOM = 46;
export const ROOM_COVERING = 48;
/** Placed nowhere: the project only declares the assembly, and the part hangs on that. */
export const DECLARED_ASSEMBLY = 50;
export const DECLARED_PART = 51;

/**
 * One wall of 4 x 0.3 x 3 m with an opening and a door in it, per project, in that project's units. The coverings,
 * the surface feature and the projection hang on the wall or the room only.
 */
export function mixedUnitsFile(prefixes: readonly string[]): string {
  const projects = prefixes.map((prefix, project) => {
    const id = (offset: number) => `#${idIn(project, offset)}`;
    const m = (metres: number) => (prefix === '.MILLI.' ? metres * 1000 : metres).toFixed(4);
    const guid = (offset: number) => `'${String(idIn(project, offset)).padStart(22, '0')}'`;
    return `${id(PROJECT)}=IFCPROJECT(${guid(PROJECT)},$,'P${project}',$,$,$,$,(#20),${id(3)});
${id(3)}=IFCUNITASSIGNMENT((${id(4)}));
${id(4)}=IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);
${id(BUILDING)}=IFCBUILDING(${guid(BUILDING)},$,'B',$,$,#14,$,$,.ELEMENT.,$,$,$);
${id(STOREY)}=IFCBUILDINGSTOREY(${guid(STOREY)},$,'S',$,$,#14,$,$,.ELEMENT.,0.);
${id(5)}=IFCRELAGGREGATES(${guid(5)},$,$,$,${id(PROJECT)},(${id(BUILDING)}));
${id(6)}=IFCRELAGGREGATES(${guid(6)},$,$,$,${id(BUILDING)},(${id(STOREY)}));
${id(7)}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(7)},$,$,$,(${id(WALL)},${id(DOOR)}),${id(STOREY)});
${id(WALL)}=IFCWALL(${guid(WALL)},$,'W',$,$,${id(11)},${id(16)},$,$);
${id(11)}=IFCLOCALPLACEMENT(#14,${id(12)});
${id(12)}=IFCAXIS2PLACEMENT3D(${id(13)},$,$);
${id(13)}=IFCCARTESIANPOINT((0.,0.,0.));
${id(16)}=IFCPRODUCTDEFINITIONSHAPE($,$,(${id(17)}));
${id(17)}=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(${id(18)}));
${id(18)}=IFCEXTRUDEDAREASOLID(${id(19)},#13,#11,${m(3)});
${id(19)}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,${m(4)},${m(0.3)});
${id(OPENING)}=IFCOPENINGELEMENT(${guid(OPENING)},$,'O',$,$,${id(11)},$,$,.OPENING.);
${id(21)}=IFCRELVOIDSELEMENT(${guid(21)},$,$,$,${id(WALL)},${id(OPENING)});
${id(DOOR)}=IFCDOOR(${guid(DOOR)},$,'D',$,$,${id(11)},$,$,$,$,.DOOR.,$,$);
${id(31)}=IFCRELFILLSELEMENT(${guid(31)},$,$,$,${id(OPENING)},${id(DOOR)});
${id(COVERING)}=IFCCOVERING(${guid(COVERING)},$,'C',$,$,${id(11)},$,$,$);
${id(41)}=IFCRELCOVERSBLDGELEMENTS(${guid(41)},$,$,$,${id(WALL)},(${id(COVERING)}));
${id(SURFACE_FEATURE)}=IFCSURFACEFEATURE(${guid(SURFACE_FEATURE)},$,'F',$,$,${id(11)},$,$,$);
${id(43)}=IFCRELADHERESTOELEMENT(${guid(43)},$,$,$,${id(WALL)},(${id(SURFACE_FEATURE)}));
${id(PROJECTION)}=IFCPROJECTIONELEMENT(${guid(PROJECTION)},$,'E',$,$,${id(11)},$,$,$);
${id(45)}=IFCRELPROJECTSELEMENT(${guid(45)},$,$,$,${id(WALL)},${id(PROJECTION)});
${id(ROOM)}=IFCSPACE(${guid(ROOM)},$,'R',$,$,#14,$,$,.ELEMENT.,.INTERNAL.,$);
${id(47)}=IFCRELAGGREGATES(${guid(47)},$,$,$,${id(STOREY)},(${id(ROOM)}));
${id(ROOM_COVERING)}=IFCCOVERING(${guid(ROOM_COVERING)},$,'C',$,$,${id(11)},$,$,$);
${id(49)}=IFCRELCOVERSSPACES(${guid(49)},$,$,$,${id(ROOM)},(${id(ROOM_COVERING)}));
${id(DECLARED_ASSEMBLY)}=IFCELEMENTASSEMBLY(${guid(DECLARED_ASSEMBLY)},$,'A',$,$,${id(11)},$,$,$,$);
${id(DECLARED_PART)}=IFCBEAM(${guid(DECLARED_PART)},$,'P',$,$,${id(11)},$,$,$);
${id(52)}=IFCRELDECLARES(${guid(52)},$,$,$,${id(PROJECT)},(${id(DECLARED_ASSEMBLY)}));
${id(53)}=IFCRELAGGREGATES(${guid(53)},$,$,$,${id(DECLARED_ASSEMBLY)},(${id(DECLARED_PART)}));`;
  });
  return `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCDIRECTION((0.,0.,1.));
#13=IFCAXIS2PLACEMENT3D(#10,$,$);
#14=IFCLOCALPLACEMENT($,#13);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#13,$);
${projects.join('\n')}
ENDSEC;
END-ISO-10303-21;
`;
}

export const METRE = '$';
export const MILLIMETRE = '.MILLI.';

/** `file` with the length unit of project `project`, a metre so far, as one of `metres` metres. */
export function withLengthUnit(file: string, project: number, metres: string): string {
  const id = (offset: number) => `#${idIn(project, offset)}`;
  return file.replace(`${id(4)}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`, `${id(4)}=IFCCONVERSIONBASEDUNIT(${id(90)},.LENGTHUNIT.,'OWN',${id(91)});
${id(90)}=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
${id(91)}=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(${metres}),${id(92)});
${id(92)}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`);
}

export function mixedUnitsStore(prefixes: readonly string[]): Promise<{ store: IfcDataStore; view: MutablePropertyView; editor: StoreEditor }> {
  return openMixed(mixedUnitsFile(prefixes));
}

export async function openMixed(file: string): Promise<{ store: IfcDataStore; view: MutablePropertyView; editor: StoreEditor }> {
  const bytes = new TextEncoder().encode(file);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties || null, 'mixed');
  return { store, view, editor: new StoreEditor(store, view) };
}
