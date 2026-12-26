/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Property-set builders and deterministic geology color/material helpers for
 * AGS 4 -> IFC4X3 conversion.
 *
 * Every builder enforces non-empty property sets (`SET [1:?]`) and unique
 * property names (`IfcPropertySet.UniquePropertyNames`) so the emitted IFC4X3
 * passes EXPRESS schema validation cleanly.
 */

import type { PropertyDef, PropertySetDef } from '../types.js';
import { ags4FieldToPropertyDef } from './units.js';
import type {
  Ags4Borehole,
  Ags4CrsResolution,
  Ags4ExtractedData,
  Ags4MonitoringPipe,
  Ags4Sample,
  Ags4Stratum,
  Ags4TestRecord,
  Ags4WaterMonitoring,
  Ags4WaterStrike,
} from './types.js';

function textProp(name: string, value: string): PropertyDef {
  return { Name: name, NominalValue: value, Type: value.length > 255 ? 'IfcText' : 'IfcLabel' };
}

function lengthProp(name: string, meters: number): PropertyDef {
  return { Name: name, NominalValue: meters, Type: 'IfcLengthMeasure' };
}

function dedupeProps(props: readonly PropertyDef[]): PropertyDef[] {
  const seen = new Set<string>();
  const out: PropertyDef[] = [];
  for (const prop of props) {
    if (seen.has(prop.Name)) continue;
    seen.add(prop.Name);
    out.push(prop);
  }
  return out;
}

/** Deterministic RGB color `[0..1, 0..1, 0..1]` for a geotechnical stratum. */
export function stratumColor(stratum: Ags4Stratum): { name: string; rgb: [number, number, number] } {
  if (stratum.predefinedType === 'WATER') return { name: 'StratumWater', rgb: [0.22, 0.56, 0.86] };
  if (stratum.predefinedType === 'VOID') return { name: 'StratumVoid', rgb: [0.18, 0.18, 0.22] };

  const text = `${stratum.geologyCode ?? ''} ${stratum.formation ?? ''} ${stratum.description ?? ''}`.toUpperCase();
  if (/\bTOPSOIL\b|\bPEAT\b|\bORGANIC\b/.test(text)) return { name: 'StratumOrganic', rgb: [0.34, 0.24, 0.15] };
  if (/\bMADE\s+GROUND\b|\bFILL\b|\bMG\b/.test(text)) return { name: 'StratumFill', rgb: [0.52, 0.44, 0.38] };
  if (/\bCHALK\b|\bLIMESTONE\b/.test(text)) return { name: 'StratumChalk', rgb: [0.87, 0.86, 0.80] };
  if (/\bCLAY\b|\bLC\b/.test(text)) return { name: 'StratumClay', rgb: [0.58, 0.42, 0.28] };
  if (/\bSILT\b/.test(text)) return { name: 'StratumSilt', rgb: [0.68, 0.58, 0.42] };
  if (/\bSAND\b/.test(text)) return { name: 'StratumSand', rgb: [0.84, 0.72, 0.44] };
  if (/\bGRAVEL\b|\bCOBBLE\b|\bBOULDER\b/.test(text)) return { name: 'StratumGravel', rgb: [0.70, 0.62, 0.48] };
  if (/\bROCK\b|\bGRANITE\b|\bSANDSTONE\b|\bMUDSTONE\b|\bSHALE\b|\bBEDROCK\b/.test(text)) {
    return { name: 'StratumRock', rgb: [0.46, 0.48, 0.52] };
  }
  return { name: 'StratumSoil', rgb: [0.62, 0.52, 0.39] };
}

/** Material name for `IfcMaterial` assigned to an `IfcGeotechnicalStratum`. */
export function stratumMaterialName(stratum: Ags4Stratum): string {
  if (stratum.geologyCode && stratum.geologyDescription) {
    return `${stratum.geologyCode} - ${stratum.geologyDescription}`;
  }
  if (stratum.formation) return stratum.formation;
  if (stratum.geologyCode) return stratum.geologyCode;
  if (stratum.legendDescription) return stratum.legendDescription;
  if (stratum.legendCode) return `Legend ${stratum.legendCode}`;
  return stratum.description ? stratum.description.slice(0, 80) : 'Geotechnical Stratum';
}

