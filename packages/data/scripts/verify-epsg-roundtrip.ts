#!/usr/bin/env tsx
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Verify the bundled EPSG index against a curated set of control points.
 *
 * For each fixture in `scripts/fixtures/epsg-control-points.json`:
 *   1. Look up the bundled proj4 definition for the EPSG code.
 *   2. Reproject the published (easting, northing) → (lon, lat).
 *   3. Reproject (lon, lat) → (easting', northing') as a round-trip check.
 *   4. Compare against the published WGS84 lat/lon. Pass if within `tolerance_m`.
 *
 * Use this script after regenerating the EPSG index to catch silent drift
 * (e.g. epsg.io changing its proj4 output, a CRS losing its +towgs84, etc).
 *
 * Usage:
 *   npx tsx scripts/verify-epsg-roundtrip.ts
 *   pnpm verify:epsg
 *
 * Exit codes:
 *   0 — all fixtures pass
 *   1 — one or more fixtures fail, OR the EPSG index couldn't be loaded
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import proj4 from 'proj4';
// Import the TypeScript source directly so this script runs without a build
// step. The `.js` suffix in the source matches NodeNext ESM resolution.
import { lookupEpsgByCode, loadEpsgIndexDatasetVersion } from '../src/epsg-index.js';

import { sanitizeProj4 } from '../../geo/src/sanitize-proj4.js';
import { verifyDatumControls } from './datum-controls.js';
import { loadEpsgIndex } from '../src/epsg-index.js';

export interface ControlPointFixture {
  epsg: string;
  name: string;
  control_point: {
    description: string;
    projected: { easting: number; northing: number };
    expected_wgs84: { lat: number; lon: number };
  };
  tolerance_m: number;
}

interface FixturesFile {
  fixtures: ControlPointFixture[];
}

const FIXTURES_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures/epsg-control-points.json',
);

export function loadFixtures(): ControlPointFixture[] {
  const raw = fs.readFileSync(FIXTURES_PATH, 'utf8');
  const parsed = JSON.parse(raw) as FixturesFile;
  if (!Array.isArray(parsed.fixtures)) {
    throw new Error('epsg-control-points.json must contain a `fixtures` array');
  }
  return parsed.fixtures;
}

/**
 * Approximate metres-per-degree at the given latitude. Used to convert
 * WGS84 lat/lon residuals to a metric distance for tolerance checks.
 * Sphere model is sufficient for tolerance checks; the WGS84 ellipsoid
 * correction is well below the ~1-10m tolerances the fixtures use.
 */
function degreesToMeters(latDeg: number, lonDeg: number, atLatDeg: number): number {
  const latRad = (atLatDeg * Math.PI) / 180;
  const mPerDegLat = 111_320;
  const mPerDegLon = 111_320 * Math.cos(latRad);
  return Math.sqrt((latDeg * mPerDegLat) ** 2 + (lonDeg * mPerDegLon) ** 2);
}

export interface FixtureResult {
  fixture: ControlPointFixture;
  pass: boolean;
  forwardErrorM: number | null;
  roundTripErrorM: number | null;
  reason?: string;
}

export async function verifyFixture(fixture: ControlPointFixture): Promise<FixtureResult> {
  const entry = await lookupEpsgByCode(fixture.epsg);
  if (!entry) {
    return {
      fixture,
      pass: false,
      forwardErrorM: null,
      roundTripErrorM: null,
      reason: `EPSG:${fixture.epsg} not present in the bundled index`,
    };
  }
  if (!entry.proj4) {
    return {
      fixture,
      pass: false,
      forwardErrorM: null,
      roundTripErrorM: null,
      reason: `EPSG:${fixture.epsg} has no proj4 string in the bundled index`,
    };
  }

  const projDef = sanitizeProj4(entry.proj4, entry.code, entry.datum).definition;
  const isGeographic = /\+proj=longlat\b/.test(projDef);

  // Forward: projected → WGS84
  let lonForward: number;
  let latForward: number;
  try {
    if (isGeographic) {
      lonForward = fixture.control_point.projected.easting;
      latForward = fixture.control_point.projected.northing;
    } else {
      const result = proj4(projDef, 'WGS84', [
        fixture.control_point.projected.easting,
        fixture.control_point.projected.northing,
      ]);
      lonForward = result[0];
      latForward = result[1];
    }
  } catch (error) {
    return {
      fixture,
      pass: false,
      forwardErrorM: null,
      roundTripErrorM: null,
      reason: `proj4 forward transform threw: ${(error as Error).message}`,
    };
  }

  const forwardLatErr = latForward - fixture.control_point.expected_wgs84.lat;
  const forwardLonErr = lonForward - fixture.control_point.expected_wgs84.lon;
  const forwardErrorM = degreesToMeters(
    forwardLatErr,
    forwardLonErr,
    fixture.control_point.expected_wgs84.lat,
  );

  // Round trip: WGS84 → projected
  let eastingRT: number;
  let northingRT: number;
  try {
    if (isGeographic) {
      eastingRT = lonForward;
      northingRT = latForward;
    } else {
      const result = proj4('WGS84', projDef, [lonForward, latForward]);
      eastingRT = result[0];
      northingRT = result[1];
    }
  } catch (error) {
    return {
      fixture,
      pass: false,
      forwardErrorM,
      roundTripErrorM: null,
      reason: `proj4 inverse transform threw: ${(error as Error).message}`,
    };
  }

  const roundTripEastErr = eastingRT - fixture.control_point.projected.easting;
  const roundTripNorthErr = northingRT - fixture.control_point.projected.northing;
  const roundTripErrorM = Math.sqrt(roundTripEastErr ** 2 + roundTripNorthErr ** 2);

  const pass = forwardErrorM <= fixture.tolerance_m && roundTripErrorM <= fixture.tolerance_m;

  return {
    fixture,
    pass,
    forwardErrorM,
    roundTripErrorM,
    reason: pass
      ? undefined
      : `forward error ${forwardErrorM.toFixed(2)}m / round-trip ${roundTripErrorM.toFixed(2)}m exceeds tolerance ${fixture.tolerance_m}m`,
  };
}

