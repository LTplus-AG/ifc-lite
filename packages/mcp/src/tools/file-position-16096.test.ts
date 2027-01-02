/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16096: MCP unit, georeferencing and diff readers choose project, units and
 * map conversion by position in the file (byte offset), not lowest expressId.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { loadIfcModelFromBytes } from '../loader.js';
import { projectUnitsByEntity } from './diff-project-units.js';
import { geometryTools } from './geometry.js';
import { georeferencingReadTool } from './georef.js';

const DESCENDING_MODEL = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('x.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1000=IFCPROJECT('000000000000000000000P',$,'Project',$,$,$,$,(#1020),#1010);",
  '#1010=IFCUNITASSIGNMENT((#1011,#1012,#1013));',
  '#1011=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
  '#1012=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
  '#1013=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);',
  "#1020=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#1021,$);",
  '#1021=IFCAXIS2PLACEMENT3D(#1022,$,$);',
  '#1022=IFCCARTESIANPOINT((0.,0.,0.));',
  "#1030=IFCSITE('000000000000000000000S',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
  "#1031=IFCBUILDING('000000000000000000000B',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);",
  "#1032=IFCBUILDINGSTOREY('0000000000000000000ST1',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);",
  "#1034=IFCRELAGGREGATES('00000000000000000000A1',$,$,$,#1000,(#1030));",
  "#1035=IFCRELAGGREGATES('00000000000000000000A2',$,$,$,#1030,(#1031));",
  "#1036=IFCRELAGGREGATES('00000000000000000000A3',$,$,$,#1031,(#1032));",
  "#1040=IFCWALL('00000000000000000000W1',$,'Wall 1',$,$,$,$,'T1',$);",
  "#1049=IFCWALL('00000000000000000000WU',$,'Unowned Wall',$,$,$,$,$,$);",
  "#1050=IFCRELCONTAINEDINSPATIALSTRUCTURE('00000000000000000000C1',$,$,$,(#1040),#1032);",
  "#1060=IFCELEMENTQUANTITY('0000000000000000000QS1',$,'Qto_WallBaseQuantities',$,$,(#1061));",
  "#1061=IFCQUANTITYLENGTH('Length',$,$,4000.,$);",
  "#1062=IFCRELDEFINESBYPROPERTIES('0000000000000000000RQ1',$,$,$,(#1040),#1060);",
  "#900=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+',$,$,$,#511);",
  '#901=IFCMAPCONVERSION(#1020,#900,2600000.,1200000.,500.,1.,0.,1.);',
  "#500=IFCPROJECT('000000000000000000P500',$,'Second',$,$,$,$,(#520),#510);",
  '#510=IFCUNITASSIGNMENT((#511,#512,#513));',
  '#511=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#512=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
  '#513=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);',
  "#520=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#521,$);",
  '#521=IFCAXIS2PLACEMENT3D(#522,$,$);',
  '#522=IFCCARTESIANPOINT((0.,0.,0.));',
  "#530=IFCSITE('000000000000000000S500',$,'Site Second',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
  "#531=IFCRELAGGREGATES('00000000000000000GA500',$,$,$,#500,(#530));",
  "#532=IFCWALL('00000000000000000WX500',$,'Wall Second',$,$,$,$,$,$);",
  "#533=IFCRELCONTAINEDINSPATIALSTRUCTURE('00000000000000000CX500',$,$,$,(#532),#530);",
  "#540=IFCELEMENTQUANTITY('000000000000000000QS50',$,'Qto_WallBaseQuantities',$,$,(#541));",
  "#541=IFCQUANTITYLENGTH('Length',$,$,4.,$);",
  "#542=IFCRELDEFINESBYPROPERTIES('000000000000000000RQ50',$,$,$,(#532),#540);",
  "#400=IFCPROJECTEDCRS('EPSG:3857',$,'WGS84',$,$,$,#511);",
  '#401=IFCMAPCONVERSION(#520,#400,600000.,200000.,10.,1.,0.,1.);',
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

function withIdSortedByType(store: IfcDataStore): IfcDataStore {
  const byType = new Map<string, number[]>();
  for (const [type, ids] of store.entityIndex.byType) byType.set(type, [...ids].sort((a, b) => a - b));
  return { ...store, entityIndex: { byId: store.entityIndex.byId, byType } };
}

describe('MCP tools pick project, units and location by file position (#16096)', () => {
  it('projectUnitsByEntity resolves #1000 (mm) for Wall 1 and #500 (m) for Wall Second even on an ID-sorted entityIndex', async () => {
    const loaded = await loadIfcModelFromBytes(new TextEncoder().encode(DESCENDING_MODEL), 'descending.ifc');
    const idSorted = withIdSortedByType(loaded.store);
    const units = projectUnitsByEntity(idSorted);
    expect(units(1040).unitForType('LENGTHUNIT', 'm')).toEqual({ symbol: 'mm', siScale: 0.001 });
    expect(units(1049).unitForType('LENGTHUNIT', 'm')).toEqual({ symbol: 'mm', siScale: 0.001 });
    expect(units(532).unitForType('LENGTHUNIT', 'm')).toEqual({ symbol: 'm', siScale: 1 });
  });

  it('geometry_bbox converts Wall Second (4 m) into #1000 mm (4000 mm) even on an ID-sorted entityIndex, and georeferencing reads #901', async () => {
    const loaded = await loadIfcModelFromBytes(new TextEncoder().encode(DESCENDING_MODEL), 'descending.ifc');
    const idSortedLoaded = { ...loaded, store: withIdSortedByType(loaded.store) };
    const registry = new InMemoryModelRegistry();
    registry.add(idSortedLoaded);
    const ctx: ToolContext = {
      registry,
      scope: fullScope(),
      progress: NOOP_PROGRESS,
      log: SILENT_LOGGER,
      signal: new AbortController().signal,
      config: { ...DEFAULT_CONFIG },
    };

    const bboxTool = geometryTools.find((t) => t.name === 'geometry_bbox')!;
    const bboxRes = await bboxTool.handler({ express_ids: [1040, 532] }, ctx);
    const bboxData = bboxRes.structuredContent as {
      unit: string;
      boxes: Array<{ expressId: number; bbox: { length: number } }>;
    };
    expect(bboxData.unit).toBe('mm');
    expect(bboxData.boxes.find((b) => b.expressId === 1040)?.bbox.length).toBeCloseTo(4000, 6);
    expect(bboxData.boxes.find((b) => b.expressId === 532)?.bbox.length).toBeCloseTo(4000, 6);

    const geoRes = await georeferencingReadTool.handler({}, ctx);
    const geoData = geoRes.structuredContent as {
      georef: { MapConversion?: { Eastings?: number }; ProjectedCRS?: { Name?: string } };
    };
    expect(geoData.georef.MapConversion?.Eastings).toBe(2_600_000);
    expect(geoData.georef.ProjectedCRS?.Name).toBe('EPSG:2056');
  });
});