/** Build site-level `AGS4_Investigation` provenance & summary property set. */
export function buildSiteInvestigationPset(
  data: Ags4ExtractedData,
  crs: Ags4CrsResolution | null,
  sourceFileName: string | undefined,
): PropertySetDef {
  const props: PropertyDef[] = [
    textProp('SourceFormat', 'AGS4'),
    { Name: 'BoreholeCount', NominalValue: data.boreholes.length, Type: 'IfcInteger' },
    { Name: 'StratumCount', NominalValue: data.strata.length, Type: 'IfcInteger' },
    { Name: 'SampleCount', NominalValue: data.samples.length, Type: 'IfcInteger' },
    { Name: 'TestCount', NominalValue: data.tests.length, Type: 'IfcInteger' },
    { Name: 'WaterStrikeCount', NominalValue: data.waterStrikes.length, Type: 'IfcInteger' },
    { Name: 'WaterPipeCount', NominalValue: data.waterPipes.length, Type: 'IfcInteger' },
    { Name: 'WaterMonitoringCount', NominalValue: data.waterMonitoring.length, Type: 'IfcInteger' },
    { Name: 'UnusedGroupCount', NominalValue: data.unusedGroups.length, Type: 'IfcInteger' },
  ];
  if (sourceFileName) props.push(textProp('SourceFileName', sourceFileName));
  if (data.transmission.agsVersion) props.push(textProp('TRAN_AGS', data.transmission.agsVersion));
  if (data.transmission.date) props.push(textProp('TRAN_DATE', data.transmission.date));
  if (data.transmission.producer) props.push(textProp('TRAN_PROD', data.transmission.producer));
  if (data.transmission.issueSequence) props.push(textProp('TRAN_ISNO', data.transmission.issueSequence));
  if (data.project.projectId) props.push(textProp('PROJ_ID', data.project.projectId));
  if (data.project.name) props.push(textProp('PROJ_NAME', data.project.name));
  if (data.project.location) props.push(textProp('PROJ_LOC', data.project.location));
  if (data.project.client) props.push(textProp('PROJ_CLNT', data.project.client));
  if (data.project.contractor) props.push(textProp('PROJ_CONT', data.project.contractor));
  if (data.project.engineer) props.push(textProp('PROJ_ENG', data.project.engineer));
  if (crs) props.push(textProp('ProjectedCRS', crs.Name));
  if (data.unusedGroups.length > 0) {
    props.push(textProp(
      'UnusedGroups',
      data.unusedGroups.map((u) => `${u.group}(${u.rowCount})`).join(', '),
    ));
  }
  return { Name: 'AGS4_Investigation', Properties: dedupeProps(props) };
}

/** Build IFC4X3 `Pset_BoreholeCommon` when groundwater strike depth is known. */
export function buildBoreholeIfcCommonPset(shallowestWaterDepth: number | undefined): PropertySetDef | null {
  if (shallowestWaterDepth === undefined || shallowestWaterDepth <= 0) return null;
  return {
    Name: 'Pset_BoreholeCommon',
    Properties: [{ Name: 'GroundwaterDepth', NominalValue: shallowestWaterDepth, Type: 'IfcPositiveLengthMeasure' }],
  };
}

/** Build IFC4X3 `Pset_GeotechnicalAssemblyCommon` for an `IfcBorehole` (IfcText properties only). */
export function buildBoreholeCommonPset(bh: Ags4Borehole): PropertySetDef | null {
  const props: PropertyDef[] = [];
  const method = bh.typeDescription
    ? `${bh.type ?? ''} (${bh.typeDescription})`.trim()
    : bh.type;
  if (method) props.push({ Name: 'Methodology', NominalValue: method, Type: 'IfcText' });
  if (bh.remarks) props.push({ Name: 'Limitations', NominalValue: bh.remarks, Type: 'IfcText' });
  if (props.length === 0) return null;
  return { Name: 'Pset_GeotechnicalAssemblyCommon', Properties: dedupeProps(props) };
}