function formatRow(result: FixtureResult): string {
  const status = result.pass ? '✓ PASS' : '✗ FAIL';
  const fwd = result.forwardErrorM == null ? '   -   ' : `${result.forwardErrorM.toFixed(2).padStart(7)}m`;
  const rt = result.roundTripErrorM == null ? '   -   ' : `${result.roundTripErrorM.toFixed(2).padStart(7)}m`;
  const code = `EPSG:${result.fixture.epsg}`.padEnd(11);
  const tol = `±${result.fixture.tolerance_m}m`.padStart(6);
  const name = result.fixture.name;
  return `  ${status}  ${code} ${tol}  fwd=${fwd}  rt=${rt}  ${name}`;
}

async function main(): Promise<number> {
  verifyDatumControls(await loadEpsgIndex());
  const fixtures = loadFixtures();
  const datasetVersion = await loadEpsgIndexDatasetVersion().catch((error) => {
    console.warn('[verify:epsg] failed to read EPSG index dataset version:', error);
    return 'unknown';
  });
  console.log(`Verifying ${fixtures.length} EPSG control points against bundled index v${datasetVersion}`);
  console.log('');

  const results: FixtureResult[] = [];
  for (const fixture of fixtures) {
    results.push(await verifyFixture(fixture));
  }

  for (const result of results) {
    console.log(formatRow(result));
    if (result.reason && !result.pass) {
      console.log(`        → ${result.reason}`);
    }
  }

  const failed = results.filter((r) => !r.pass);
  console.log('');
  if (failed.length === 0) {
    console.log(`All ${results.length} fixtures passed.`);
    return 0;
  }
  console.log(`${failed.length}/${results.length} fixture(s) failed:`);
  for (const failure of failed) {
    console.log(`  - EPSG:${failure.fixture.epsg} (${failure.fixture.name})`);
  }
  return 1;
}

/**
 * Is this file the process entry point?
 *
 * Compare REAL paths on both sides. `import.meta.url` is already resolved
 * through symlinks; `process.argv[1]` is not, so a plain `path.resolve`
 * comparison returns false whenever the script is reached through a link —
 * and the failure is silent, because `main()` simply never runs and the
 * process exits 0. `pnpm verify:epsg` would report success having checked
 * nothing, which is worse than the problem this guard solves.
 *
 * On macOS that is not hypothetical: `os.tmpdir()` is `/var/folders`,
 * symlinked to `/private/var/folders`. Same reasoning and same shape as
 * `isMainEntry()` in `scripts/check-refwalk-guards.mjs`.
 *
 * The `resolve` fallback covers a path that has since been removed, where
 * `realpathSync` throws. It is best-effort by construction and does NOT
 * handle symlinks — nothing can, once realpath is unavailable — so it can
 * still answer false for a linked invocation. That is deliberate: the shape
 * is kept identical to `check-refwalk-guards.mjs` rather than "improved"
 * here, because two entry-point guards that drift apart is a worse problem
 * than a fallback that degrades on a path that no longer exists.
 */
function isMainEntry(): boolean {
  const invoked = process.argv[1];
  if (!invoked) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    return fs.realpathSync(self) === fs.realpathSync(invoked);
  } catch {
    return self === path.resolve(invoked);
  }
}

// Only run the CLI report when this file is the entry point. The fixtures and
// `verifyFixture` are also imported by `verify-epsg-roundtrip.test.ts`, which
// runs the same checks as part of `pnpm test`; without this guard that import
// would print the whole report and set a failing `process.exitCode` from
// inside the test run.
if (isMainEntry()) {
  process.exitCode = await main();
}
