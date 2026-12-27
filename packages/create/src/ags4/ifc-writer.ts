/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * AGS 4 ground investigation -> IFC4X3 STEP converter.
 *
 * Reads AGS 4 text, bytes, or a pre-parsed `Ags4Document` and emits an
 * IFC4X3 (`IFC4X3_ADD2`) STEP file containing:
 * - `IfcBorehole` instances contained in `IfcSite` (`IfcRelContainedInSpatialStructure`)
 *   with 3D axis curves (and cylinder bodies when no strata exist)
 * - `IfcGeotechnicalStratum` cylindrical layer solids placed relative to and
 *   aggregated under their parent `IfcBorehole` (`IfcRelAggregates`), with
 *   materials (`IfcRelAssociatesMaterial`), geology colors, and base quantities
 * - `IfcProjectedCRS` + `IfcMapConversion` when a CRS is declared or provided
 * - Structured property sets for location, geology, samples, tests, water levels,
 *   and site-level investigation provenance (including every unused AGS 4 group)
 */

import { uuidFromSeed, uuidToIfcGuid } from '@ifc-lite/encoding';
import { IfcCreator } from '../ifc-creator.js';
import { parseAgs4 } from './parser.js';
import { extractAgs4GroundData } from './extract.js';
import { resolveAgs4Crs } from './crs.js';
import {
  buildBoreholeCommonPset,
  buildBoreholeIfcCommonPset,
  buildBoreholeLocationPset,
  buildSamplesPset,
  buildSiteInvestigationPset,
  buildStratumCommonPset,
  buildStratumGeologyPset,
  buildTestPsets,
  buildWaterLevelsPset,
  stratumColor,
  stratumMaterialName,
} from './ifc-psets.js';
import type {
  Ags4BoreholeMapping,
  Ags4Document,
  Ags4Stratum,
  Ags4StratumMapping,
  Ags4ToIfcOptions,
  Ags4ToIfcResult,
} from './types.js';

function indexByOwner<T extends { locaId: string; matchedStratumIndices: readonly number[] }>(
  items: readonly T[],
): { byBorehole: Map<string, T[]>; byStratum: Map<number, T[]> } {
  const byBorehole = new Map<string, T[]>();
  const byStratum = new Map<number, T[]>();
  for (const item of items) {
    const bhList = byBorehole.get(item.locaId);
    if (bhList) bhList.push(item);
    else byBorehole.set(item.locaId, [item]);
    for (const sIdx of item.matchedStratumIndices) {
      const sList = byStratum.get(sIdx);
      if (sList) sList.push(item);
      else byStratum.set(sIdx, [item]);
    }
  }
  return { byBorehole, byStratum };
}

/** Deterministic IFC GlobalId derived from an AGS 4 entity seed key. */
export function ags4GlobalId(seed: string): string {
  return uuidToIfcGuid(uuidFromSeed(seed));
}

function deterministicGuidSource(seed: string): () => string {
  let ordinal = 0;
  return () => {
    ordinal += 1;
    return ags4GlobalId(`ags4-ifc:${seed}:${ordinal}`);
  };
}

function isAgs4Document(input: string | Uint8Array | Ags4Document): input is Ags4Document {
  return input !== null && typeof input === 'object' && !(input instanceof Uint8Array) && 'groups' in input && 'groupOrder' in input;
}

function stratumDisplayName(stratum: Ags4Stratum): string {
  const code = stratum.geologyCode ?? stratum.formation ?? stratum.legendCode;
  const range = `${stratum.topDepth.toFixed(2)}-${stratum.baseDepth.toFixed(2)}m`;
  return code ? `${stratum.locaId} ${code} (${range})` : `${stratum.locaId} Stratum (${range})`;
}

/**
 * Convert an AGS 4 ground investigation file (text, bytes, or parsed document)
 * into an IFC4X3 STEP model.
 */
