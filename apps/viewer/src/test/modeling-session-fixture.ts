/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Test-only seed for the modeling command tests: one parsed IFC4 model with
 * two storeys (#40 at 0 m, #50 at 3 m) and an empty geometry result, loaded into
 * the singleton store with edit mode on — enough for `addWall` and friends.
 *
 * It also carries one imported wall (#130) whose body is a triangulated mesh —
 * the shape of the demo project's walls, which Split cannot cut — and one
 * imported beam (#80) extruded along a rotated solid position (#6233).
 *
 * Options (#6233): `unit` picks the file's length unit — the demo project is
 * millimetres, which is where authored elements failed to split (the in-store
 * builders write native units while Split works in metres); `storeyOffset`
 * (metres) moves the storey's placement off the model origin, like the demo
 * project's storey at (3, 3) m.
 */

import '@/lib/placement-edit.boot';
import type { GeometryResult } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { useViewerStore, type FederatedModel } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';

export const MODEL_ID = 'ifc';
export const STOREY = 40;
/** A second storey, 3 m up. */
export const UPPER_STOREY = 50;
/** With `raisedStorey`: a third storey whose placement itself sits 3 m up. */
export const RAISED_STOREY = 60;
/** The imported wall with a mesh (IfcTriangulatedFaceSet) body. */
export const MESH_WALL = 130;
/**
 * An imported beam laid out like AC20's `Unterzug-1`: a rectangle extrusion
 * whose solid position turns the extrusion onto local +Y, off a non-centred
 * profile. Its length does not run along the placement axis.
 */
export const ROTATED_BEAM = 80;
/**
 * Imported slabs laid out like AC20's: `HUNG_SLAB` extrudes 0.2 m DOWN from
 * a solid position 0.2 m below its placement (at z = 0.5 m), like
 * `Bodenplatte`; `TILTED_SLAB` extrudes along a tilted solid axis, like the
 * roof slab `Dach-1`. Both are 4 × 3 m.
 */
export const HUNG_SLAB = 100;
export const TILTED_SLAB = 120;

export interface ModelingSessionOptions {
  unit?: 'metre' | 'millimetre';
  storeyOffset?: [number, number];
  /** Imported native owners for the Room tests’ explicit remeshed geometry. */
  roomGeometry?: boolean;
  /** Adds `RAISED_STOREY`, placed 3 m up in world coordinates (the others are placed at 0). */
  raisedStorey?: boolean;
  /** A whole STEP file to load instead, e.g. one this fixture's session exported. */
  step?: string;
}

export function fixtureStep({ unit = 'metre', storeyOffset = [0, 0], roomGeometry = false, raisedStorey = false }: ModelingSessionOptions): string {
  const prefix = unit === 'metre' ? '$' : '.MILLI.';
  const k = unit === 'metre' ? 1 : 1000;
  const [ox, oy] = storeyOffset.map((v) => v * k);
  // #7324: rendered meshes require real source ownership. These are imported
  // fixture entities, not new mutations, so gesture Undo assertions measure
  // only the Room operations. Their box meshes are the stated test invariant.
  const roomIds = [...Array.from({ length: 21 }, (_, i) => 9000 + i), ...Array.from({ length: 21 }, (_, i) => 9500 + i)];
  const nativeRooms = roomGeometry ? roomIds.map(id => `#${id}=IFCWALL('${id.toString(36).padStart(22, '0')}',$,'Room mesh wall ${id}',$,$,#${id < 9500 ? 41 : 51},$,$,$);`).join('\n')
    + "\n#9100=IFCSPACE('0000000000000000009100',$,'Imported occupied face',$,$,#41,$,$,.ELEMENT.,.INTERNAL.,$);" : '';

  return `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#20),#30);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);
#40=IFCBUILDINGSTOREY('2hQBAVPOr5VxhS3Jl0O47h',$,'L0',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#42);
#42=IFCAXIS2PLACEMENT3D(#43,$,$);
#43=IFCCARTESIANPOINT((${ox.toFixed(1)},${oy.toFixed(1)},0.));
#50=IFCBUILDINGSTOREY('2hQBAVPOr5VxhS3Jl0O47i',$,'L1',$,$,#51,$,$,.ELEMENT.,${3 * k}.);
#51=IFCLOCALPLACEMENT($,#42);
#130=IFCWALL('3wdauVJT5Fx9drrREiDqA$',$,'mesh wall',$,$,#131,#139,$,$);
#131=IFCLOCALPLACEMENT(#41,#132);
#132=IFCAXIS2PLACEMENT3D(#133,#134,#135);
#133=IFCCARTESIANPOINT((0.,${5 * k}.,0.));
#134=IFCDIRECTION((0.,0.,1.));
#135=IFCDIRECTION((1.,0.,0.));
#136=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(${k}.,0.,0.),(0.,${k}.,0.)));
#137=IFCTRIANGULATEDFACESET(#136,$,$,((1,2,3)),$);
#138=IFCSHAPEREPRESENTATION(#20,'Body','Tessellation',(#137));
#139=IFCPRODUCTDEFINITIONSHAPE($,$,(#138));
#70=IFCRELAGGREGATES('0kTvXnbbzCWw8lcMd1dR4o',$,$,$,#1,(#40,#50${raisedStorey ? ',#60' : ''}));
#71=IFCRELCONTAINEDINSPATIALSTRUCTURE('1kTvXnbbzCWw8lcMd1dR4o',$,$,$,(#130,#80,#100,#120),#40);
#100=IFCSLAB('1pPHnf7cXCpPsNEnQf8_6B',$,'hung slab',$,$,#101,#109,$,.FLOOR.);
#101=IFCLOCALPLACEMENT(#41,#102);
#102=IFCAXIS2PLACEMENT3D(#103,#89,#104);
#103=IFCCARTESIANPOINT((0.,0.,${0.5 * k}));
#104=IFCDIRECTION((1.,0.,0.));
#105=IFCCARTESIANPOINT((${2 * k}.,${1.5 * k}));
#106=IFCAXIS2PLACEMENT2D(#105,$);
#107=IFCRECTANGLEPROFILEDEF(.AREA.,$,#106,${4 * k}.,${3 * k}.);
#108=IFCCARTESIANPOINT((0.,0.,${-0.2 * k}));
#110=IFCAXIS2PLACEMENT3D(#108,#89,#104);
#111=IFCEXTRUDEDAREASOLID(#107,#110,#91,${0.2 * k});
#112=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#111));
#109=IFCPRODUCTDEFINITIONSHAPE($,$,(#112));
#120=IFCSLAB('07Enbsqm9C7AQC9iyBwfSD',$,'tilted slab',$,$,#121,#129,$,.ROOF.);
#121=IFCLOCALPLACEMENT(#41,#102);
#122=IFCDIRECTION((0.,0.5,0.866025403784));
#123=IFCDIRECTION((0.,-0.5,0.866025403784));
#124=IFCAXIS2PLACEMENT3D(#22,#122,#104);
#125=IFCEXTRUDEDAREASOLID(#107,#124,#123,${0.23 * k});
#126=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#125));
#129=IFCPRODUCTDEFINITIONSHAPE($,$,(#126));
#80=IFCBEAM('3tCgZT92j6fw8fXgwCL3Jm',$,'rotated beam',$,$,#81,#90,$,$);
#81=IFCLOCALPLACEMENT(#41,#82);
#82=IFCAXIS2PLACEMENT3D(#83,$,$);
#83=IFCCARTESIANPOINT((0.,0.,${2.5 * k}));
#84=IFCCARTESIANPOINT((${-0.12 * k},0.));
#85=IFCAXIS2PLACEMENT2D(#84,$);
#86=IFCRECTANGLEPROFILEDEF(.AREA.,$,#85,${0.24 * k},${0.2 * k});
#87=IFCAXIS2PLACEMENT3D(#22,#88,#89);
#88=IFCDIRECTION((0.,1.,0.));
#89=IFCDIRECTION((0.,0.,1.));
#91=IFCDIRECTION((0.,0.,1.));
#92=IFCEXTRUDEDAREASOLID(#86,#87,#91,${4 * k}.);
#93=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#92));
#90=IFCPRODUCTDEFINITIONSHAPE($,$,(#93));
${nativeRooms}
${raisedStorey ? `#60=IFCBUILDINGSTOREY('2hQBAVPOr5VxhS3Jl0O47k',$,'L2',$,$,#61,$,$,.ELEMENT.,${3 * k}.);
#61=IFCLOCALPLACEMENT($,#62);
#62=IFCAXIS2PLACEMENT3D(#63,$,$);
#63=IFCCARTESIANPOINT((0.,0.,${3 * k}.));` : ''}
ENDSEC;
END-ISO-10303-21;
`;
}

function emptyGeometry(): GeometryResult {
  return {
    meshes: [],
    totalTriangles: 0,
    totalVertices: 0,
    coordinateInfo: {
      originShift: { x: 0, y: 0, z: 0 },
      originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
      shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
      hasLargeCoordinates: false,
    },
  } as unknown as GeometryResult;
}

export async function seedModelingSession(options: ModelingSessionOptions = {}): Promise<MutablePropertyView> {
  const bytes = new TextEncoder().encode(options.step ?? fixtureStep(options));
  const dataStore = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const geometry = emptyGeometry();
  const maxExpressId = Math.max(...dataStore.entities.expressId);
  const model = { ...fixtureModel(MODEL_ID), maxExpressId, ifcDataStore: dataStore, geometryResult: geometry } as unknown as FederatedModel;
  const view = new MutablePropertyView(dataStore.properties || null, MODEL_ID);
  useViewerStore.setState({
    ...fixtureModels(model),
    activeTool: 'select',
    editEnabled: true,
    workspaceMode: 'view',
    session: null,
    geometryResult: geometry,
    mutationViews: new Map([[MODEL_ID, view]]),
    storeEditors: new Map(),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    removedNewEntities: new Map(),
    removedMeshes: new Map(),
    pendingMeshRemovals: null,
    geometryContentVersion: 0,
    mutationVersion: 0,
  });
  const registry = await import('@/lib/viewport-ui/tool-hud-registry');
  await (registry as { loadCommandHud?: () => Promise<void> }).loadCommandHud?.();
  return view;
}
