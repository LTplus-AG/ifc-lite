/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16096: CLI compare (`projectUnitsByEntity` / `buildFileFingerprints` / `diffModels`),
 * `georef show`, and `export --format glb` choose project, units and map location by
 * file position (byte offset), not lowest expressId.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diffModels, initDiff } from '@ifc-lite/diff';
import type { IfcDataStore } from '@ifc-lite/parser';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadIfcBytes } from '../loader.js';
import { buildFileFingerprints } from './diff-engine.js';
import { projectUnitsByEntity } from './diff-project-units.js';
import { guid } from './diff-test-helpers.js';
import { exportCommand } from './export.js';
import { georefCommand } from './georef.js';

beforeAll(async () => { await initDiff(); });

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Two projects with descending IDs: #1000 (mm) first, #500 (m) second, plus competing map conversions. */
function descendingModel(wallWidth: string, includeGeometry = false): string {
  const geom = includeGeometry ? [
    '#1025=IFCCARTESIANPOINT((0.,0.,0.));',
    '#1026=IFCAXIS2PLACEMENT3D(#1025,$,$);',
    '#1027=IFCLOCALPLACEMENT($,#1026);',
    '#1028=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1000.,200.);',
    '#1029=IFCDIRECTION((0.,0.,1.));',
    '#1042=IFCEXTRUDEDAREASOLID(#1028,#1026,#1029,3000.);',
    "#1043=IFCSHAPEREPRESENTATION(#1020,'Body','SweptSolid',(#1042));",
    '#1044=IFCPRODUCTDEFINITIONSHAPE($,$,(#1043));',
  ] : [];
  const wallPlacement = includeGeometry ? '#1027,#1044' : '$,$';
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('x.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    `#1000=IFCPROJECT('${guid('P1000')}',$,'Project',$,$,$,$,(#1020),#1010);`,
    '#1010=IFCUNITASSIGNMENT((#1011,#1012,#1013));',
    '#1011=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
    '#1012=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
    '#1013=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);',
    "#1020=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#1021,$);",
    '#1021=IFCAXIS2PLACEMENT3D(#1022,$,$);',
    '#1022=IFCCARTESIANPOINT((0.,0.,0.));',
    ...geom,
    `#1030=IFCSITE('${guid('S1000')}',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
    `#1031=IFCBUILDING('${guid('B1000')}',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);`,
    `#1032=IFCBUILDINGSTOREY('${guid('ST1')}',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);`,
    `#1034=IFCRELAGGREGATES('${guid('A1')}',$,$,$,#1000,(#1030));`,
    `#1035=IFCRELAGGREGATES('${guid('A2')}',$,$,$,#1030,(#1031));`,
    `#1036=IFCRELAGGREGATES('${guid('A3')}',$,$,$,#1031,(#1032));`,
    `#1040=IFCWALL('${guid('W1')}',$,'Wall 1',$,$,${wallPlacement},'T1',$);`,
    `#1049=IFCWALL('${guid('WU')}',$,'Unowned Wall',$,$,$,$,$,$);`,
    `#1050=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('C1')}',$,$,$,(#1040),#1032);`,
    `#1060=IFCPROPERTYSET('${guid('PS1')}',$,'Pset_X',$,(#1061));`,
    `#1061=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(${wallWidth}),$);`,
    `#1062=IFCRELDEFINESBYPROPERTIES('${guid('RP1')}',$,$,$,(#1040),#1060);`,
    "#900=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+',$,$,$,#511);",
    '#901=IFCMAPCONVERSION(#1020,#900,2600000.,1200000.,500.,1.,0.,1.);',
    `#500=IFCPROJECT('${guid('P500')}',$,'Second',$,$,$,$,(#520),#510);`,
    '#510=IFCUNITASSIGNMENT((#511,#512,#513));',
    '#511=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#512=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
    '#513=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);',
    "#520=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#521,$);",
    '#521=IFCAXIS2PLACEMENT3D(#522,$,$);',
    '#522=IFCCARTESIANPOINT((0.,0.,0.));',
    `#530=IFCSITE('${guid('S500')}',$,'Site Second',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
    `#531=IFCRELAGGREGATES('${guid('GA500')}',$,$,$,#500,(#530));`,
    `#532=IFCWALL('${guid('W500')}',$,'Wall Second',$,$,$,$,$,$);`,
    `#533=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('CX500')}',$,$,$,(#532),#530);`,
    "#400=IFCPROJECTEDCRS('EPSG:3857',$,'WGS84',$,$,$,#511);",
    '#401=IFCMAPCONVERSION(#520,#400,600000.,200000.,10.,1.,0.,1.);',
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');
}

function withIdSortedByType(store: IfcDataStore): IfcDataStore {
  const byType = new Map<string, number[]>();
  for (const [type, ids] of store.entityIndex.byType) byType.set(type, [...ids].sort((a, b) => a - b));
  return { ...store, entityIndex: { byId: store.entityIndex.byId, byType } };
}

describe('CLI paths pick project, units and location by file position (#16096)', () => {
  it('projectUnitsByEntity resolves #1000 (mm) for Wall 1 and #500 (m) for Wall Second even on an ID-sorted entityIndex', async () => {
    const store = await loadIfcBytes(new TextEncoder().encode(descendingModel('2500.')), 'model.ifc');
    const idSorted = withIdSortedByType(store);
    const units = projectUnitsByEntity(idSorted);
    expect(units(1040).unitForType('LENGTHUNIT', 'm')).toEqual({ symbol: 'mm', siScale: 0.001 });
    expect(units(1049).unitForType('LENGTHUNIT', 'm')).toEqual({ symbol: 'mm', siScale: 0.001 });
    expect(units(532).unitForType('LENGTHUNIT', 'm')).toEqual({ symbol: 'm', siScale: 1 });
  });

  it('diff compares Wall 1 in mm and matches an equivalent metre file without false modification', async () => {
    const storeA = await loadIfcBytes(new TextEncoder().encode(descendingModel('2500.')), 'a.ifc');
    const storeB = await loadIfcBytes(
      new TextEncoder().encode(descendingModel('2.5').replace('.MILLI.', '$')),
      'b.ifc',
    );
    const result = diffModels(buildFileFingerprints(storeA), buildFileFingerprints(storeB), { scope: 'data' });
    expect(result.byKey.get(guid('W1'))?.state).toBe('unchanged');
  });

  it('georef show reports the first map conversion (#901, easting 2600000) and GLB export scales Wall 1 in mm (1m x 0.2m x 3m)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ifclite-16096-cli-'));
    dirs.push(dir);
    const ifcPath = join(dir, 'descending.ifc');
    const glbPath = join(dir, 'descending.glb');
    writeFileSync(ifcPath, descendingModel('2500.', true), 'utf8');

    const chunks: string[] = [];
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      chunks.push(String(chunk));
      return true;
    });
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await georefCommand(['show', ifcPath, '--json']);
      const parsed = JSON.parse(chunks.join('')) as {
        georeferencing?: { MapConversion?: { Eastings?: number }; ProjectedCRS?: { Name?: string } };
      };
      expect(parsed.georeferencing?.MapConversion?.Eastings).toBe(2_600_000);
      expect(parsed.georeferencing?.ProjectedCRS?.Name).toBe('EPSG:2056');

      await exportCommand([ifcPath, '--format', 'glb', '--out', glbPath]);
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }

    const glb = new Uint8Array(readFileSync(glbPath));
    const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    expect(new TextDecoder().decode(glb.subarray(0, 4))).toBe('glTF');
    const jsonLen = dv.getUint32(12, true);
    const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLen))) as {
      accessors: Array<{ type: string; min?: number[]; max?: number[] }>;
    };
    const posAccessor = gltf.accessors.find((a) => a.type === 'VEC3' && a.min && a.max);
    expect(posAccessor).toBeDefined();
    const span = posAccessor!.max!.map((m, i) => Math.abs(m - posAccessor!.min![i]));
    // Wall is 1000 x 200 x 3000 in mm -> 1m x 0.2m x 3m in metres (not 1000m x 200m x 3000m!)
    expect(Math.max(...span)).toBeCloseTo(3.0, 2);
  }, 60_000);
});
