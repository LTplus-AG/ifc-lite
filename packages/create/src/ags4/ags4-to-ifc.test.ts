/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  EntityExtractor,
  IfcParser,
  extractExactRelatedIds,
  extractGeoreferencingOnDemand,
  extractMaterialsOnDemand,
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { IfcCreator } from '../ifc-creator.js';
import {
  Ags4Error,
  DEFAULT_AGS4_LIMITS,
  USED_AGS4_GROUPS,
  ags4ToIfc,
  extractAgs4GroundData,
  parseAgs4,
} from './index.js';

const FIXTURE_PATH = resolve(__dirname, '__fixtures__/sample-investigation.ags');
const SAMPLE_AGS = readFileSync(FIXTURE_PATH, 'utf8');

async function reopenIfc(content: string) {
  const bytes = new TextEncoder().encode(content);
  const parser = new IfcParser();
  return parser.parseColumnar(bytes.buffer);
}

function inspectProductBodySolid(store: IfcDataStore, productId: number) {
  const extractor = new EntityExtractor(store.source);
  const readEnt = (id: number) => {
    const ref = store.entityIndex.byId.get(id);
    if (!ref) throw new Error(`Missing STEP entity #${id}`);
    const ent = extractor.extractEntity(ref);
    if (!ent) throw new Error(`Failed to decode STEP entity #${id}`);
    return ent;
  };
  const product = readEnt(productId);
  const localPlacement = readEnt(product.attributes[5] as number);
  const relPlacement = readEnt(localPlacement.attributes[1] as number);
  const placementPt = readEnt(relPlacement.attributes[0] as number);
  const placement = placementPt.attributes[0] as number[];

  const prodShape = readEnt(product.attributes[6] as number);
  const repIds = prodShape.attributes[2] as number[];
  const bodyRep = repIds.map(readEnt).find((r) => r.attributes[1] === 'Body');
  if (!bodyRep) throw new Error(`Product #${productId} has no Body shape representation`);
  const itemIds = bodyRep.attributes[3] as number[];
  const solid = itemIds.map(readEnt).find((e) => e.type.toUpperCase() === 'IFCEXTRUDEDAREASOLID');
  if (!solid) throw new Error(`Product #${productId} Body representation has no IfcExtrudedAreaSolid`);

  const profile = readEnt(solid.attributes[0] as number);
  const solidAxis = readEnt(solid.attributes[1] as number);
  const solidPosPt = readEnt(solidAxis.attributes[0] as number);
  const dirEnt = readEnt(solid.attributes[2] as number);
  return {
    placement,
    radius: profile.attributes[3] as number,
    solidPosition: solidPosPt.attributes[0] as number[],
    direction: dirEnt.attributes[0] as number[],
    depth: solid.attributes[3] as number,
  };
}

describe('parseAgs4', () => {
  it('parses groups, headings, units, types, escaped quotes, and dictionaries', () => {
    const doc = parseAgs4(`\uFEFF${SAMPLE_AGS.replace(/\n/g, '\r\n')}`);
    expect(doc.groupOrder).toContain('LOCA');
    expect(doc.groupOrder).toContain('GEOL');
    expect(doc.groupOrder).toContain('CORE');
    expect(doc.groupOrder).toContain('FILE');

    const loca = doc.groups.get('LOCA')!;
    expect(loca.headings).toContain('LOCA_NATE');
    expect(loca.units[loca.headings.indexOf('LOCA_NATE')]).toBe('m');
    expect(loca.types[loca.headings.indexOf('LOCA_NATE')]).toBe('2DP');
    expect(loca.rows[0]['LOCA_REM']).toBe('Dry start; "good" recovery');

    expect(doc.abbreviations.get('GEOL_GEOL')?.get('LC')).toBe('London Clay');
    expect(doc.unitDefinitions.get('mm')).toBe('Millimetre');
    expect(doc.typeDefinitions.get('2DP')).toBe('Numeric 2 decimal places');
  });

  it('rejects malformed syntax, bad structure, duplicate groups, and bad encodings with named errors', () => {
    expect(() => parseAgs4('')).toThrowError(Ags4Error);
    try {
      parseAgs4('   \n  ');
      expect.unreachable('Expected Ags4Error(EMPTY_INPUT)');
    } catch (err) {
      expect((err as Ags4Error).code).toBe('EMPTY_INPUT');
    }

    // Invalid UTF-8 bytes
    try {
      parseAgs4(new Uint8Array([0xff, 0xfe, 0xfd]));
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(Ags4Error);
      expect((err as Ags4Error).code).toBe('INVALID_ENCODING');
    }

    // Unclosed double quote
    try {
      parseAgs4('"GROUP","LOCA\n');
      expect.unreachable();
    } catch (err) {
      expect((err as Ags4Error).code).toBe('INVALID_SYNTAX');
    }

    // Missing TYPE row
    const missingType = [
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID"',
      '"UNIT",""',
      '"DATA","BH01"',
    ].join('\n');
    try {
      parseAgs4(missingType);
      expect.unreachable();
    } catch (err) {
      expect((err as Ags4Error).code).toBe('INVALID_STRUCTURE');
    }

    // Duplicate GROUP
    const duplicateGroup = [
      '"GROUP","PROJ"',
      '"HEADING","PROJ_ID"',
      '"UNIT",""',
      '"TYPE","ID"',
      '"DATA","P1"',
      '"GROUP","PROJ"',
      '"HEADING","PROJ_ID"',
      '"UNIT",""',
      '"TYPE","ID"',
      '"DATA","P2"',
    ].join('\n');
    try {
      parseAgs4(duplicateGroup);
      expect.unreachable();
    } catch (err) {
      expect((err as Ags4Error).code).toBe('DUPLICATE_GROUP');
    }

    // Column count mismatch in DATA row
    const wrongColumnCount = [
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE"',
      '"UNIT","","m"',
      '"TYPE","ID","2DP"',
      '"DATA","BH01"',
    ].join('\n');
    try {
      parseAgs4(wrongColumnCount);
      expect.unreachable();
    } catch (err) {
      expect((err as Ags4Error).code).toBe('INVALID_STRUCTURE');
    }
  });

  it('enforces input limits with LIMIT_EXCEEDED', () => {
    expect(DEFAULT_AGS4_LIMITS.maxBytes).toBeGreaterThan(0);

    const expectLimitExceeded = (fn: () => unknown) => {
      try {
        fn();
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(Ags4Error);
        expect((err as Ags4Error).code).toBe('LIMIT_EXCEEDED');
      }
    };

    expectLimitExceeded(() => parseAgs4(SAMPLE_AGS, { limits: { maxBytes: 64 } }));
    expectLimitExceeded(() => parseAgs4(SAMPLE_AGS, { limits: { maxLines: 5 } }));
    expectLimitExceeded(() => parseAgs4(SAMPLE_AGS, { limits: { maxGroups: 2 } }));
    expectLimitExceeded(() => parseAgs4(SAMPLE_AGS, { limits: { maxColumnsPerGroup: 3 } }));
    expectLimitExceeded(() => parseAgs4(SAMPLE_AGS, { limits: { maxRowsPerGroup: 2 } }));
    expectLimitExceeded(() => parseAgs4(SAMPLE_AGS, { limits: { maxTotalRows: 5 } }));
    expectLimitExceeded(() => parseAgs4(SAMPLE_AGS, { limits: { maxFieldLength: 10 } }));
    expectLimitExceeded(() => ags4ToIfc(SAMPLE_AGS, { limits: { maxBoreholes: 1 } }));
  });
});

