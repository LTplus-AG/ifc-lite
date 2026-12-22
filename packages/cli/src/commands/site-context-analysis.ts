/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CLI runners for site-context engineering analyses:
 * - `--solar-shadow`: neighborhood Context-on-BIM and BIM-on-Neighbor solar shadow study
 * - `--certify-controls`: deterministic SHA-256 geodetic control-point placement receipt
 */

import {
  analyzeSiteSolarShadows,
  buildSunVectorStepsForDay,
  certifySiteControlPoints,
  SiteContextFormatError,
  type ControlCertificationRequest,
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
