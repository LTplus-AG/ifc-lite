/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16096: choose project, units, map conversion, types and spatial containment
 * by position in the file (byte offset), not by lowest expressId, so a store
 * built from a pre-scanned ID-ordered index (with or without `lazyIndexes`)
 * agrees with the JS scan and Rust core.
 */

import { describe, expect, it } from 'vitest';
import { RelationshipType } from '@ifc-lite/data';
import {
  IfcParser,
  extractGeoreferenceCandidatesOnDemand,
  extractGeoreferencing,
  extractGeoreferencingOnDemand,
  extractLengthUnitScale,
  extractProjectUnits,
  readCurrentProjectUnits,
  resolveOwningIfcProjectId,
  scanIfcEntities,
  type IfcDataStore,
  type IfcEntity,
  type PreScannedEntityIndex,
} from '../src/index.js';

/** Exact two-project descending-ID fixture from issue #16096: #1000 (mm) first, #500 (m) second. */
const ISSUE_16096_TWO_PROJECTS = [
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
  "#1041=IFCWALL('00000000000000000000W2',$,'Wall 2',$,$,$,$,'T2',$);",
  "#1050=IFCRELCONTAINEDINSPATIALSTRUCTURE('00000000000000000000C1',$,$,$,(#1040,#1041),#1032);",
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
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

/** Build an ID-sorted PreScannedEntityIndex matching what the streaming geometry pre-pass hands over. */
async function idSortedPreScan(text: string): Promise<{ bytes: Uint8Array; preScanned: PreScannedEntityIndex }> {
  const bytes = new TextEncoder().encode(text);
  const { entityRefs } = await scanIfcEntities(bytes.slice().buffer, { disableWorkerScan: true });
  const sorted = [...entityRefs].sort((a, b) => a.expressId - b.expressId || a.byteOffset - b.byteOffset);
  return {
    bytes,
    preScanned: {
      ids: Uint32Array.from(sorted.map((r) => r.expressId)),
      starts: Uint32Array.from(sorted.map((r) => r.byteOffset)),
      lengths: Uint32Array.from(sorted.map((r) => r.byteLength)),
      oversizedIdCount: 0,
      malformedRecordCount: 0,
    },
  };
}

async function parseAllModes(text: string): Promise<Array<[label: string, store: IfcDataStore]>> {
  const { bytes, preScanned } = await idSortedPreScan(text);
  const parser = new IfcParser();
  const tokenizer = await parser.parseColumnar(bytes.slice().buffer, { disableWorkerScan: true });
  const prePass = await parser.parseColumnar(bytes.slice().buffer, { disableWorkerScan: true, preScannedEntityIndex: preScanned });
  const lazy = await parser.parseColumnar(bytes.slice().buffer, { disableWorkerScan: true, preScannedEntityIndex: preScanned, lazyIndexes: true });
  return [['tokenizer', tokenizer], ['pre-scanned', prePass], ['pre-scanned+lazy', lazy]];
}

/** Wrap a store with an explicitly ID-sorted `byType` Map so direct reader calls cannot rely on pre-sorted buckets. */
function withIdSortedByType(store: IfcDataStore): IfcDataStore {
  const idSorted = new Map<string, number[]>();
  for (const [type, ids] of store.entityIndex.byType) {
    idSorted.set(type, [...ids].sort((a, b) => a - b));
  }
  return { ...store, entityIndex: { byId: store.entityIndex.byId, byType: idSorted } };
}

describe('file-position order over lowest expressId (#16096)', () => {
  it('picks the first IfcProject (#1000 mm) and its tree/units across all parse paths', async () => {
    const stores = await parseAllModes(ISSUE_16096_TWO_PROJECTS);
    for (const [label, store] of stores) {
      expect(store.lengthUnitScale, `${label} lengthUnitScale`).toBeCloseTo(0.001, 9);
      expect(extractProjectUnits(store.source, store.entityIndex).unitForType('LENGTHUNIT', 'm'), `${label} project unit`).toEqual({
        symbol: 'mm',
        siScale: 0.001,
      });
      expect(store.spatialHierarchy?.project.expressId, `${label} root project`).toBe(1000);
      expect(store.spatialHierarchy?.storeyElevations.get(1033), `${label} storey elevation in metres`).toBeCloseTo(3.0, 9);
      expect(store.entityIndex.byType.get('IFCPROJECT'), `${label} byType IFCPROJECT`).toEqual([1000, 500]);
    }
  });

  it('breaks ties for an element placed in both projects by earliest project in the file', async () => {
    const sharedWall = ISSUE_16096_TWO_PROJECTS.replace(
      "#533=IFCRELCONTAINEDINSPATIALSTRUCTURE('00000000000000000CX500',$,$,$,(#532),#530);",
      "#533=IFCRELCONTAINEDINSPATIALSTRUCTURE('00000000000000000CX500',$,$,$,(#1040,#532),#530);",
    );
    for (const [label, store] of await parseAllModes(sharedWall)) {
      expect(resolveOwningIfcProjectId(store.entityIndex, store.relationships, 1040), label).toBe(1000);
      const raw = withIdSortedByType(store);
      expect(resolveOwningIfcProjectId(raw.entityIndex, raw.relationships, 1040), `${label} raw ID-sorted`).toBe(1000);
    }
  });

  it('picks the first IfcMapConversion and IfcProjectedCRS by file position, not lowest expressId', async () => {
    const withGeoref = ISSUE_16096_TWO_PROJECTS.replace(
      'ENDSEC;\nEND-ISO-10303-21;',
      [
        "#900=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+','LN02','Swiss Oblique Mercator',$,#511);",
        '#901=IFCMAPCONVERSION(#1020,#900,2600000.,1200000.,500.,1.,0.,1.);',
        "#400=IFCPROJECTEDCRS('EPSG:3857',$,'WGS84',$,'Web Mercator',$,#511);",
        '#401=IFCMAPCONVERSION(#520,#400,600000.,200000.,10.,1.,0.,1.);',
        'ENDSEC;',
        'END-ISO-10303-21;',
      ].join('\n'),
    );
    for (const [label, store] of await parseAllModes(withGeoref)) {
      const geo = extractGeoreferencingOnDemand(store);
      expect(geo?.mapConversion?.id, `${label} mapConversion id`).toBe(901);
      expect(geo?.mapConversion?.eastings, `${label} eastings`).toBe(2_600_000);
      expect(geo?.projectedCRS?.name, `${label} CRS`).toBe('EPSG:2056');

      const raw = withIdSortedByType(store);
      const rawGeo = extractGeoreferencingOnDemand(raw);
      expect(rawGeo?.mapConversion?.id, `${label} raw mapConversion id`).toBe(901);
      expect(rawGeo?.mapConversion?.eastings, `${label} raw eastings`).toBe(2_600_000);
      const candidates = extractGeoreferenceCandidatesOnDemand(raw);
      expect(candidates?.mapConversions.map((c) => c.conversion.id), `${label} candidate order`).toEqual([901, 401]);
    }
  });

  it('picks IfcMapConversionScaled over a later IfcMapConversion by file position', async () => {
    const scaledFirst = ISSUE_16096_TWO_PROJECTS
      .replace("FILE_SCHEMA(('IFC4'));", "FILE_SCHEMA(('IFC4X3_ADD2'));")
      .replace(
        'ENDSEC;\nEND-ISO-10303-21;',
        [
          "#900=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+',$,$,$,#511);",
          '#901=IFCMAPCONVERSIONSCALED(#1020,#900,2600000.,1200000.,500.,1.,0.,1.,1.,1.,1.);',
          "#400=IFCPROJECTEDCRS('EPSG:3857',$,'WGS84',$,$,$,#511);",
          '#401=IFCMAPCONVERSION(#520,#400,600000.,200000.,10.,1.,0.,1.);',
          'ENDSEC;',
          'END-ISO-10303-21;',
        ].join('\n'),
      );
    for (const [label, store] of await parseAllModes(scaledFirst)) {
      const geo = extractGeoreferencingOnDemand(store);
      expect(geo?.mapConversion?.id, `${label} scaled first`).toBe(901);
      expect(geo?.mapConversion?.eastings, `${label} eastings`).toBe(2_600_000);
    }

    // Direct extractGeoreferencing call with separate subtype buckets
    const entities = new Map<number, IfcEntity>([
      [901, { expressId: 901, type: 'IFCMAPCONVERSIONSCALED', attributes: [1020, 900, 2_600_000, 1_200_000, 500, 1, 0, 1, 1, 1, 1] }],
      [401, { expressId: 401, type: 'IFCMAPCONVERSION', attributes: [520, 400, 600_000, 200_000, 10, 1, 0, 1] }],
    ]);
    const byType = new Map<string, number[]>([
      ['IfcMapConversion', [401]],
      ['IfcMapConversionScaled', [901]],
    ]);
    const direct = extractGeoreferencing(entities, byType);
    expect(direct.mapConversion?.id).toBe(901);
    expect(direct.mapConversion?.eastings).toBe(2_600_000);
  });

  it('picks the first ePSet_MapConversion by file position when IDs descend', async () => {
    const withEpset = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
      "FILE_NAME('epset.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC2X3'));",
      'ENDSEC;',
      'DATA;',
      "#1000=IFCPROJECT('000000000000000000000P',$,'Project',$,$,$,$,$,#1010);",
      '#1010=IFCUNITASSIGNMENT((#1011));',
      '#1011=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      "#900=IFCPROPERTYSET('000000000000000000P900',$,'ePSet_MapConversion',$,(#901,#902,#903));",
      "#901=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);",
      "#902=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(1200000.),$);",
      "#903=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(500.),$);",
      "#400=IFCPROPERTYSET('000000000000000000P400',$,'ePSet_MapConversion',$,(#401,#402,#403));",
      "#401=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(600000.),$);",
      "#402=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(200000.),$);",
      "#403=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(10.),$);",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
    for (const [label, store] of await parseAllModes(withEpset)) {
      const geo = extractGeoreferencingOnDemand(store);
      expect(geo?.mapConversion?.id, `${label} epset id`).toBe(900);
      expect(geo?.mapConversion?.eastings, `${label} epset eastings`).toBe(2_600_000);
      const raw = withIdSortedByType(store);
      expect(extractGeoreferencingOnDemand(raw)?.mapConversion?.eastings, `${label} raw epset`).toBe(2_600_000);
    }
  });

  it('picks competing wall types and containing storeys by file position on pre-scanned index', async () => {
    const competing = ISSUE_16096_TWO_PROJECTS.replace(
      "#1050=IFCRELCONTAINEDINSPATIALSTRUCTURE('00000000000000000000C1',$,$,$,(#1040,#1041),#1032);",
      [
        "#1060=IFCWALLTYPE('0000000000000000000TA1',$,'Type A',$,$,$,$,$,$,.STANDARD.);",
        "#1061=IFCWALLTYPE('0000000000000000000TB1',$,'Type B',$,$,$,$,$,$,.STANDARD.);",
        "#1070=IFCRELDEFINESBYTYPE('0000000000000000000DT1',$,$,$,(#1040),#1060);",
        "#470=IFCRELDEFINESBYTYPE('0000000000000000000DT2',$,$,$,(#1040),#1061);",
        "#1050=IFCRELCONTAINEDINSPATIALSTRUCTURE('00000000000000000000C1',$,$,$,(#1040,#1041),#1032);",
        "#450=IFCRELCONTAINEDINSPATIALSTRUCTURE('00000000000000000000C2',$,$,$,(#1040),#1033);",
      ].join('\n'),
    );
    for (const [label, store] of await parseAllModes(competing)) {
      expect(store.relationships.getRelated(1040, RelationshipType.DefinesByType, 'inverse')[0], `${label} type`).toBe(1060);
      expect(store.spatialHierarchy?.elementToStorey.get(1040), `${label} storey`).toBe(1032);
    }
  });

  it('direct unit and project readers pick #1000 even when given a raw ID-sorted entityIndex', async () => {
    const [, store] = (await parseAllModes(ISSUE_16096_TWO_PROJECTS))[0];
    const raw = withIdSortedByType(store);
    expect(raw.entityIndex.byType.get('IFCPROJECT')).toEqual([500, 1000]);
    expect(extractLengthUnitScale(raw.source, raw.entityIndex)).toBeCloseTo(0.001, 9);
    expect(extractProjectUnits(raw.source, raw.entityIndex).unitForType('LENGTHUNIT', 'm')).toEqual({
      symbol: 'mm',
      siScale: 0.001,
    });
    const current = readCurrentProjectUnits(raw);
    expect(current.status).toBe('available');
    expect(current.value?.unitForType('LENGTHUNIT', 'm')).toEqual({ symbol: 'mm', siScale: 0.001 });
  });
});