export function ags4ToIfc(
  input: string | Uint8Array | Ags4Document,
  options: Ags4ToIfcOptions = {},
): Ags4ToIfcResult {
  const doc = isAgs4Document(input) ? input : parseAgs4(input, { limits: options.limits });
  const extracted = extractAgs4GroundData(doc, options);
  const warnings = [...extracted.warnings];

  const crs = resolveAgs4Crs(
    extracted.boreholes,
    extracted.declaredCrs,
    options.crs,
    options.rebaseCoordinates !== false,
    warnings,
  );

  const seed = options.sourceHash
    ?? options.sourceFileName
    ?? extracted.project.projectId
    ?? extracted.project.name
    ?? 'ags4';

  const projectName = extracted.project.name
    ?? extracted.project.projectId
    ?? options.sourceFileName
    ?? 'Ground Investigation';
  const projectDesc = extracted.project.location
    ?? extracted.transmission.description
    ?? `Derived from AGS 4 ground investigation data${extracted.transmission.agsVersion ? ` (AGS ${extracted.transmission.agsVersion})` : ''}`;

  const creator = new IfcCreator({
    Schema: 'IFC4X3',
    Name: projectName,
    Description: projectDesc,
    LengthUnit: 'METRE',
    ...(options.timestampMs === undefined ? {} : { Timestamp: options.timestampMs }),
    ...(options.Author === undefined ? {} : { Author: options.Author }),
    ...(options.Organization === undefined
      ? (extracted.transmission.producer ? { Organization: extracted.transmission.producer } : {})
      : { Organization: options.Organization }),
    GuidSource: deterministicGuidSource(seed),
  });

  if (crs) {
    creator.terrain().setGeoreferencing({
      Name: crs.Name,
      Description: crs.Description,
      GeodeticDatum: crs.GeodeticDatum,
      VerticalDatum: crs.VerticalDatum,
      MapProjection: crs.MapProjection,
      MapZone: crs.MapZone,
      Eastings: crs.Eastings,
      Northings: crs.Northings,
      OrthogonalHeight: crs.OrthogonalHeight,
      XAxisAbscissa: 1,
      XAxisOrdinate: 0,
      Scale: 1,
    });
  }

  const geo = creator.geotechnical();

  // Group child observations by borehole and by stratum index for O(1) lookup.
  const strataByBorehole = new Map<string, Ags4Stratum[]>();
  for (const s of extracted.strata) {
    const list = strataByBorehole.get(s.locaId);
    if (list) list.push(s);
    else strataByBorehole.set(s.locaId, [s]);
  }

  const { byBorehole: samplesByBorehole, byStratum: samplesByStratum } = indexByOwner(extracted.samples);
  const { byBorehole: testsByBorehole, byStratum: testsByStratum } = indexByOwner(extracted.tests);
  const { byBorehole: strikesByBorehole, byStratum: strikesByStratum } = indexByOwner(extracted.waterStrikes);
  const { byBorehole: pipesByBorehole, byStratum: pipesByStratum } = indexByOwner(extracted.waterPipes);
  const { byBorehole: monitoringByBorehole, byStratum: monitoringByStratum } = indexByOwner(extracted.waterMonitoring);

  // Pre-compute deterministic GlobalIds for all strata so boreholes and strata can cross-reference them.
  const stratumGlobalIdByIndex = new Map<number, string>();
  for (const s of extracted.strata) {
    stratumGlobalIdByIndex.set(
      s.index,
      ags4GlobalId(`ags4:${seed}:stratum:${s.locaId}:${s.index}:${s.topDepth}:${s.baseDepth}`),
    );
  }

  const originE = crs?.Eastings ?? 0;
  const originN = crs?.Northings ?? 0;
  const originH = crs?.OrthogonalHeight ?? 0;

  const boreholeMappings: Ags4BoreholeMapping[] = [];

  for (const bh of extracted.boreholes) {
    const bhStrata = strataByBorehole.get(bh.locaId) ?? [];
    const bhSamples = samplesByBorehole.get(bh.locaId) ?? [];
    const bhTests = testsByBorehole.get(bh.locaId) ?? [];
    const bhStrikes = strikesByBorehole.get(bh.locaId) ?? [];
    const bhPipes = pipesByBorehole.get(bh.locaId) ?? [];
    const bhMonitoring = monitoringByBorehole.get(bh.locaId) ?? [];

    const localCoords: [number, number, number] = [
      bh.easting - originE,
      bh.northing - originN,
      bh.groundLevel - originH,
    ];
    const worldCoords: [number, number, number] = [bh.easting, bh.northing, bh.groundLevel];
    const boreholeGlobalId = ags4GlobalId(`ags4:${seed}:borehole:${bh.locaId}`);

    const emittedBh = geo.addBorehole({
      Name: bh.locaId,
      Description: bh.remarks ?? bh.purpose ?? bh.typeDescription,
      ObjectType: bh.type,
      Tag: bh.locaId,
      GlobalId: boreholeGlobalId,
      Location: localCoords,
      Depth: bh.effectiveDepth > 0 ? bh.effectiveDepth : undefined,
      Diameter: bh.diameter,
      EmitBodySolid: bhStrata.length === 0 && bh.effectiveDepth > 0,
    });

    if (emittedBh.solidId !== undefined) {
      creator.setColor(emittedBh.boreholeId, 'BoreholeUnlogged', [0.55, 0.55, 0.58]);
    }

    let shallowestWaterDepth: number | undefined;
    for (let i = 0; i < bhStrikes.length; i += 1) {
      const d = bhStrikes[i].strikeDepth;
      if (shallowestWaterDepth === undefined || d < shallowestWaterDepth) shallowestWaterDepth = d;
    }

    const bhAssemblyPset = buildBoreholeCommonPset(bh);
    if (bhAssemblyPset) creator.addIfcPropertySet(emittedBh.boreholeId, bhAssemblyPset);
    const bhIfcCommonPset = buildBoreholeIfcCommonPset(shallowestWaterDepth);
    if (bhIfcCommonPset) creator.addIfcPropertySet(emittedBh.boreholeId, bhIfcCommonPset);
    creator.addIfcPropertySet(emittedBh.boreholeId, buildBoreholeLocationPset(bh));

    const bhQuantities: Array<{ Name: string; Value: number; Kind: 'IfcQuantityLength' }> = [
      { Name: 'Diameter', Value: bh.diameter, Kind: 'IfcQuantityLength' },
    ];
    if (bh.effectiveDepth > 0) {
      bhQuantities.unshift({ Name: 'Length', Value: bh.effectiveDepth, Kind: 'IfcQuantityLength' });
    }
    creator.addIfcElementQuantity(emittedBh.boreholeId, {
      Name: 'AGS4_BoreholeQuantities',
      Quantities: bhQuantities,
    });

    const bhSamplesPset = buildSamplesPset(bhSamples, stratumGlobalIdByIndex);
    if (bhSamplesPset) creator.addIfcPropertySet(emittedBh.boreholeId, bhSamplesPset);
    for (const testPset of buildTestPsets(bhTests, stratumGlobalIdByIndex)) {
      creator.addIfcPropertySet(emittedBh.boreholeId, testPset);
    }
    const bhWaterPset = buildWaterLevelsPset(bhStrikes, bhMonitoring, stratumGlobalIdByIndex, bhPipes);
    if (bhWaterPset) creator.addIfcPropertySet(emittedBh.boreholeId, bhWaterPset);

    const stratumIds: number[] = [];
    const stratumMappings: Ags4StratumMapping[] = [];

    for (const stratum of bhStrata) {
      const name = stratumDisplayName(stratum);
      const sGlobalId = stratumGlobalIdByIndex.get(stratum.index)!;
      const emittedStratum = geo.addStratum(emittedBh.placementId, {
        Name: name,
        Description: stratum.description,
        ObjectType: stratum.geologyCode ?? stratum.formation ?? stratum.legendCode,
        Tag: `${bh.locaId}-${stratumIds.length + 1}`,
        GlobalId: sGlobalId,
        TopDepth: stratum.topDepth,
        BaseDepth: stratum.baseDepth,
        Diameter: bh.diameter,
        PredefinedType: stratum.predefinedType,
      });

      const color = stratumColor(stratum);
      creator.setColor(emittedStratum.stratumId, color.name, color.rgb);
      creator.addIfcMaterial(emittedStratum.stratumId, {
        Name: stratumMaterialName(stratum),
        Category: 'Geotechnical',
      });

      creator.addIfcPropertySet(
        emittedStratum.stratumId,
        buildStratumCommonPset(stratum),
      );
      creator.addIfcPropertySet(
        emittedStratum.stratumId,
        buildStratumGeologyPset(stratum, boreholeGlobalId),
      );

      const radius = bh.diameter / 2;
      const planArea = Math.PI * radius * radius;
      const volume = planArea * stratum.thickness;
      creator.addIfcElementQuantity(emittedStratum.stratumId, {
        Name: 'Qto_VolumetricStratumBaseQuantities',
        Quantities: [
          { Name: 'PlanArea', Value: planArea, Kind: 'IfcQuantityArea' },
          { Name: 'Volume', Value: volume, Kind: 'IfcQuantityVolume' },
        ],
      });
      creator.addIfcElementQuantity(emittedStratum.stratumId, {
        Name: 'AGS4_StratumQuantities',
        Quantities: [
          { Name: 'Length', Value: stratum.thickness, Kind: 'IfcQuantityLength' },
        ],
      });

      const sSamples = samplesByStratum.get(stratum.index) ?? [];
      // Emit `_StratumGlobalIds` once on the parent borehole, not repeated across every matched stratum.
      const sSamplesPset = buildSamplesPset(sSamples);
      if (sSamplesPset) creator.addIfcPropertySet(emittedStratum.stratumId, sSamplesPset);

      const sTests = testsByStratum.get(stratum.index) ?? [];
      for (const testPset of buildTestPsets(sTests)) {
        creator.addIfcPropertySet(emittedStratum.stratumId, testPset);
      }

      const sStrikes = strikesByStratum.get(stratum.index) ?? [];
      const sPipes = pipesByStratum.get(stratum.index) ?? [];
      const sMonitoring = monitoringByStratum.get(stratum.index) ?? [];
      const sWaterPset = buildWaterLevelsPset(sStrikes, sMonitoring, undefined, sPipes);
      if (sWaterPset) creator.addIfcPropertySet(emittedStratum.stratumId, sWaterPset);

      stratumIds.push(emittedStratum.stratumId);
      stratumMappings.push({
        expressId: emittedStratum.stratumId,
        globalId: emittedStratum.globalId,
        name,
        topDepth: stratum.topDepth,
        baseDepth: stratum.baseDepth,
        thickness: stratum.thickness,
        geologyCode: stratum.geologyCode,
        predefinedType: stratum.predefinedType,
      });
    }

    if (stratumIds.length > 0) {
      geo.aggregateStrata(emittedBh.boreholeId, stratumIds);
    }

    boreholeMappings.push({
      locaId: bh.locaId,
      expressId: emittedBh.boreholeId,
      globalId: emittedBh.globalId,
      worldCoordinates: worldCoords,
      localCoordinates: localCoords,
      effectiveDepth: bh.effectiveDepth,
      diameter: bh.diameter,
      strata: stratumMappings,
    });
  }

  creator.addIfcPropertySet(
    geo.siteId,
    buildSiteInvestigationPset(extracted, crs, options.sourceFileName),
  );

  const built = creator.toIfc();

  return {
    content: built.content,
    schema: 'IFC4X3',
    entities: built.entities,
    stats: built.stats,
    coverage: {
      boreholes: extracted.boreholes.length,
      strata: extracted.strata.length,
      samples: extracted.samples.length,
      tests: extracted.tests.length,
      waterStrikes: extracted.waterStrikes.length,
      waterPipes: extracted.waterPipes.length,
      waterMonitoring: extracted.waterMonitoring.length,
      unusedGroups: extracted.unusedGroups.length,
      georeferenced: crs !== null,
    },
    boreholes: boreholeMappings,
    crs,
    unusedGroups: extracted.unusedGroups,
    warnings,
  };
}
