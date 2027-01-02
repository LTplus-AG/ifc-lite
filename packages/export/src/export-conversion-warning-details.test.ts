/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MergedExporter } from './merged-exporter.js';
import type { MergeExportResult, MergeModelInput } from './merged-exporter-types.js';
import { StepExporter, type StepExportResult } from './step-exporter.js';

const guid = (key: string) => key.padEnd(22, '0');
const store = (records: readonly string[], schema = 'IFC4') => new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid('project')}',$,'M',$,$,$,$,(#14),#9);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#9=IFCUNITASSIGNMENT((#2));
#10=IFCCARTESIANPOINT((0.,0.,0.));
#13=IFCAXIS2PLACEMENT3D(#10,$,$);
#14=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#13,$);
${records.join('\n')}
ENDSEC;
END-ISO-10303-21;
`).buffer, { disableWorkerScan: true });

/** Each line with the code and values its entry gives, by code. A line without an entry is under its own text. */
function listed({ warnings, warningDetails = [] }: StepExportResult['stats'] | MergeExportResult['stats']) {
  const details = new Map(warningDetails.map((detail) => [detail.message, detail]));
  return Object.fromEntries(warnings.map((line) => {
    const detail = details.get(line);
    return [detail?.code ?? line, detail?.params];
  }));
}

describe('stats.warningDetails of a conversion and a merge (#14777)', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('says what IFC2X3 could not hold, with lists that have no English words', async () => {
    const { stats } = new StepExporter(await store([
      '#20=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.)));',
      '#21=IFCTRIANGULATEDFACESET(#20,((0.,0.,1.)),$,((1,3,2),(1,2,4)),$);',
      '#30=IFCMATERIALLIST((#31));', "#31=IFCMATERIAL('Steel',$,$);",
      "#32=IFCPROPERTYSINGLEVALUE('P',$,IFCLABEL('x'),$);", "#33=IFCMATERIALPROPERTIES('Set',$,(#32),#30);",
      `#40=IFCGEOGRAPHICELEMENT('${guid('terrain')}',$,'T',$,$,$,$,$,.TERRAIN.);`,
      "#50=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#2);", '#51=IFCMAPCONVERSION(#14,#50,1.,2.,3.,$,$,$);',
    ])).export({ schema: 'IFC2X3' });
    expect(listed(stats)).toMatchObject({
      faceSetsConverted: { count: 1, brep: 0, surface: 1 },
      faceSetsClosedUnset: { count: 1 },
      faceSetExtras: { count: 1, listEn: '1 face set Normals', extras: 'Normals (1)' },
      materialProperties: { count: 1, listEn: '#33 (IFCMATERIALLIST)', ids: '#33' },
      enumOmitted: { count: 1, sites: 'IFCBUILDINGELEMENTPROXY.CompositionType .TERRAIN. (← IFCGEOGRAPHICELEMENT.PredefinedType)' },
      crsAsPropertySets: { count: 2, sets: 'ePSet_ProjectedCRS, ePSet_MapConversion', project: 1 },
    });
    expect(stats.warnings).toContain('1 enum value(s) the target schema does not define were written as $ (the attribute is optional in the target): IFCBUILDINGELEMENTPROXY.CompositionType .TERRAIN. (source IFCGEOGRAPHICELEMENT.PredefinedType) (#5365).');
    expect(stats.warnings).toContain('2 IfcProjectedCRS/IfcMapConversion record(s) are written as the ePSet_ProjectedCRS and ePSet_MapConversion property sets of IfcProject #1: IFC2X3 has neither entity (#12564).');
  });

  it('says which record is repeated and which feature has no host, in one model and in a merge', async () => {
    const records = [
      `#20=IFCWALL('${guid('wall')}',$,'W',$,$,$,$,$,$);`,
      `#21=IFCOPENINGELEMENT('${guid('opening')}',$,'O''1',$,$,$,$,$,$);`,
      `#22=IFCRELVOIDSELEMENT('${guid('voids')}',$,$,$,#20,#21);`,
      "#30=IFCMATERIAL('A',$,$);", "#30=IFCMATERIAL('B',$,$);",
    ];
    const dataStore = await store(records);
    const expected = { repeatedId: { id: 30 }, featureWithoutHost: { feature: "IfcOpeningElement #21 'O'1'" } };
    const single = new StepExporter(dataStore).export({ schema: 'IFC4', visibleOnly: true, isolatedEntityIds: new Set([21]) });
    expect(listed(single.stats)).toMatchObject(expected);

    const exporter = new MergedExporter([{ id: 'a', name: 'North: A', dataStore }, { id: 'b', name: 'B', dataStore: await store([]) }]);
    const options = { schema: 'IFC4' as const, visibleOnly: true, isolatedEntityIdsByModel: new Map([['a', new Set([21])]]) };
    for (const { stats } of [exporter.export(options), await exporter.exportAsync(options)]) {
      expect(listed(stats)).toMatchObject(expected);
      for (const detail of stats.warningDetails ?? []) {
        expect(detail.model).toBe('North: A');
        expect(stats.warnings).toContain(detail.message);
      }
    }
  });

  it('says what a merge did with storeys and containers that both models have', async () => {
    const model = async (id: string, building: string, label: string, height: string): Promise<MergeModelInput> => ({ id, name: id, dataStore: await store([
      `#20=IFCBUILDING('${guid('building')}',$,'${building}',$,$,$,$,$,.ELEMENT.,$,$,$);`,
      `#21=IFCBUILDINGSTOREY('${guid(`storey${id}`)}',$,${label},$,$,$,$,$,.ELEMENT.,${height});`,
      `#22=IFCRELAGGREGATES('${guid(`p${id}`)}',$,$,$,#1,(#20));`, `#23=IFCRELAGGREGATES('${guid(`b${id}`)}',$,$,$,#20,(#21));`,
    ]) });
    const exporter = new MergedExporter([await model('a', 'Old', "'Up into roof'", '3.'), await model('b', 'New', '$', '3.5')]);
    for (const { stats } of [exporter.export({ schema: 'IFC4' }), await exporter.exportAsync({ schema: 'IFC4' })]) {
      expect(listed(stats)).toMatchObject({
        mergeStoreysMoved: { count: 1, listEn: 'unnamed (3.5 m) into "Up into roof" (3 m)', storeys: '– (3.5 m) → "Up into roof" (3 m)' },
        mergeContainersDiffer: { count: 1, containers: `IfcBuilding ${guid('building')} (b)` },
      });
    }
  });
});