describe('ags4ToIfc — IFC4X3 round-trip, geometry, units, CRS, links, and unused groups', () => {
  it('writes IFC4X3 boreholes, layers, geometry, psets, quantities, materials, CRS, links, and unused groups, and reopens cleanly', async () => {
    const result = ags4ToIfc(SAMPLE_AGS, {
      sourceFileName: 'sample-investigation.ags',
      timestampMs: 1_700_000_000_000,
    });

    // Determinism: identical call produces identical STEP bytes.
    const repeat = ags4ToIfc(SAMPLE_AGS, {
      sourceFileName: 'sample-investigation.ags',
      timestampMs: 1_700_000_000_000,
    });
    expect(repeat.content).toBe(result.content);

    expect(result.schema).toBe('IFC4X3');
    expect(result.content).toContain("FILE_SCHEMA(('IFC4X3_ADD2'));");
    expect(result.coverage).toEqual({
      boreholes: 2,
      strata: 6,
      samples: 3,
      tests: 5,
      waterStrikes: 2,
      waterPipes: 1,
      waterMonitoring: 1,
      unusedGroups: 2,
      georeferenced: true,
    });

    // Every unused group is reported with exact row counts and headings.
    expect(result.unusedGroups.map((g) => ({ group: g.group, rowCount: g.rowCount }))).toEqual([
      { group: 'CORE', rowCount: 1 },
      { group: 'FILE', rowCount: 1 },
    ]);
    expect(result.unusedGroups[0].headings).toEqual(['LOCA_ID', 'CORE_TOP', 'CORE_BASE', 'CORE_TCR']);
    expect(result.warnings.some((w) => w.code === 'AGS4_UNUSED_GROUPS')).toBe(true);
    expect(USED_AGS4_GROUPS.has('CORE')).toBe(false);
    expect(USED_AGS4_GROUPS.has('LOCA')).toBe(true);

    // CRS and rebased origin (minimum Easting/Northing across BH01 and BH02).
    expect(result.crs).toEqual({
      Name: 'EPSG:27700',
      Description: 'OSGB36 / British National Grid',
      GeodeticDatum: 'OSGB36',
      VerticalDatum: 'ODN',
      MapProjection: 'Transverse Mercator',
      Eastings: 530120.5,
      Northings: 180450.25,
      OrthogonalHeight: 0,
    });

    // HDIA diameters (200 mm -> 0.2 m, 150 mm -> 0.15 m) converted accurately.
    const bh01Map = result.boreholes.find((b) => b.locaId === 'BH01')!;
    const bh02Map = result.boreholes.find((b) => b.locaId === 'BH02')!;
    expect(bh01Map.diameter).toBeCloseTo(0.2, 6);
    expect(bh02Map.diameter).toBeCloseTo(0.15, 6);
    expect(bh01Map.localCoordinates).toEqual([0, 0, 14.2]);
    expect(bh02Map.localCoordinates).toEqual([35, 20, 13.8]);

    // Reopen generated IFC4X3 STEP with IfcParser and verify values, units, CRS, and links.
    const store = await reopenIfc(result.content);
    expect(store.schemaVersion).toBe('IFC4X3');

    const boreholeIds = store.entityIndex.byType.get('IFCBOREHOLE') ?? [];
    const stratumIds = store.entityIndex.byType.get('IFCGEOTECHNICALSTRATUM') ?? [];
    expect(boreholeIds).toHaveLength(2);
    expect(stratumIds).toHaveLength(6);

    // Georeferencing round-trips through extractGeoreferencingOnDemand.
    const georef = extractGeoreferencingOnDemand(store);
    expect(georef?.hasGeoreference).toBe(true);
    expect(georef?.projectedCRS?.name).toBe('EPSG:27700');
    expect(georef?.projectedCRS?.verticalDatum).toBe('ODN');
    expect(georef?.mapConversion?.eastings).toBeCloseTo(530120.5, 6);
    expect(georef?.mapConversion?.northings).toBeCloseTo(180450.25, 6);
    expect(georef?.mapConversion?.orthogonalHeight).toBe(0);

    // Site contains boreholes via IfcRelContainedInSpatialStructure, and site pset records UnusedGroups.
    const siteId = (store.entityIndex.byType.get('IFCSITE') ?? [])[0];
    const sitePsets = extractPropertiesOnDemand(store, siteId);
    const invPset = sitePsets.find((p) => p.name === 'AGS4_Investigation');
    expect(invPset).toBeDefined();
    expect(invPset?.properties.find((p) => p.name === 'UnusedGroups')?.value).toBe('CORE(1), FILE(1)');
    expect(invPset?.properties.find((p) => p.name === 'PROJ_NAME')?.value).toBe('River Crossing Ground Investigation');

    // Borehole BH01 aggregates its 3 strata via IfcRelAggregates, and site contains both boreholes.
    expect(extractExactRelatedIds(store, siteId, 'IfcRelContainedInSpatialStructure', 'forward'))
      .toEqual([bh01Map.expressId, bh02Map.expressId]);
    expect(extractExactRelatedIds(store, bh01Map.expressId, 'IfcRelAggregates', 'forward'))
      .toEqual(bh01Map.strata.map((s) => s.expressId));
    expect(extractExactRelatedIds(store, bh01Map.strata[0].expressId, 'IfcRelAggregates', 'inverse'))
      .toEqual([bh01Map.expressId]);

    // Borehole BH01 property sets include location, samples, tests (ISPT, LNMC, LLPL), and water levels.
    const bh01Psets = extractPropertiesOnDemand(store, bh01Map.expressId);
    const psetNames = bh01Psets.map((p) => p.name);
    expect(psetNames).toContain('Pset_GeotechnicalAssemblyCommon');
    expect(psetNames).toContain('AGS4_Location');
    expect(psetNames).toContain('AGS4_Samples');
    expect(psetNames).toContain('AGS4_Tests_ISPT');
    expect(psetNames).toContain('AGS4_Tests_LNMC');
    expect(psetNames).toContain('AGS4_Tests_LLPL');
    expect(psetNames).toContain('AGS4_WaterLevels');

    const waterPset = bh01Psets.find((p) => p.name === 'AGS4_WaterLevels')!;
    expect(waterPset.properties.find((p) => p.name === 'ShallowestStrikeDepth')?.value).toBeCloseTo(2.8, 6);
    expect(waterPset.properties.find((p) => p.name === 'ShallowestStrikeElevation')?.value).toBeCloseTo(11.4, 6);

    const samplesPset = bh01Psets.find((p) => p.name === 'AGS4_Samples')!;
    expect(samplesPset.properties.find((p) => p.name === 'Sample_2_Diameter')?.value).toBeCloseTo(0.1, 6);
    expect(samplesPset.properties.find((p) => p.name === 'Sample_2_Date')?.value).toBe('2026-06-01');

    const lnmcPset = bh01Psets.find((p) => p.name === 'AGS4_Tests_LNMC')!;
    expect(lnmcPset.properties.find((p) => p.name === 'Test_1_LNMC_MC')?.value).toBeCloseTo(24.5, 6);
    expect(lnmcPset.properties.find((p) => p.name === 'Test_1_LNMC_MC_Unit')?.value).toBe('%');

    // Borehole quantities round-trip.
    const bh01Qsets = extractQuantitiesOnDemand(store, bh01Map.expressId);
    const bhQto = bh01Qsets.find((q) => q.name === 'AGS4_BoreholeQuantities')!;
    expect(bhQto.quantities.find((q) => q.name === 'Length')?.value).toBeCloseTo(12, 6);
    expect(bhQto.quantities.find((q) => q.name === 'Diameter')?.value).toBeCloseTo(0.2, 6);

    // Stratum 3 of BH01 (London Clay, 4.2-12.0 m) has material, geometry quantities, linked sample BH01-S2, SPT, LNMC, LLPL, and BoreholeGlobalId.
    const clayStratum = bh01Map.strata[2];
    const clayPsets = extractPropertiesOnDemand(store, clayStratum.expressId);
    const clayGeol = clayPsets.find((p) => p.name === 'AGS4_Geology')!;
    expect(clayGeol.properties.find((p) => p.name === 'BoreholeGlobalId')?.value).toBe(bh01Map.globalId);
    expect(clayGeol.properties.find((p) => p.name === 'Thickness')?.value).toBeCloseTo(7.8, 6);
    expect(clayGeol.properties.find((p) => p.name === 'GEOL_GEOL_Description')?.value).toBe('London Clay');

    const clayCommon = clayPsets.find((p) => p.name === 'Pset_GeotechnicalStratumCommon')!;
    expect(clayCommon.properties.find((p) => p.name === 'IsTopographic')?.value).toBe(false);
    expect(clayCommon.properties.find((p) => p.name === 'PiezometricHead')).toBeUndefined();

    const claySamples = clayPsets.find((p) => p.name === 'AGS4_Samples')!;
    expect(claySamples.properties.find((p) => p.name === 'Sample_1_Id')?.value).toBe('BH01-S2');

    const clayIspt = clayPsets.find((p) => p.name === 'AGS4_Tests_ISPT')!;
    expect(clayIspt.properties.find((p) => p.name === 'Test_1_ISPT_NVAL')?.value).toBe(26);

    const clayMat = extractMaterialsOnDemand(store, clayStratum.expressId);
    expect(clayMat?.name).toBe('LC - London Clay');

    const clayQsets = extractQuantitiesOnDemand(store, clayStratum.expressId);
    const clayVolQto = clayQsets.find((q) => q.name === 'Qto_VolumetricStratumBaseQuantities')!;
    expect(clayVolQto.quantities.find((q) => q.name === 'PlanArea')?.value).toBeCloseTo(Math.PI * 0.1 * 0.1, 6);
    expect(clayVolQto.quantities.find((q) => q.name === 'Volume')?.value).toBeCloseTo(Math.PI * 0.1 * 0.1 * 7.8, 5);
    const clayLenQto = clayQsets.find((q) => q.name === 'AGS4_StratumQuantities')!;
    expect(clayLenQto.quantities.find((q) => q.name === 'Length')?.value).toBeCloseTo(7.8, 6);

    // Top stratum of BH01 has IsTopographic = true.
    const topStratumCommon = extractPropertiesOnDemand(store, bh01Map.strata[0].expressId)
      .find((p) => p.name === 'Pset_GeotechnicalStratumCommon')!;
    expect(topStratumCommon.properties.find((p) => p.name === 'IsTopographic')?.value).toBe(true);

    // Geometry entities emitted cleanly: 2 axis polylines + 6 circular stratum extrusions,
    // verified by traversing each reopened product's ObjectPlacement and Representation graph.
    expect(store.entityIndex.byType.get('IFCPOLYLINE')?.length).toBe(2);
    expect(store.entityIndex.byType.get('IFCCIRCLEPROFILEDEF')).toHaveLength(6);
    expect(store.entityIndex.byType.get('IFCEXTRUDEDAREASOLID')).toHaveLength(6);
    const claySolid = inspectProductBodySolid(store, clayStratum.expressId);
    expect(claySolid.radius).toBeCloseTo(0.1, 6);
    expect(claySolid.depth).toBeCloseTo(7.8, 6);
    expect(claySolid.direction).toEqual([0, 0, 1]);
    expect(claySolid.placement[0]).toBeCloseTo(0, 6);
    expect(claySolid.placement[1]).toBeCloseTo(0, 6);
    expect(claySolid.placement[2]).toBeCloseTo(-12, 6);
    expect(claySolid.solidPosition[0]).toBeCloseTo(0, 6);
    expect(claySolid.solidPosition[1]).toBeCloseTo(0, 6);
    expect(claySolid.solidPosition[2]).toBeCloseTo(0, 6);
  });

  it('converts non-metre units (ft, mm) to SI metres and leaves local coordinates unshifted when no CRS is declared', async () => {
    const imperialAgs = [
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_LOCX","LOCA_LOCY","LOCA_LOCZ","LOCA_FDEP"',
      '"UNIT","","ft","ft","ft","ft"',
      '"TYPE","ID","2DP","2DP","2DP","2DP"',
      '"DATA","BH-IMP","100.00","200.00","50.00","20.00"',
      '"GROUP","GEOL"',
      '"HEADING","LOCA_ID","GEOL_TOP","GEOL_BASE","GEOL_DESC"',
      '"UNIT","","ft","ft",""',
      '"TYPE","ID","2DP","2DP","X"',
      '"DATA","BH-IMP","0.00","10.00","Dense SAND"',
      '"DATA","BH-IMP","10.00","20.00","VOID cavity encountered"',
    ].join('\n');

    const result = ags4ToIfc(imperialAgs, { timestampMs: 1_700_000_000_000 });
    expect(result.crs).toBeNull();
    expect(result.coverage.georeferenced).toBe(false);
    expect(result.warnings.some((w) => w.code === 'AGS4_NO_CRS')).toBe(true);

    const bh = result.boreholes[0];
    expect(bh.localCoordinates[0]).toBeCloseTo(100 * 0.3048, 6);
    expect(bh.localCoordinates[1]).toBeCloseTo(200 * 0.3048, 6);
    expect(bh.localCoordinates[2]).toBeCloseTo(50 * 0.3048, 6);
    expect(bh.strata[0].thickness).toBeCloseTo(10 * 0.3048, 6);
    expect(bh.strata[1].predefinedType).toBe('VOID');

    const store = await reopenIfc(result.content);
    const georef = extractGeoreferencingOnDemand(store);
    expect(georef?.hasGeoreference ?? false).toBe(false);

    // Source units are labelled as SourceCoordinateUnit/SourceElevationUnit alongside SI-metre values.
    const locPset = extractPropertiesOnDemand(store, bh.expressId).find((p) => p.name === 'AGS4_Location')!;
    expect(locPset.properties.find((p) => p.name === 'Easting')?.value).toBeCloseTo(100 * 0.3048, 6);
    expect(locPset.properties.find((p) => p.name === 'GroundLevel')?.value).toBeCloseTo(50 * 0.3048, 6);
    expect(locPset.properties.find((p) => p.name === 'SourceCoordinateUnit')?.value).toBe('ft');
    expect(locPset.properties.find((p) => p.name === 'SourceElevationUnit')?.value).toBe('ft');
    expect(locPset.properties.find((p) => p.name === 'CoordinateUnit')).toBeUndefined();
    expect(locPset.properties.find((p) => p.name === 'ElevationUnit')).toBeUndefined();
  });

  it('uses LOCA_GL and LOCA_DATM when local plan coordinates omit LOCA_LOCZ', async () => {
    const localWithGl = [
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_LOCX","LOCA_LOCY","LOCA_GL","LOCA_DATM","LOCA_FDEP"',
      '"UNIT","","m","m","m","","m"',
      '"TYPE","ID","2DP","2DP","2DP","X","2DP"',
      '"DATA","BH01","10.00","20.00","14.20","ODN","12.00"',
      '"GROUP","GEOL"',
      '"HEADING","LOCA_ID","GEOL_TOP","GEOL_BASE","GEOL_DESC"',
      '"UNIT","","m","m",""',
      '"TYPE","ID","2DP","2DP","X"',
      '"DATA","BH01","0.00","4.00","Firm CLAY"',
    ].join('\n');

    const result = ags4ToIfc(localWithGl, { timestampMs: 1_700_000_000_000 });
    expect(result.warnings.some((w) => w.code === 'AGS4_MISSING_ELEVATION')).toBe(false);
    expect(result.boreholes[0].localCoordinates).toEqual([10, 20, 14.2]);

    const store = await reopenIfc(result.content);
    const bhPset = extractPropertiesOnDemand(store, result.boreholes[0].expressId)
      .find((p) => p.name === 'AGS4_Location')!;
    expect(bhPset.properties.find((p) => p.name === 'GroundLevel')?.value).toBeCloseTo(14.2, 6);
    expect(bhPset.properties.find((p) => p.name === 'LOCA_DATM')?.value).toBe('ODN');

    const stratumPset = extractPropertiesOnDemand(store, result.boreholes[0].strata[0].expressId)
      .find((p) => p.name === 'AGS4_Geology')!;
    expect(stratumPset.properties.find((p) => p.name === 'TopElevation')?.value).toBeCloseTo(14.2, 6);
    expect(stratumPset.properties.find((p) => p.name === 'BaseElevation')?.value).toBeCloseTo(10.2, 6);
  });

  it('enforces AGS 4 datum/CRS headings, IFC4X3 standard pset/qto fidelity, and non-ambiguous sample linking', async () => {
    // 1a. National coords with LOCA_NATD but no LOCA_GREF must NOT invent an IfcProjectedCRS.
    const natdOnlyAgs = [
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL","LOCA_NATD","LOCA_FDEP"',
      '"UNIT","","m","m","m","","m"',
      '"TYPE","ID","2DP","2DP","2DP","X","2DP"',
      '"DATA","BH01","530120.00","180450.00","14.20","OD Newlyn","5.00"',
    ].join('\n');
    const natdOnly = ags4ToIfc(natdOnlyAgs, { timestampMs: 1_700_000_000_000 });
    expect(natdOnly.crs).toBeNull();
    expect(natdOnly.warnings.some((w) => w.code === 'AGS4_NO_CRS')).toBe(true);
    expect(natdOnly.boreholes[0].localCoordinates).toEqual([530120, 180450, 14.2]);

    // 1b. National coords with LOCA_GREF + LOCA_NATD + LOCA_DATM use LOCA_NATD as VerticalDatum (not LOCA_DATM).
    const bothDatumsAgs = [
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GREF","LOCA_GL","LOCA_NATD","LOCA_DATM","LOCA_FDEP"',
      '"UNIT","","m","m","","m","","","m"',
      '"TYPE","ID","2DP","2DP","X","2DP","X","X","2DP"',
      '"DATA","BH01","530120.00","180450.00","OSGB36","14.20","OD Newlyn","LocalSiteDatum","5.00"',
    ].join('\n');
    const bothDatums = ags4ToIfc(bothDatumsAgs, { timestampMs: 1_700_000_000_000 });
    expect(bothDatums.crs?.Name).toBe('EPSG:27700');
    expect(bothDatums.crs?.VerticalDatum).toBe('OD Newlyn');

    // 1c. National coords with only legacy LOCA_DATM keep it as a property with a warning, not as VerticalDatum.
    const legacyDatmAgs = [
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GREF","LOCA_GL","LOCA_DATM","LOCA_FDEP"',
      '"UNIT","","m","m","","m","","m"',
      '"TYPE","ID","2DP","2DP","X","2DP","X","2DP"',
      '"DATA","BH01","530120.00","180450.00","OSGB36","14.20","ODN","5.00"',
    ].join('\n');
    const legacyDatm = ags4ToIfc(legacyDatmAgs, { timestampMs: 1_700_000_000_000 });
    expect(legacyDatm.crs?.Name).toBe('EPSG:27700');
    expect(legacyDatm.crs?.VerticalDatum).toBeUndefined();
    expect(legacyDatm.warnings.some((w) => w.code === 'AGS4_LEGACY_LOCAL_DATUM')).toBe(true);

    // 1d. Official LOCA_GREF=LOCAL and arbitrary local LOCA_LREF do not emit a fake IfcProjectedCRS.
    const grefLocal = ags4ToIfc(
      [
        '"GROUP","LOCA"',
        '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GREF","LOCA_GL"',
        '"UNIT","","m","m","","m"',
        '"TYPE","ID","2DP","2DP","X","2DP"',
        '"DATA","BH01","100.00","200.00","LOCAL","10.00"',
      ].join('\n'),
      { timestampMs: 1_700_000_000_000 },
    );
    expect(grefLocal.crs).toBeNull();
    expect(grefLocal.warnings.some((w) => w.code === 'AGS4_NO_CRS')).toBe(true);

    const lrefLocal = ags4ToIfc(
      [
        '"GROUP","LOCA"',
        '"HEADING","LOCA_ID","LOCA_LOCX","LOCA_LOCY","LOCA_LREF","LOCA_LOCZ","LOCA_DATM"',
        '"UNIT","","m","m","","m",""',
        '"TYPE","ID","2DP","2DP","X","2DP","X"',
        '"DATA","BH01","10.00","20.00","Site Grid A","5.00","Anytown datum"',
      ].join('\n'),
      { timestampMs: 1_700_000_000_000 },
    );
    expect(lrefLocal.crs).toBeNull();
    expect(lrefLocal.warnings.some((w) => w.code === 'AGS4_NO_CRS')).toBe(true);

    // 2 & 3. Standard IFC4X3 pset/qto fidelity + no invented PiezometricHead.
    const converted = ags4ToIfc(SAMPLE_AGS, { sourceFileName: 'sample-investigation.ags', timestampMs: 1_700_000_000_000 });
    const store = await reopenIfc(converted.content);
    const bh01Map = converted.boreholes.find((b) => b.locaId === 'BH01')!;
    const bh01Psets = extractPropertiesOnDemand(store, bh01Map.expressId);
    const bhCommon = bh01Psets.find((p) => p.name === 'Pset_BoreholeCommon');
    expect(bhCommon?.properties.find((p) => p.name === 'GroundwaterDepth')?.value).toBeCloseTo(2.8, 6);

    const asmCommon = bh01Psets.find((p) => p.name === 'Pset_GeotechnicalAssemblyCommon');
    expect(asmCommon?.properties.find((p) => p.name === 'BoreHolePurpose')).toBeUndefined();
    expect(asmCommon?.properties.find((p) => p.name === 'Status')).toBeUndefined();
    expect(converted.content).toMatch(/IFCPROPERTYSINGLEVALUE\('Methodology',\$,IFCTEXT\(/);
    expect(converted.content).toMatch(/IFCPROPERTYSINGLEVALUE\('Limitations',\$,IFCTEXT\(/);

    const clayPsets = extractPropertiesOnDemand(store, bh01Map.strata[2].expressId);
    const clayCommon = clayPsets.find((p) => p.name === 'Pset_GeotechnicalStratumCommon')!;
    expect(clayCommon.properties.find((p) => p.name === 'PiezometricHead')).toBeUndefined();
    expect(clayCommon.properties.find((p) => p.name === 'Status')).toBeUndefined();

    const bhQsets = extractQuantitiesOnDemand(store, bh01Map.expressId);
    expect(bhQsets.find((q) => q.name === 'Qto_BoreholeBaseQuantities')).toBeUndefined();
    expect(bhQsets.find((q) => q.name === 'AGS4_BoreholeQuantities')).toBeDefined();

    const clayQsets = extractQuantitiesOnDemand(store, bh01Map.strata[2].expressId);
    expect(clayQsets.find((q) => q.name === 'Qto_GeotechnicalStratumBaseQuantities')).toBeUndefined();
    const volQto = clayQsets.find((q) => q.name === 'Qto_VolumetricStratumBaseQuantities')!;
    expect(volQto.quantities.find((q) => q.name === 'PlanArea')?.value).toBeCloseTo(Math.PI * 0.1 * 0.1, 6);
    expect(volQto.quantities.find((q) => q.name === 'Volume')?.value).toBeCloseTo(Math.PI * 0.1 * 0.1 * 7.8, 5);

    // 4. Test row with only SAMP_TYPE (no SAMP_ID/SAMP_REF/SAMP_TOP) must NOT grab first sample's depth.
    const typeOnlyTest = extractAgs4GroundData(parseAgs4([
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_LOCX","LOCA_LOCY","LOCA_LOCZ","LOCA_FDEP"',
      '"UNIT","","m","m","m","m"',
      '"TYPE","ID","2DP","2DP","2DP","2DP"',
      '"DATA","BH01","0","0","10","10"',
      '"GROUP","SAMP"',
      '"HEADING","LOCA_ID","SAMP_TOP","SAMP_REF","SAMP_TYPE","SAMP_ID"',
      '"UNIT","","m","","",""',
      '"TYPE","ID","2DP","X","PA","ID"',
      '"DATA","BH01","2.50","1","U100","S1"',
      '"DATA","BH01","6.00","2","U100","S2"',
      '"GROUP","LNMC"',
      '"HEADING","LOCA_ID","SAMP_TYPE","LNMC_MC"',
      '"UNIT","","","%"',
      '"TYPE","ID","PA","1DP"',
      '"DATA","BH01","U100","21.0"',
    ].join('\n')));
    expect(typeOnlyTest.tests[0].matchedSampleIndex).toBeUndefined();
    expect(typeOnlyTest.tests[0].depth).toBeUndefined();
  });

  describe('one level column for all local-grid boreholes', () => {
    const localLevels = (...rows: Array<[locz: string, gl: string]>) => [
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_LOCX","LOCA_LOCY","LOCA_LOCZ","LOCA_GL","LOCA_FDEP"',
      '"UNIT","","m","m","m","m","m"',
      '"TYPE","ID","2DP","2DP","2DP","2DP","2DP"',
      ...rows.map(([locz, gl], i) => `"DATA","BH0${i + 1}","${i * 10}","20.00","${locz}","${gl}","5.00"`),
    ].join('\n');

    it('refuses boreholes that mix LOCA_LOCZ and LOCA_GL', () => {
      let caught: unknown;
      try {
        ags4ToIfc(localLevels(['100.00', ''], ['', '14.20']));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Ags4Error);
      expect(caught).toMatchObject({ code: 'CONFLICTING_CRS' });
    });

    it.each([
      ['LOCA_LOCZ', 'both columns are complete', [['106.63', '16.23'], ['107.00', '16.60']], [106.63, 107]],
      ['LOCA_GL', 'only LOCA_GL is complete', [['106.63', '16.23'], ['', '16.60']], [16.23, 16.6]],
      ['LOCA_LOCZ', 'only LOCA_LOCZ is used', [['106.63', ''], ['107.00', '']], [106.63, 107]],
    ] as Array<[string, string, Array<[string, string]>, number[]]>)('uses %s when %s', async (source, _case, rows, levels) => {
      const result = ags4ToIfc(localLevels(...rows));
      expect(result.boreholes.map((b) => b.localCoordinates[2])).toEqual(levels);
      const store = await reopenIfc(result.content);
      for (const bh of result.boreholes) {
        const location = extractPropertiesOnDemand(store, bh.expressId).find((p) => p.name === 'AGS4_Location')!;
        expect(location.properties.find((p) => p.name === 'GroundLevelSource')?.value).toBe(source);
      }
    });
  });

  it('warns on extra PROJ/TRAN rows', () => {
    const multiHeader = [
      '"GROUP","PROJ"',
      '"HEADING","PROJ_ID","PROJ_NAME"',
      '"UNIT","",""',
      '"TYPE","ID","X"',
      '"DATA","P1","Primary"',
      '"DATA","P2","Secondary"',
      '"GROUP","TRAN"',
      '"HEADING","TRAN_ISNO","TRAN_AGS"',
      '"UNIT","",""',
      '"TYPE","X","X"',
      '"DATA","1","4.1"',
      '"DATA","2","4.1"',
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL"',
      '"UNIT","","m","m","m"',
      '"TYPE","ID","2DP","2DP","2DP"',
      '"DATA","BH1","10","20","5"',
    ].join('\n');

    const result = ags4ToIfc(multiHeader, { timestampMs: 1_700_000_000_000 });
    const headerWarnings = result.warnings.filter((w) => w.code === 'AGS4_MULTIPLE_HEADER_ROWS');
    expect(headerWarnings.map((w) => w.group)).toEqual(['PROJ', 'TRAN']);
  });

  it('emits a borehole body solid when a borehole has no GEOL strata', async () => {
    const noGeol = [
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL","LOCA_FDEP"',
      '"UNIT","","m","m","m","m"',
      '"TYPE","ID","2DP","2DP","2DP","2DP"',
      '"DATA","BH-EMPTY","10.00","20.00","5.00","8.00"',
    ].join('\n');

    const result = ags4ToIfc(noGeol, { defaultDiameterMeters: 0.2, timestampMs: 1_700_000_000_000 });
    expect(result.coverage.boreholes).toBe(1);
    expect(result.coverage.strata).toBe(0);
    const store = await reopenIfc(result.content);
    const boreholes = store.entityIndex.byType.get('IFCBOREHOLE') ?? [];
    expect(boreholes).toHaveLength(1);
    expect(store.entityIndex.byType.get('IFCEXTRUDEDAREASOLID')).toHaveLength(1);
    const bodySolid = inspectProductBodySolid(store, boreholes[0]);
    expect(bodySolid.radius).toBeCloseTo(0.1, 6);
    expect(bodySolid.depth).toBeCloseTo(8, 6);
    expect(bodySolid.direction).toEqual([0, 0, 1]);
    expect(bodySolid.placement).toEqual([10, 20, 5]);
    expect(bodySolid.solidPosition).toEqual([0, 0, -8]);
  });

  it('refuses invalid ground data with specific named Ags4Error codes', () => {
    const expectCode = (ags: string, code: string) => {
      try {
        ags4ToIfc(ags);
        expect.unreachable(`Expected Ags4Error(${code})`);
      } catch (err) {
        expect(err).toBeInstanceOf(Ags4Error);
        expect((err as Ags4Error).code).toBe(code);
      }
    };

    // No LOCA group
    expectCode(
      ['"GROUP","PROJ"', '"HEADING","PROJ_ID"', '"UNIT",""', '"TYPE","ID"', '"DATA","P1"'].join('\n'),
      'NO_BOREHOLES',
    );

    // Missing coordinates
    expectCode(
      ['"GROUP","LOCA"', '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN"', '"UNIT","","m","m"', '"TYPE","ID","2DP","2DP"', '"DATA","BH1","",""'].join('\n'),
      'INVALID_COORDINATES',
    );

    // Unsupported length unit on coordinates
    expectCode(
      ['"GROUP","LOCA"', '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN"', '"UNIT","","furlong","furlong"', '"TYPE","ID","2DP","2DP"', '"DATA","BH1","10","20"'].join('\n'),
      'UNSUPPORTED_UNIT',
    );

    // Inverted GEOL depth (base <= top)
    expectCode(
      [
        '"GROUP","LOCA"', '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL"', '"UNIT","","m","m","m"', '"TYPE","ID","2DP","2DP","2DP"', '"DATA","BH1","10","20","5"',
        '"GROUP","GEOL"', '"HEADING","LOCA_ID","GEOL_TOP","GEOL_BASE"', '"UNIT","","m","m"', '"TYPE","ID","2DP","2DP"', '"DATA","BH1","5.0","2.0"',
      ].join('\n'),
      'INVALID_DEPTH',
    );

    // Conflicting CRS across boreholes
    expectCode(
      [
        '"GROUP","LOCA"', '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GREF"', '"UNIT","","m","m",""', '"TYPE","ID","2DP","2DP","X"',
        '"DATA","BH1","10","20","EPSG:27700"',
        '"DATA","BH2","30","40","EPSG:2056"',
      ].join('\n'),
      'CONFLICTING_CRS',
    );

    // Mixed National and Local coordinate rows in one LOCA table
    expectCode(
      [
        '"GROUP","LOCA"',
        '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GREF","LOCA_LOCX","LOCA_LOCY","LOCA_LREF"',
        '"UNIT","","m","m","","m","m",""',
        '"TYPE","ID","2DP","2DP","X","2DP","2DP","X"',
        '"DATA","BH01","530120.50","180450.25","OSGB36","","",""',
        '"DATA","BH02","","","","10.00","20.00",""',
      ].join('\n'),
      'CONFLICTING_CRS',
    );

    // Conflicting national vertical datums across boreholes
    expectCode(
      [
        '"GROUP","LOCA"',
        '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL","LOCA_NATD"',
        '"UNIT","","m","m","m",""',
        '"TYPE","ID","2DP","2DP","2DP","X"',
        '"DATA","BH01","10","20","5","ODN"',
        '"DATA","BH02","30","40","6","MSL"',
      ].join('\n'),
      'CONFLICTING_CRS',
    );
  });

  it('handles a large-ish ground investigation (250 boreholes, 1,500 strata) and reopens cleanly', async () => {
    const lines: string[] = [
      '"GROUP","PROJ"',
      '"HEADING","PROJ_ID","PROJ_NAME"',
      '"UNIT","",""',
      '"TYPE","ID","X"',
      '"DATA","CORRIDOR-1","Rail Corridor GI"',
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GREF","LOCA_GL","LOCA_FDEP"',
      '"UNIT","","m","m","","m","m"',
      '"TYPE","ID","2DP","2DP","X","2DP","2DP"',
    ];
    const boreholeCount = 250;
    const layersPerHole = 6;
    for (let i = 0; i < boreholeCount; i += 1) {
      const id = `BH${String(i + 1).padStart(3, '0')}`;
      lines.push(`"DATA","${id}","${(500000 + i * 25).toFixed(2)}","${(180000 + (i % 10) * 15).toFixed(2)}","EPSG:27700","${(20 + (i % 5) * 0.5).toFixed(2)}","18.00"`);
    }
    lines.push(
      '"GROUP","GEOL"',
      '"HEADING","LOCA_ID","GEOL_TOP","GEOL_BASE","GEOL_GEOL","GEOL_DESC"',
      '"UNIT","","m","m","",""',
      '"TYPE","ID","2DP","2DP","PA","X"',
    );
    const codes = ['MG', 'ALV', 'SAND', 'LC', 'GRAV', 'CHK'];
    for (let i = 0; i < boreholeCount; i += 1) {
      const id = `BH${String(i + 1).padStart(3, '0')}`;
      for (let l = 0; l < layersPerHole; l += 1) {
        lines.push(`"DATA","${id}","${(l * 3).toFixed(2)}","${((l + 1) * 3).toFixed(2)}","${codes[l]}","Layer ${l + 1} ${codes[l]}"`);
      }
    }
    lines.push(
      '"GROUP","ISPT"',
      '"HEADING","LOCA_ID","ISPT_TOP","ISPT_NVAL"',
      '"UNIT","","m",""',
      '"TYPE","ID","2DP","0DP"',
    );
    for (let i = 0; i < boreholeCount; i += 1) {
      const id = `BH${String(i + 1).padStart(3, '0')}`;
      lines.push(`"DATA","${id}","4.50","${10 + (i % 30)}"`);
      lines.push(`"DATA","${id}","10.50","${20 + (i % 25)}"`);
    }
    lines.push(
      '"GROUP","WSTG"',
      '"HEADING","LOCA_ID","WSTG_DPTH"',
      '"UNIT","","m"',
      '"TYPE","ID","2DP"',
    );
    for (let i = 0; i < boreholeCount; i += 1) {
      const id = `BH${String(i + 1).padStart(3, '0')}`;
      lines.push(`"DATA","${id}","3.20"`);
    }

    const result = ags4ToIfc(lines.join('\n'), { timestampMs: 1_700_000_000_000 });
    expect(result.coverage.boreholes).toBe(boreholeCount);
    expect(result.coverage.strata).toBe(boreholeCount * layersPerHole);
    expect(result.coverage.tests).toBe(boreholeCount * 2);
    expect(result.coverage.waterStrikes).toBe(boreholeCount);

    const store = await reopenIfc(result.content);
    expect(store.entityIndex.byType.get('IFCBOREHOLE')?.length).toBe(boreholeCount);
    expect(store.entityIndex.byType.get('IFCGEOTECHNICALSTRATUM')?.length).toBe(boreholeCount * layersPerHole);
  });

  it('rejects geotechnical authoring on non-IFC4X3 creators', () => {
    const ifc4 = new IfcCreator({ Name: 'IFC4 Project', Schema: 'IFC4' });
    expect(() => ifc4.geotechnical().addBorehole({ Name: 'BH1', Location: [0, 0, 0] }))
      .toThrow(/IFC4X3/);
  });

  it('warns on filled unwritten columns and skipped rows with missing required values (r5056278965)', () => {
    const ags = [
      '"GROUP","PROJ"',
      '"HEADING","PROJ_ID","PROJ_NAME","PROJ_MEMO"',
      '"UNIT","","",""',
      '"TYPE","ID","X","X"',
      '"DATA","P1","Site","Important memo not written to IFC"',
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL","LOCA_CUSTOM"',
      '"UNIT","","m","m","m",""',
      '"TYPE","ID","2DP","2DP","2DP","X"',
      '"DATA","BH1","10","20","5","extra-value"',
      '"GROUP","SAMP"',
      '"HEADING","LOCA_ID","SAMP_TOP","SAMP_REF"',
      '"UNIT","","m",""',
      '"TYPE","ID","2DP","X"',
      '"DATA","BH1","","S-NO-TOP"',
      '"GROUP","WSTG"',
      '"HEADING","LOCA_ID","WSTG_DPTH"',
      '"UNIT","","m"',
      '"TYPE","ID","2DP"',
      '"DATA","BH1",""',
    ].join('\n');

    const result = ags4ToIfc(ags, { timestampMs: 1_700_000_000_000 });
    const unwritten = result.warnings.filter((w) => w.code === 'AGS4_UNWRITTEN_COLUMNS');
    expect(unwritten.some((w) => w.group === 'PROJ' && w.message.includes('PROJ_MEMO'))).toBe(true);
    expect(unwritten.some((w) => w.group === 'LOCA' && w.message.includes('LOCA_CUSTOM'))).toBe(true);

    const skipped = result.warnings.filter((w) => w.code === 'AGS4_SKIPPED_ROWS');
    expect(skipped.some((w) => w.group === 'SAMP' && w.message.includes('SAMP_TOP') && w.message.includes('1 row'))).toBe(true);
    expect(skipped.some((w) => w.group === 'WSTG' && w.message.includes('WSTG_DPTH') && w.message.includes('1 row'))).toBe(true);
  });

  it('includes the source line number in numeric/empty layer errors (r5056278977)', () => {
    const ags = [
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL"',
      '"UNIT","","m","m","m"',
      '"TYPE","ID","2DP","2DP","2DP"',
      '"DATA","BH1","10","20","5"',
      '"GROUP","GEOL"',
      '"HEADING","LOCA_ID","GEOL_TOP","GEOL_BASE"',
      '"UNIT","","m","m"',
      '"TYPE","ID","2DP","2DP"',
      '"DATA","BH1","0.0",""',
    ].join('\n');

    try {
      ags4ToIfc(ags);
      expect.unreachable('Expected Ags4Error(INVALID_NUMBER)');
    } catch (err) {
      expect(err).toBeInstanceOf(Ags4Error);
      const agsErr = err as Ags4Error;
      expect(agsErr.code).toBe('INVALID_NUMBER');
      expect(agsErr.line).toBe(10);
      expect(agsErr.message).toContain('line 10');
    }
  });

  it('resolves SAMP_ID-only lab tests without LOCA_ID, classifies NO RECOVERY as NOTDEFINED, skips bad orphan HDIA, and avoids repeating StratumGlobalIds across strata', async () => {
    const ags = [
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL"',
      '"UNIT","","m","m","m"',
      '"TYPE","ID","2DP","2DP","2DP"',
      '"DATA","BH1","10","20","5"',
      '"GROUP","HDIA"',
      '"HEADING","LOCA_ID","HDIA_DIAM"',
      '"UNIT","","mm"',
      '"TYPE","ID","0DP"',
      '"DATA","BH1","200"',
      '"DATA","ORPHAN","-5"',
      '"GROUP","GEOL"',
      '"HEADING","LOCA_ID","GEOL_TOP","GEOL_BASE","GEOL_GEOL","GEOL_DESC"',
      '"UNIT","","m","m","",""',
      '"TYPE","ID","2DP","2DP","PA","X"',
      '"DATA","BH1","0.0","2.0","LC","CLAY; no recovery"',
      '"DATA","BH1","2.0","4.0","LC","Stiff CLAY"',
      '"GROUP","SAMP"',
      '"HEADING","LOCA_ID","SAMP_TOP","SAMP_BASE","SAMP_ID"',
      '"UNIT","","m","m",""',
      '"TYPE","ID","2DP","2DP","ID"',
      '"DATA","BH1","0.5","3.5","BH1-S1"',
      '"GROUP","LNMC"',
      '"HEADING","LOCA_ID","SAMP_ID","LNMC_MC"',
      '"UNIT","","","%"',
      '"TYPE","ID","ID","0DP"',
      '"DATA","","BH1-S1","24"',
    ].join('\n');

    const result = ags4ToIfc(ags, { timestampMs: 1_700_000_000_000 });
    expect(result.boreholes[0].strata[0].predefinedType).toBe('NOTDEFINED');
    expect(result.coverage.tests).toBe(1);
    expect(result.warnings.some((w) => w.code === 'AGS4_ORPHAN_ROW' && w.group === 'HDIA')).toBe(true);

    const store = await reopenIfc(result.content);
    const bhProps = extractPropertiesOnDemand(store, result.boreholes[0].expressId);
    const bhSamples = bhProps.find((p) => p.name === 'AGS4_Samples')!;
    expect(bhSamples.properties.find((p) => p.name === 'Sample_1_StratumGlobalIds')?.value).toContain(result.boreholes[0].strata[0].globalId);
    expect(bhProps.find((p) => p.name === 'AGS4_Tests_LNMC')?.properties.find((p) => p.name === 'Test_1_LNMC_MC')?.value).toBe(24);
    // Stratum-level AGS4_Samples does not repeat the full _StratumGlobalIds list (avoids O(samples * strata^2)).
    const s0Samples = extractPropertiesOnDemand(store, result.boreholes[0].strata[0].expressId)
      .find((p) => p.name === 'AGS4_Samples')!;
    expect(s0Samples.properties.some((p) => p.name === 'Sample_1_StratumGlobalIds')).toBe(false);
  });

  it('validates and reserves explicit GlobalIds in geotechnical creator emitters', () => {
    const dupGuid = '0000000000000000000BH1';
    const freshGuid = '0000000000000000000B99';
    let calls = 0;
    let armCollision = false;
    let collisionReturned = false;
    let freshReturned = false;
    const creator = new IfcCreator({
      Name: 'Geo GUID Check',
      Schema: 'IFC4X3',
      GuidSource: () => {
        if (armCollision) {
          armCollision = false;
          collisionReturned = true;
          return dupGuid;
        }
        if (collisionReturned && !freshReturned) {
          freshReturned = true;
          return freshGuid;
        }
        calls += 1;
        return `0000000000000000000A${String(calls).padStart(2, '0')}`;
      },
    });
    const geo = creator.geotechnical();
    expect(() => geo.addBorehole({ Name: 'Bad', GlobalId: 'BH1', Location: [0, 0, 0] })).toThrow(/invalid explicit GlobalId/i);
    const first = geo.addBorehole({ Name: 'BH1', GlobalId: dupGuid, Location: [0, 0, 0] });
    expect(first.globalId).toBe(dupGuid);
    expect(() => geo.addBorehole({ Name: 'BH2', GlobalId: dupGuid, Location: [1, 0, 0] })).toThrow(/duplicate GlobalId/i);
    // Arm a one-shot `dupGuid` immediately before the auto-generated borehole so collision recovery actually fires.
    armCollision = true;
    const auto = geo.addBorehole({ Name: 'BH3', Location: [2, 0, 0] });
    expect(collisionReturned).toBe(true);
    expect(freshReturned).toBe(true);
    expect(auto.globalId).toBe(freshGuid);
  });

  it('classifies GEOL rows with blank GEOL_GEOL and blank GEOL_DESC as NOTDEFINED', async () => {
    const blankGeol = [
      '"GROUP","LOCA"',
      '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GL","LOCA_FDEP"',
      '"UNIT","","m","m","m","m"',
      '"TYPE","ID","2DP","2DP","2DP","2DP"',
      '"DATA","BH1","0","0","10","4"',
      '"GROUP","GEOL"',
      '"HEADING","LOCA_ID","GEOL_TOP","GEOL_BASE","GEOL_GEOL","GEOL_DESC"',
      '"UNIT","","m","m","",""',
      '"TYPE","ID","2DP","2DP","PA","X"',
      '"DATA","BH1","0.00","2.00","",""',
      '"DATA","BH1","2.00","4.00","CLAY","Firm clay"',
    ].join('\n');

    const extracted = extractAgs4GroundData(parseAgs4(blankGeol));
    expect(extracted.strata.map((s) => s.predefinedType)).toEqual(['NOTDEFINED', 'SOLID']);

    const res = ags4ToIfc(blankGeol, { timestampMs: 1_700_000_000_000 });
    const store = await reopenIfc(res.content);
    const extractor = new EntityExtractor(store.source);
    const types = res.boreholes[0].strata.map((s) => extractor.extractEntity(store.entityIndex.byId.get(s.expressId)!)?.attributes[8]);
    expect(types).toEqual(['.NOTDEFINED.', '.SOLID.']);
  });
});
