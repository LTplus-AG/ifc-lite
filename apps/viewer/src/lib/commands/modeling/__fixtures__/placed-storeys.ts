/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An IFC4 file whose storeys are placed independently of the `Elevation` they
 * state (#15348). The building stands at `buildingZ`, each storey hangs from
 * it, and each storey holds one wall. All heights are metres. Storeys of a
 * further building hang from that one, 50 m along and just as high.
 */
export interface PlacedStorey {
  /** Height of the storey's own placement in the building; null for a storey without a placement. */
  readonly z: number | null;
  readonly elevation: number;
  /** Which building the storey is part of; 0, the first, by default. */
  readonly building?: number;
}

export const storeyId = (index: number): number => 100 + index * 10;
export const wallId = (index: number): number => 200 + index * 10;
/** The point that places a building. */
export const buildingPointId = (building: number): number => (building === 0 ? 15 : 503 + building * 10);
const guid = (id: number): string => String(id).padStart(22, '0');

export function placedStoreysStep(
  storeys: readonly PlacedStorey[],
  { buildingZ = 0, unit = 'metre' }: { buildingZ?: number; unit?: 'metre' | 'millimetre' } = {},
): string {
  const k = unit === 'metre' ? 1 : 1000;
  const real = (metres: number) => (metres * k).toFixed(3);
  const storeysOf = (building: number) => storeys.flatMap((storey, index) => ((storey.building ?? 0) === building ? [`#${storeyId(index)}`] : [])).join(',');
  const further = [...new Set(storeys.map(({ building = 0 }) => building))].filter((building) => building !== 0);
  const furtherRecords = further.map((building) => {
    const id = 500 + building * 10;
    return `#${id}=IFCBUILDING('${guid(id)}',$,'B${building}',$,$,#${id + 1},$,$,.ELEMENT.,$,$,$);
#${id + 1}=IFCLOCALPLACEMENT($,#${id + 2});
#${id + 2}=IFCAXIS2PLACEMENT3D(#${buildingPointId(building)},$,$);
#${buildingPointId(building)}=IFCCARTESIANPOINT((${real(building * 50)},0.,${real(buildingZ)}));
#${id + 4}=IFCRELAGGREGATES('${guid(id + 4)}',$,$,$,#${id},(${storeysOf(building)}));
`;
  }).join('');
  const storeyRecords = storeys.map(({ z, elevation, building = 0 }, index) => {
    const id = storeyId(index), wall = wallId(index);
    return `#${id}=IFCBUILDINGSTOREY('${guid(id)}',$,'S${index}',$,$,${z === null ? '$' : `#${id + 1}`},$,$,.ELEMENT.,${real(elevation)});
#${id + 1}=IFCLOCALPLACEMENT(#${building === 0 ? 13 : 501 + building * 10},#${id + 2});
#${id + 2}=IFCAXIS2PLACEMENT3D(#${id + 3},$,$);
#${id + 3}=IFCCARTESIANPOINT((0.,0.,${real(z ?? 0)}));
#${id + 4}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(id + 4)}',$,$,$,(#${wall}),#${id});
#${wall}=IFCWALL('${guid(wall)}',$,'W${index}',$,$,#${wall + 1},$,$,$);
#${wall + 1}=IFCLOCALPLACEMENT(#${id + 1},#21);`;
  }).join('\n');
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'P',$,$,$,$,(#20),#30);
#12=IFCBUILDING('${guid(12)}',$,'B',$,$,#13,$,$,.ELEMENT.,$,$,$);
#13=IFCLOCALPLACEMENT($,#14);
#14=IFCAXIS2PLACEMENT3D(#15,$,$);
#15=IFCCARTESIANPOINT((0.,0.,${real(buildingZ)}));
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,${unit === 'metre' ? '$' : '.MILLI.'},.METRE.);
#40=IFCRELAGGREGATES('${guid(40)}',$,$,$,#1,(${['#12', ...further.map((building) => `#${500 + building * 10}`)].join(',')}));
#41=IFCRELAGGREGATES('${guid(41)}',$,$,$,#12,(${storeysOf(0)}));
${furtherRecords}${storeyRecords}
ENDSEC;
END-ISO-10303-21;
`;
}