/** Build `AGS4_Location` property set for an `IfcBorehole`. */
export function buildBoreholeLocationPset(bh: Ags4Borehole): PropertySetDef {
  const props: PropertyDef[] = [
    textProp('LOCA_ID', bh.locaId),
    textProp('CoordinateSource', bh.coordinateSource),
    lengthProp('Easting', bh.easting),
    lengthProp('Northing', bh.northing),
    lengthProp('GroundLevel', bh.groundLevel),
    textProp('SourceCoordinateUnit', bh.coordinateUnit),
    textProp('SourceElevationUnit', bh.elevationUnit),
    lengthProp('Diameter', bh.diameter),
    textProp('DiameterSource', bh.diameterSource),
  ];
  if (bh.groundLevelSource) props.push(textProp('GroundLevelSource', bh.groundLevelSource));
  if (bh.finalDepth !== undefined) props.push(lengthProp('LOCA_FDEP', bh.finalDepth));
  if (bh.type) props.push(textProp('LOCA_TYPE', bh.type));
  if (bh.typeDescription) props.push(textProp('LOCA_TYPE_Description', bh.typeDescription));
  if (bh.status) props.push(textProp('LOCA_STAT', bh.status));
  if (bh.gridReference) {
    props.push(textProp(bh.coordinateSource === 'National' ? 'LOCA_GREF' : 'LOCA_LREF', bh.gridReference));
  }
  // D1 / D1b: preserve secondary/partial coordinate pairs, their own column units (when declared), and alternate grid ref.
  const secondaryCoordHeadings = bh.coordinateSource === 'National'
    ? (['LOCA_LOCX', 'LOCA_LOCY', 'LOCA_LREF'] as const)
    : (['LOCA_NATE', 'LOCA_NATN', 'LOCA_GREF'] as const);
  for (const h of secondaryCoordHeadings) {
    const raw = bh.rawFields[h]?.trim();
    if (!raw) continue;
    props.push(textProp(h, raw));
    if (h === 'LOCA_LOCX' || h === 'LOCA_LOCY' || h === 'LOCA_NATE' || h === 'LOCA_NATN') {
      const unit = bh.rawFieldUnits?.[h]?.trim();
      if (unit) props.push(textProp(`${h}_Unit`, unit));
    }
  }
  const natd = bh.rawFields['LOCA_NATD']?.trim();
  const datm = bh.rawFields['LOCA_DATM']?.trim();
  if (natd) props.push(textProp('LOCA_NATD', natd));
  if (datm) props.push(textProp('LOCA_DATM', datm));
  if (bh.startDate) props.push(textProp('LOCA_STAR', bh.startDate));
  if (bh.endDate) props.push(textProp('LOCA_ENDD', bh.endDate));
  if (bh.purpose) props.push(textProp('LOCA_PURP', bh.purpose));
  if (bh.terminationReason) props.push(textProp('LOCA_TERM', bh.terminationReason));
  if (bh.remarks) props.push(textProp('LOCA_REM', bh.remarks));
  return { Name: 'AGS4_Location', Properties: dedupeProps(props) };
}

/** Build IFC4X3 `Pset_GeotechnicalStratumCommon` for an `IfcGeotechnicalStratum`. */
export function buildStratumCommonPset(stratum: Ags4Stratum): PropertySetDef {
  return {
    Name: 'Pset_GeotechnicalStratumCommon',
    Properties: [{ Name: 'IsTopographic', NominalValue: stratum.topDepth <= 1e-6, Type: 'IfcLogical' }],
  };
}

