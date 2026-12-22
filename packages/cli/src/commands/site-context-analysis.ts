/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CLI runners for site-context engineering analyses:
 * - `--earthworks`: exact analytical cut/fill volumes + optional LandXML 1.2 TIN export
 * - `--solar-shadow`: neighborhood Context-on-BIM and BIM-on-Neighbor solar shadow study
 * - `--certify-controls`: deterministic SHA-256 geodetic control-point placement receipt
 */

import { resolve } from 'node:path';
import {
  analyzeSiteSolarShadows,
  buildSunVectorStepsForDay,
  certifySiteControlPoints,
  computeSiteEarthworks,
  SiteContextFormatError,
  type ControlCertificationRequest,
  type EarthworksRequest,
  type EarthworksResult,
  type SolarShadowRequest,
} from '@ifc-lite/site-context';
import { printJson } from '../output.js';
import { assertDistinctContextOutput, readBoundedContextFile, writeDistinctContextOutput } from './site-context-file.js';

const MAX_ANALYSIS_BYTES = 32 * 1024 * 1024;
const MAX_CERTIFY_BYTES = 4 * 1024 * 1024;

interface SolarShadowCliRequest extends Omit<SolarShadowRequest, 'sun_steps'> {
  sun_steps?: SolarShadowRequest['sun_steps'];
  /** Optional ephemeris shortcut: generate sun steps automatically via `@ifc-lite/solar`. */
  ephemeris?: { date: string; latitude: number; longitude: number; step_minutes?: number };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseJsonObject(bytes: Buffer, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new SiteContextFormatError(`Invalid ${label} JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isPlainObject(parsed)) {
    throw new SiteContextFormatError(`${label} input must be a JSON object`);
  }
  return parsed;
}

function validateEarthworksRequest(raw: Record<string, unknown>): EarthworksRequest {
  if (!isPlainObject(raw.terrain) || !Array.isArray(raw.terrain.origin) || !Array.isArray(raw.terrain.positions) || !Array.isArray(raw.terrain.indices)) {
    throw new SiteContextFormatError('--earthworks input requires a terrain object with origin, positions, and indices arrays');
  }
  if (!Array.isArray(raw.pads)) {
    throw new SiteContextFormatError('--earthworks input requires a pads array');
  }
  // Checked here because --out-landxml sets the field before the core sees it.
  if (raw.include_landxml !== undefined && typeof raw.include_landxml !== 'boolean') {
    throw new SiteContextFormatError('--earthworks include_landxml must be true or false when provided');
  }
  const value: unknown = raw;
  return value as EarthworksRequest;
}

function validateSolarShadowRequest(raw: Record<string, unknown>): SolarShadowCliRequest {
  if (!Array.isArray(raw.meshes) || !Array.isArray(raw.samples)) {
    throw new SiteContextFormatError('--solar-shadow input requires meshes and samples arrays');
  }
  if (raw.sun_steps !== undefined && !Array.isArray(raw.sun_steps)) {
    throw new SiteContextFormatError('--solar-shadow sun_steps must be an array when provided');
  }
  if (raw.ephemeris !== undefined) {
    if (!isPlainObject(raw.ephemeris)
      || typeof raw.ephemeris.date !== 'string'
      || !Number.isFinite(Date.parse(raw.ephemeris.date))
      || typeof raw.ephemeris.latitude !== 'number'
      || !Number.isFinite(raw.ephemeris.latitude)
      || raw.ephemeris.latitude < -90
      || raw.ephemeris.latitude > 90
      || typeof raw.ephemeris.longitude !== 'number'
      || !Number.isFinite(raw.ephemeris.longitude)
      || raw.ephemeris.longitude < -180
      || raw.ephemeris.longitude > 180) {
      throw new SiteContextFormatError('--solar-shadow ephemeris requires a valid ISO date, latitude [-90, 90], and longitude [-180, 180]');
    }
    if (raw.ephemeris.step_minutes !== undefined && (typeof raw.ephemeris.step_minutes !== 'number' || !Number.isFinite(raw.ephemeris.step_minutes) || raw.ephemeris.step_minutes <= 0)) {
      throw new SiteContextFormatError('--solar-shadow ephemeris.step_minutes must be a positive finite number');
    }
  }
  const value: unknown = raw;
  return value as SolarShadowCliRequest;
}

function validateControlCertificationRequest(raw: Record<string, unknown>): ControlCertificationRequest {
  if (typeof raw.horizontal_crs !== 'string' || raw.horizontal_crs.length === 0) {
    throw new SiteContextFormatError('--certify-controls input requires a non-empty horizontal_crs string');
  }
  if (typeof raw.horizontal_tolerance_m !== 'number' || !Number.isFinite(raw.horizontal_tolerance_m)
    || typeof raw.vertical_tolerance_m !== 'number' || !Number.isFinite(raw.vertical_tolerance_m)) {
    throw new SiteContextFormatError('--certify-controls input requires finite horizontal_tolerance_m and vertical_tolerance_m');
  }
  if (!Array.isArray(raw.grid_digests) || !Array.isArray(raw.controls)) {
    throw new SiteContextFormatError('--certify-controls input requires grid_digests and controls arrays');
  }
  const value: unknown = raw;
  return value as ControlCertificationRequest;
}

/**
 * LandXML 1.2 requires a date and a time and the core has no clock, so fill in the current UTC
 * ones. A request that sets either is left alone; the core refuses one without the other.
 */
function withLandxmlTimestamp(request: EarthworksRequest): EarthworksRequest {
  if (!request.include_landxml || request.landxml_date !== undefined || request.landxml_time !== undefined) return request;
  const now = new Date().toISOString();
  return { ...request, landxml_date: now.slice(0, 10), landxml_time: now.slice(11, 19) };
}

export async function runEarthworksCommand(
  inputPath: string,
  outputPath: string,
  landxmlPath: string | undefined,
  jsonOutput: boolean,
): Promise<void> {
  await assertDistinctContextOutput(inputPath, outputPath);
  if (landxmlPath) {
    await assertDistinctContextOutput(inputPath, landxmlPath, '--out-landxml');
    if (resolve(outputPath) === resolve(landxmlPath)) {
      throw new RangeError('--out-landxml must be distinct from --out');
    }
  }
  const bytes = await readBoundedContextFile(inputPath, MAX_ANALYSIS_BYTES, '--earthworks');
  const request = validateEarthworksRequest(parseJsonObject(bytes, '--earthworks'));
  const result = await computeSiteEarthworks(withLandxmlTimestamp({
    ...request,
    include_landxml: Boolean(request.include_landxml || landxmlPath),
  }));
  if (landxmlPath && result.landxml_surface) {
    await writeDistinctContextOutput(inputPath, landxmlPath, Buffer.from(result.landxml_surface, 'utf8'), outputPath, '--out-landxml');
  }
  const report = {
    output: outputPath,
    ...(landxmlPath ? { landxmlOutput: landxmlPath } : {}),
    totalCutVolumeM3: result.total_cut_volume_m3,
    totalFillVolumeM3: result.total_fill_volume_m3,
    totalNetVolumeM3: result.total_net_volume_m3,
    totalBatterCutVolumeM3: result.total_batter_cut_volume_m3,
    totalBatterFillVolumeM3: result.total_batter_fill_volume_m3,
    totalCutAreaM2: result.total_cut_area_m2,
    totalFillAreaM2: result.total_fill_area_m2,
    pads: result.pads,
  };
  // With --out-landxml the surface has its own file, so the report does not repeat it.
  const reportFile = landxmlPath ? { ...result, landxml_surface: null } : result;
  await writeDistinctContextOutput(inputPath, outputPath, Buffer.from(JSON.stringify(reportFile, null, 2) + '\n', 'utf8'), landxmlPath);
  if (jsonOutput) {
    printJson(report);
    return;
  }
  process.stdout.write(
    `site-context earthworks: pads only cut=${result.total_cut_volume_m3.toFixed(2)} m³ fill=${result.total_fill_volume_m3.toFixed(2)} m³ net=${result.total_net_volume_m3.toFixed(2)} m³ (${result.pads.length} pads); slopes around them cut=${result.total_batter_cut_volume_m3.toFixed(2)} m³ fill=${result.total_batter_fill_volume_m3.toFixed(2)} m³ -> ${outputPath}\n`,
  );
  for (const note of slopeNotes(result.pads)) process.stdout.write(`  ${note}\n`);
}

/** What the volumes do not show: pads without a slope somewhere, and slopes that run far out. */
function slopeNotes(pads: EarthworksResult['pads']): string[] {
  return pads.flatMap((pad) => {
    const missing = [
      ...(pad.vertical_batter_length_m > 0 ? [`along ${pad.vertical_batter_length_m.toFixed(2)} m of its edge`] : []),
      ...(pad.vertical_batter_corners > 0 ? [`at ${pad.vertical_batter_corners} of its corners`] : []),
    ];
    return [
      ...(missing.length > 0 ? [`pad ${pad.id}: no slope fits ${missing.join(' and ')}, the ground stands vertical there`] : []),
      ...(pad.batter_footprint_width_m > 2 * pad.batter_edge_width_m
        ? [`pad ${pad.id}: slopes reach ${pad.batter_footprint_width_m.toFixed(2)} m around a corner, ${pad.batter_edge_width_m.toFixed(2)} m along the edges`]
        : []),
    ];
  });
}

export async function runSolarShadowCommand(
  inputPath: string,
  outputPath: string,
  jsonOutput: boolean,
): Promise<void> {
  await assertDistinctContextOutput(inputPath, outputPath);
  const bytes = await readBoundedContextFile(inputPath, MAX_ANALYSIS_BYTES, '--solar-shadow');
  const raw = validateSolarShadowRequest(parseJsonObject(bytes, '--solar-shadow'));
  const sunSteps = raw.sun_steps && raw.sun_steps.length > 0
    ? raw.sun_steps
    : raw.ephemeris
      ? buildSunVectorStepsForDay(
          new Date(raw.ephemeris.date),
          raw.ephemeris.latitude,
          raw.ephemeris.longitude,
          raw.ephemeris.step_minutes ?? 30,
        )
      : [];
  const result = await analyzeSiteSolarShadows({
    meshes: raw.meshes,
    samples: raw.samples,
    sun_steps: sunSteps,
    max_allowed_neighbor_loss_hours: raw.max_allowed_neighbor_loss_hours,
  });
  await writeDistinctContextOutput(inputPath, outputPath, Buffer.from(JSON.stringify(result, null, 2) + '\n', 'utf8'));
  const flagged = result.owners.filter((o) => o.exceeds_threshold).map((o) => o.owner_id);
  const report = {
    output: outputPath,
    totalSunSteps: result.total_sun_steps,
    totalPossibleHours: result.total_possible_hours,
    owners: result.owners,
    exceededThresholdOwners: flagged,
  };
  if (jsonOutput) {
    printJson(report);
    return;
  }
  process.stdout.write(
    `site-context solar-shadow: ${result.samples.length} samples, ${result.total_sun_steps} steps, ${flagged.length} threshold exceedance(s) -> ${outputPath}\n`,
  );
}

export async function runCertifyControlsCommand(
  inputPath: string,
  outputPath: string,
  jsonOutput: boolean,
): Promise<void> {
  await assertDistinctContextOutput(inputPath, outputPath);
  const bytes = await readBoundedContextFile(inputPath, MAX_CERTIFY_BYTES, '--certify-controls');
  const request = validateControlCertificationRequest(parseJsonObject(bytes, '--certify-controls'));
  const receipt = await certifySiteControlPoints(request);
  await writeDistinctContextOutput(inputPath, outputPath, Buffer.from(JSON.stringify(receipt, null, 2) + '\n', 'utf8'));
  if (!receipt.passed) {
    process.exitCode = 1;
  }
  const report = {
    output: outputPath,
    passed: receipt.passed,
    receiptSha256: receipt.receipt_sha256,
    horizontalRmseM: receipt.horizontal_rmse_m,
    verticalRmseM: receipt.vertical_rmse_m,
    maxHorizontalErrorM: receipt.max_horizontal_error_m,
    maxVerticalErrorM: receipt.max_vertical_error_m,
    controlCount: receipt.control_count,
  };
  if (jsonOutput) {
    printJson(report);
    return;
  }
  process.stdout.write(
    `site-context certify-controls: ${receipt.passed ? 'PASSED' : 'FAILED'} (${receipt.control_count} controls, hRMSE=${receipt.horizontal_rmse_m.toFixed(4)}m, vRMSE=${receipt.vertical_rmse_m.toFixed(4)}m, sha256=${receipt.receipt_sha256.slice(0, 16)}...) -> ${outputPath}\n`,
  );
}
