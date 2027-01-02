/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16096: save-after-edit (StepExporter) and merge (MergedExporter) produce
 * identical project/unit/map-conversion decisions on descending-ID files
 * whether loaded from the JS scan or a pre-scanned ID-ordered index.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractGeoreferencingOnDemand, scanIfcEntities, type PreScannedEntityIndex } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { MergedExporter } from './merged-exporter.js';
import { StepExporter } from './step-exporter.js';

const DESCENDING_TWO_PROJECT_IFC = [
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
  "#1033=IFCBUILDINGSTOREY('0000000000000000000ST2',$,'First',$,$,$,$,$,.ELEMENT.,3000.);",
  "#1034=IFCRELAGGREGATES('00000000000000000000A1',$,$,$,#1000,(#1030));",
  "#1035=IFCRELAGGREGATES('00000000000000000000A2',$,$,$,#1030,(#1031));",
  "#1036=IFCRELAGGREGATES('00000000000000000000A3',$,$,$,#1031,(#1032,#1033));",
  "#1040=IFCWALL('00000000000000000000W1',$,'Wall 1',$,$,$,$,'T1',$);",
  "#1050=IFCRELCONTAINEDINSPATIALSTRUCTURE('00000000000000000000C1',$,$,$,(#1040),#1032);",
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
  "#400=IFCPROJECTEDCRS('EPSG:3857',$,'WGS84',$,$,$,#511);",
  '#401=IFCMAPCONVERSION(#520,#400,600000.,200000.,10.,1.,0.,1.);',
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

const SECOND_MODEL_IFC = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('b.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('111111111111111111111P',$,'Other',$,$,$,$,(#3),#2);",
  '#2=IFCUNITASSIGNMENT((#4));',
  '#4=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
  "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);",
  '#5=IFCAXIS2PLACEMENT3D(#6,$,$);',
  '#6=IFCCARTESIANPOINT((0.,0.,0.));',
  "#7=IFCSITE('111111111111111111111S',$,'Other Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
  "#8=IFCRELAGGREGATES('11111111111111111111A1',$,$,$,#1,(#7));",
  "#9=IFCWALL('11111111111111111111W1',$,'Other Wall',$,$,$,$,$,$);",
  "#10=IFCRELCONTAINEDINSPATIALSTRUCTURE('11111111111111111111C1',$,$,$,(#9),#7);",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

async function preScanSortedById(bytes: Uint8Array): Promise<PreScannedEntityIndex> {
  const { entityRefs } = await scanIfcEntities(bytes.slice().buffer, { disableWorkerScan: true });
  const sorted = [...entityRefs].sort((a, b) => a.expressId - b.expressId || a.byteOffset - b.byteOffset);
  return {
    ids: Uint32Array.from(sorted.map((r) => r.expressId)),
    starts: Uint32Array.from(sorted.map((r) => r.byteOffset)),
    lengths: Uint32Array.from(sorted.map((r) => r.byteLength)),
    oversizedIdCount: 0,
    malformedRecordCount: 0,
  };
}

describe('export paths preserve file-position order (#16096)', () => {
  it('save-after-edit via StepExporter keeps #1000 mm and EPSG:2056 identically across scan paths', async () => {
    const bytes = new TextEncoder().encode(DESCENDING_TWO_PROJECT_IFC);
    const parser = new IfcParser();
    const preScanned = await preScanSortedById(bytes);

    const exportEdited = async (options: { preScannedEntityIndex?: PreScannedEntityIndex; lazyIndexes?: boolean }) => {
      const store = await parser.parseColumnar(bytes.slice().buffer, { disableWorkerScan: true, ...options });
      const view = new MutablePropertyView(store.properties, 'model-1');
      view.setAttribute(1040, 'Name', 'Wall 1 Edited');
      const exporter = new StepExporter(store, view);
      return exporter.export({ schema: 'IFC4', applyMutations: true, timeStamp: '2026-01-01T00:00:00' });
    };

    const fromTokenizer = await exportEdited({});
    const fromPrePass = await exportEdited({ preScannedEntityIndex: preScanned });
    const fromLazy = await exportEdited({ preScannedEntityIndex: preScanned, lazyIndexes: true });

    const decode = (bytes: Uint8Array | string) => (typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes));
    const tokenizerText = decode(fromTokenizer.content);
    const prePassText = decode(fromPrePass.content);
    expect(prePassText).toBe(tokenizerText);
    expect(decode(fromLazy.content)).toBe(tokenizerText);

    const reparsed = await parser.parseColumnar(new TextEncoder().encode(prePassText).buffer, { disableWorkerScan: true });
    expect(reparsed.lengthUnitScale).toBeCloseTo(0.001, 9);
    expect(extractGeoreferencingOnDemand(reparsed)?.mapConversion?.eastings).toBe(2_600_000);
  });

  it('MergedExporter produces identical output for descending-ID inputs across scan paths', async () => {
    const bytesA = new TextEncoder().encode(DESCENDING_TWO_PROJECT_IFC);
    const bytesB = new TextEncoder().encode(SECOND_MODEL_IFC);
    const parser = new IfcParser();
    const preScannedA = await preScanSortedById(bytesA);

    const storeB = await parser.parseColumnar(bytesB.slice().buffer, { disableWorkerScan: true });
    const mergeWith = async (options: { preScannedEntityIndex?: PreScannedEntityIndex; lazyIndexes?: boolean }) => {
      const storeA = await parser.parseColumnar(bytesA.slice().buffer, { disableWorkerScan: true, ...options });
      return new MergedExporter([
        { id: 'a', name: 'A', dataStore: storeA },
        { id: 'b', name: 'B', dataStore: storeB },
      ]).export({ schema: 'IFC4' });
    };

    const fromTokenizer = await mergeWith({});
    const fromPrePass = await mergeWith({ preScannedEntityIndex: preScannedA });
    const fromLazy = await mergeWith({ preScannedEntityIndex: preScannedA, lazyIndexes: true });

    const dataSection = (bytes: Uint8Array | string) => {
      const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
      return text.slice(text.indexOf('DATA;'));
    };
    expect(dataSection(fromPrePass.content)).toBe(dataSection(fromTokenizer.content));
    expect(dataSection(fromLazy.content)).toBe(dataSection(fromTokenizer.content));
    expect(fromPrePass.stats.totalEntityCount).toBe(fromTokenizer.stats.totalEntityCount);
  });
});