/** Build `AGS4_Geology` property set for an `IfcGeotechnicalStratum`. */
export function buildStratumGeologyPset(
  stratum: Ags4Stratum,
  boreholeGlobalId: string,
): PropertySetDef {
  const props: PropertyDef[] = [
    textProp('LOCA_ID', stratum.locaId),
    textProp('BoreholeGlobalId', boreholeGlobalId),
    lengthProp('GEOL_TOP', stratum.topDepth),
    lengthProp('GEOL_BASE', stratum.baseDepth),
    lengthProp('Thickness', stratum.thickness),
    lengthProp('TopElevation', stratum.topElevation),
    lengthProp('BaseElevation', stratum.baseElevation),
    textProp('SourceDepthUnit', stratum.depthUnit),
  ];
  if (stratum.description) props.push(textProp('GEOL_DESC', stratum.description));
  if (stratum.legendCode) props.push(textProp('GEOL_LEG', stratum.legendCode));
  if (stratum.legendDescription) props.push(textProp('GEOL_LEG_Description', stratum.legendDescription));
  if (stratum.geologyCode) props.push(textProp('GEOL_GEOL', stratum.geologyCode));
  if (stratum.geologyDescription) props.push(textProp('GEOL_GEOL_Description', stratum.geologyDescription));
  if (stratum.geologyCode2) props.push(textProp('GEOL_GEO2', stratum.geologyCode2));
  if (stratum.status) props.push(textProp('GEOL_STAT', stratum.status));
  if (stratum.bgsCode) props.push(textProp('GEOL_BGS', stratum.bgsCode));
  if (stratum.formation) props.push(textProp('GEOL_FORM', stratum.formation));
  if (stratum.remarks) props.push(textProp('GEOL_REM', stratum.remarks));
  return { Name: 'AGS4_Geology', Properties: dedupeProps(props) };
}

/** Build `AGS4_Samples` property set (used on both boreholes and matched strata). */
export function buildSamplesPset(
  samples: readonly Ags4Sample[],
  stratumGlobalIdByIndex?: ReadonlyMap<number, string>,
): PropertySetDef | null {
  if (samples.length === 0) return null;
  const props: PropertyDef[] = [
    { Name: 'SampleCount', NominalValue: samples.length, Type: 'IfcInteger' },
  ];
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    const prefix = `Sample_${i + 1}`;
    props.push(lengthProp(`${prefix}_TopDepth`, s.topDepth));
    if (s.baseDepth !== undefined) props.push(lengthProp(`${prefix}_BaseDepth`, s.baseDepth));
    if (s.reference) props.push(textProp(`${prefix}_Ref`, s.reference));
    if (s.sampleType) props.push(textProp(`${prefix}_Type`, s.sampleType));
    if (s.sampleTypeDescription) props.push(textProp(`${prefix}_TypeDescription`, s.sampleTypeDescription));
    if (s.sampleId) props.push(textProp(`${prefix}_Id`, s.sampleId));
    if (s.date) props.push(textProp(`${prefix}_Date`, s.date));
    if (s.description) props.push(textProp(`${prefix}_Description`, s.description));
    if (s.condition) props.push(textProp(`${prefix}_Condition`, s.condition));
    if (s.diameterMeters !== undefined) props.push(lengthProp(`${prefix}_Diameter`, s.diameterMeters));
    if (s.remarks) props.push(textProp(`${prefix}_Remarks`, s.remarks));
    const linkedStrata = stratumGlobalIdByIndex
      ? s.matchedStratumIndices
          .map((idx) => stratumGlobalIdByIndex.get(idx))
          .filter((id): id is string => id !== undefined)
      : [];
    if (linkedStrata.length > 0) {
      props.push(textProp(`${prefix}_StratumGlobalIds`, linkedStrata.join(', ')));
    }
  }
  return { Name: 'AGS4_Samples', Properties: dedupeProps(props) };
}

/** Build `AGS4_Tests_<GROUP>` property sets grouped by AGS 4 test group name. */
export function buildTestPsets(
  tests: readonly Ags4TestRecord[],
  stratumGlobalIdByIndex?: ReadonlyMap<number, string>,
): PropertySetDef[] {
  if (tests.length === 0) return [];
  const byGroup = new Map<string, Ags4TestRecord[]>();
  for (const t of tests) {
    const list = byGroup.get(t.group);
    if (list) list.push(t);
    else byGroup.set(t.group, [t]);
  }

  const psets: PropertySetDef[] = [];
  for (const [groupName, records] of byGroup) {
    const props: PropertyDef[] = [
      textProp('TestGroup', groupName),
      { Name: 'TestCount', NominalValue: records.length, Type: 'IfcInteger' },
    ];
    for (let i = 0; i < records.length; i += 1) {
      const rec = records[i];
      const prefix = `Test_${i + 1}`;
      if (rec.depth !== undefined) props.push(lengthProp(`${prefix}_Depth`, rec.depth));
      if (rec.sampleId) props.push(textProp(`${prefix}_SampleId`, rec.sampleId));
      if (rec.sampleRef) props.push(textProp(`${prefix}_SampleRef`, rec.sampleRef));
      for (const v of rec.values) {
        props.push(ags4FieldToPropertyDef(`${prefix}_${v.heading}`, v.rawValue, v.unit, v.agsType));
        if (v.unit.trim() !== '') {
          props.push(textProp(`${prefix}_${v.heading}_Unit`, v.unit.trim()));
        }
      }
      const linkedStrata = stratumGlobalIdByIndex
        ? rec.matchedStratumIndices
            .map((idx) => stratumGlobalIdByIndex.get(idx))
            .filter((id): id is string => id !== undefined)
        : [];
      if (linkedStrata.length > 0) {
        props.push(textProp(`${prefix}_StratumGlobalIds`, linkedStrata.join(', ')));
      }
    }
    psets.push({ Name: `AGS4_Tests_${groupName}`, Properties: dedupeProps(props) });
  }
  return psets;
}

/** Build `AGS4_WaterLevels` property set from strikes (`WSTG`/`WSTD`), pipes (`MONG`), and monitoring (`MOND`). */
export function buildWaterLevelsPset(
  strikes: readonly Ags4WaterStrike[],
  monitoring: readonly Ags4WaterMonitoring[],
  stratumGlobalIdByIndex?: ReadonlyMap<number, string>,
  pipes: readonly Ags4MonitoringPipe[] = [],
): PropertySetDef | null {
  if (strikes.length === 0 && monitoring.length === 0 && pipes.length === 0) return null;
  const props: PropertyDef[] = [
    { Name: 'WaterStrikeCount', NominalValue: strikes.length, Type: 'IfcInteger' },
    { Name: 'MonitoringPipeCount', NominalValue: pipes.length, Type: 'IfcInteger' },
    { Name: 'WaterMonitoringCount', NominalValue: monitoring.length, Type: 'IfcInteger' },
  ];

  if (strikes.length > 0) {
    const shallowest = strikes.reduce((a, b) => (b.strikeDepth < a.strikeDepth ? b : a));
    props.push(lengthProp('ShallowestStrikeDepth', shallowest.strikeDepth));
    props.push(lengthProp('ShallowestStrikeElevation', shallowest.strikeElevation));
  }

  for (let i = 0; i < strikes.length; i += 1) {
    const s = strikes[i];
    const prefix = `Strike_${i + 1}`;
    props.push(textProp(`${prefix}_Group`, s.group));
    props.push(lengthProp(`${prefix}_Depth`, s.strikeDepth));
    props.push(lengthProp(`${prefix}_Elevation`, s.strikeElevation));
    if (s.postStrikeDepth !== undefined) props.push(lengthProp(`${prefix}_PostDepth`, s.postStrikeDepth));
    if (s.postStrikeElevation !== undefined) props.push(lengthProp(`${prefix}_PostElevation`, s.postStrikeElevation));
    if (s.elapsedMinutes !== undefined) {
      props.push({ Name: `${prefix}_ElapsedMinutes`, NominalValue: s.elapsedMinutes, Type: 'IfcReal' });
    }
    if (s.dateTime) props.push(textProp(`${prefix}_DateTime`, s.dateTime));
    if (s.casingDepth !== undefined) props.push(lengthProp(`${prefix}_CasingDepth`, s.casingDepth));
    if (s.remarks) props.push(textProp(`${prefix}_Remarks`, s.remarks));
    const linkedStrata = stratumGlobalIdByIndex
      ? s.matchedStratumIndices
          .map((idx) => stratumGlobalIdByIndex.get(idx))
          .filter((id): id is string => id !== undefined)
      : [];
    if (linkedStrata.length > 0) {
      props.push(textProp(`${prefix}_StratumGlobalIds`, linkedStrata.join(', ')));
    }
  }

  for (let i = 0; i < pipes.length; i += 1) {
    const p = pipes[i];
    const prefix = `Pipe_${i + 1}`;
    if (p.pipeId) props.push(textProp(`${prefix}_Id`, p.pipeId));
    if (p.distance !== undefined) props.push(lengthProp(`${prefix}_Distance`, p.distance));
    if (p.pipeType) props.push(textProp(`${prefix}_Type`, p.pipeType));
    if (p.topDepth !== undefined) props.push(lengthProp(`${prefix}_TopDepth`, p.topDepth));
    if (p.baseDepth !== undefined) props.push(lengthProp(`${prefix}_BaseDepth`, p.baseDepth));
    const linkedStrata = stratumGlobalIdByIndex
      ? p.matchedStratumIndices
          .map((idx) => stratumGlobalIdByIndex.get(idx))
          .filter((id): id is string => id !== undefined)
      : [];
    if (linkedStrata.length > 0) {
      props.push(textProp(`${prefix}_StratumGlobalIds`, linkedStrata.join(', ')));
    }
  }

  for (let i = 0; i < monitoring.length; i += 1) {
    const m = monitoring[i];
    const prefix = `Monitoring_${i + 1}`;
    if (m.pipeId) props.push(textProp(`${prefix}_PipeId`, m.pipeId));
    if (m.pipeDistance !== undefined) props.push(lengthProp(`${prefix}_PipeDistance`, m.pipeDistance));
    if (m.monitoringType) props.push(textProp(`${prefix}_Type`, m.monitoringType));
    if (m.dateTime) props.push(textProp(`${prefix}_DateTime`, m.dateTime));
    if (m.readingMeters !== undefined) {
      props.push(lengthProp(`${prefix}_ReadingMeters`, m.readingMeters));
      props.push(textProp(`${prefix}_Reading`, m.readingValue));
      if (m.unit) props.push(textProp(`${prefix}_SourceUnit`, m.unit));
    } else {
      props.push(textProp(`${prefix}_Reading`, m.readingValue));
      if (m.unit) props.push(textProp(`${prefix}_Unit`, m.unit));
    }
    if (m.waterElevation !== undefined) props.push(lengthProp(`${prefix}_WaterElevation`, m.waterElevation));
    if (m.pipeTopDepth !== undefined) props.push(lengthProp(`${prefix}_PipeTopDepth`, m.pipeTopDepth));
    if (m.pipeBaseDepth !== undefined) props.push(lengthProp(`${prefix}_PipeBaseDepth`, m.pipeBaseDepth));
    if (m.remarks) props.push(textProp(`${prefix}_Remarks`, m.remarks));
    const linkedStrata = stratumGlobalIdByIndex
      ? m.matchedStratumIndices
          .map((idx) => stratumGlobalIdByIndex.get(idx))
          .filter((id): id is string => id !== undefined)
      : [];
    if (linkedStrata.length > 0) {
      props.push(textProp(`${prefix}_StratumGlobalIds`, linkedStrata.join(', ')));
    }
  }

  return { Name: 'AGS4_WaterLevels', Properties: dedupeProps(props) };
}
