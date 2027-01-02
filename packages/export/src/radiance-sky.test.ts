/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Black-box acceptance test suite for the clean-room Radiance sky generator.
 *
 * Covers all 5 acceptance criteria in `SPEC.md`:
 *  1. Uniform sky exact energy conservation (179 lm/W, ground radiance, night-safe)
 *  2. CIE overcast sky monotonicity, selector, absence of sun, night zeroing
 *  3. CIE clear sky sun direction, True North rotation, turbidity & altitude warnings
 *  4. Strict option & UTC ISO-8601 date validation (`RadianceExportError`)
 *  5. Viewer-translation warning wording contracts + `IfcSite` / `TrueNorth` extraction
 *
 * Standalone scratch execution maps `./radiance-types.js` -> `./radiance-types.stub.ts`
 * via a Node ESM loader hook (or Vitest resolve alias when integrated into
 * `packages/export/src/`).
 */

import { describe, it, expect } from 'vitest';
import { contiguousSourceBytes, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { generateRadianceSky } from './radiance-sky.js';
import {
  RADIANCE_DEFAULTS,
  RadianceExportError,
  type RadianceExportOptions,
} from './radiance-types.js';

interface ParsedSkyBright {
  selector: number;
  zenithRadiance: number;
  groundRadiance: number;
  normFactor: number;
  dx: number;
  dy: number;
  dz: number;
}

function parseSkyBrightArgs(skyRad: string): ParsedSkyBright {
  const match = skyRad.match(
    /void brightfunc skyfunc\s+2 skybr skybright\.cal\s+0\s+7\s+([^\n]+)/,
  );
  expect(match).not.toBeNull();
  const nums = match![1].trim().split(/\s+/).map(Number);
  expect(nums).toHaveLength(7);
  return {
    selector: nums[0],
    zenithRadiance: nums[1],
    groundRadiance: nums[2],
    normFactor: nums[3],
    dx: nums[4],
    dy: nums[5],
    dz: nums[6],
  };
}

function parseSolarPrimitive(skyRad: string): {
  radiance: number;
  dx: number;
  dy: number;
  dz: number;
  diameterDeg: number;
} | null {
  const lightMatch = skyRad.match(/void light solar\s+0\s+0\s+3\s+([^\n]+)/);
  const sourceMatch = skyRad.match(/solar source sun\s+0\s+0\s+4\s+([^\n]+)/);
  if (!lightMatch && !sourceMatch) return null;
  expect(lightMatch).not.toBeNull();
  expect(sourceMatch).not.toBeNull();
  const rgb = lightMatch![1].trim().split(/\s+/).map(Number);
  const src = sourceMatch![1].trim().split(/\s+/).map(Number);
  expect(rgb).toHaveLength(3);
  expect(src).toHaveLength(4);
  expect(rgb[0]).toBeCloseTo(rgb[1], 6);
  expect(rgb[1]).toBeCloseTo(rgb[2], 6);
  return {
    radiance: rgb[0],
    dx: src[0],
    dy: src[1],
    dz: src[2],
    diameterDeg: src[3],
  };
}

function expectInvalidOption(fn: () => unknown): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(RadianceExportError);
  expect((caught as RadianceExportError).code).toBe('INVALID_OPTION');
}

function buildStepStore(
  stepLines: string[],
  extras: {
    lengthUnitScale?: number;
    georeferencing?: IfcDataStore['georeferencing'];
  } = {},
): IfcDataStore {
  const text = stepLines.join('\n') + '\n';
  const bytes = new TextEncoder().encode(text);
  const byId = new Map<
    number,
    { expressId: number; type: string; byteOffset: number; byteLength: number; lineNumber: number }
  >();
  const byType = new Map<string, number[]>();

  let offset = 0;
  stepLines.forEach((line, idx) => {
    const lineBytes = new TextEncoder().encode(line);
    const match = line.match(/^#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(/i);
    if (match) {
      const expressId = Number(match[1]);
      const type = match[2].toUpperCase();
      byId.set(expressId, {
        expressId,
        type,
        byteOffset: offset,
        byteLength: lineBytes.byteLength,
        lineNumber: idx + 1,
      });
      const list = byType.get(type) ?? [];
      list.push(expressId);
      byType.set(type, list);
    }
    offset += lineBytes.byteLength + 1;
  });

  const store = {
    source: contiguousSourceBytes(bytes),
    entityIndex: { byId, byType },
    ...(extras.lengthUnitScale !== undefined ? { lengthUnitScale: extras.lengthUnitScale } : {}),
    ...(extras.georeferencing !== undefined ? { georeferencing: extras.georeferencing } : {}),
  };
  return store as unknown as IfcDataStore;
}

describe('generateRadianceSky — Criterion 1: Uniform sky exact energy conservation', () => {
  it('conserves 10,000 lux to R_z = 10000 / (pi * 179) within 0.1%, ground = rho * R_z, constant glow (no horizon blend), no solar', () => {
    const expectedZenith = 10_000 / (Math.PI * 179);
    const result = generateRadianceSky({
      skyType: 'uniform',
      horizontalIlluminance: 10_000,
      groundReflectance: 0.2,
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T12:00:00Z',
    });

    const relErr = Math.abs(result.info.zenithRadiance - expectedZenith) / expectedZenith;
    expect(relErr).toBeLessThan(0.001);
    expect(result.info.zenithRadiance).toBeCloseTo(17.7825, 3);
    expect(result.info.horizontalIlluminance).toBe(10_000);
    expect(result.info.turbidity).toBeUndefined();
    expect(result.skyRad).not.toContain('void light solar');
    expect(result.skyRad).not.toContain('skybright.cal');
    expect(parseSolarPrimitive(result.skyRad)).toBeNull();

    const skyGlow = /void glow sky_glow\s+0\s+0\s+4\s+([^\n]+)/.exec(result.skyRad);
    const groundGlow = /void glow ground_glow\s+0\s+0\s+4\s+([^\n]+)/.exec(result.skyRad);
    expect(skyGlow).not.toBeNull();
    expect(groundGlow).not.toBeNull();
    const skyNums = skyGlow![1].trim().split(/\s+/).map(Number);
    const groundNums = groundGlow![1].trim().split(/\s+/).map(Number);
    expect(skyNums[0]).toBeCloseTo(expectedZenith, 4);
    expect(skyNums[1]).toBeCloseTo(expectedZenith, 4);
    expect(skyNums[2]).toBeCloseTo(expectedZenith, 4);
    expect(skyNums[3]).toBe(0);
    expect(groundNums[0]).toBeCloseTo(0.2 * expectedZenith, 4);
    expect(groundNums[1]).toBeCloseTo(0.2 * expectedZenith, 4);
    expect(groundNums[2]).toBeCloseTo(0.2 * expectedZenith, 4);
    expect(groundNums[3]).toBe(0);
    expect(result.skyRad).toContain('sky_glow source sky');
    expect(result.skyRad).toContain('4 0 0 1 180');
    expect(result.skyRad).toContain('ground_glow source ground');
    expect(result.skyRad).toContain('4 0 0 -1 180');
    expect(result.warnings).toHaveLength(0);
  });

  it('works cleanly at night without emitting any below-horizon warning', () => {
    const result = generateRadianceSky({
      skyType: 'uniform',
      horizontalIlluminance: 5_000,
      groundReflectance: 0.35,
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-12-21T01:00:00Z',
    });

    const expectedZenith = 5_000 / (Math.PI * 179);
    expect(result.info.sunAboveHorizon).toBe(false);
    expect(result.info.zenithRadiance).toBeCloseTo(expectedZenith, 4);
    const groundGlow = /void glow ground_glow\s+0\s+0\s+4\s+([^\n]+)/.exec(result.skyRad);
    expect(groundGlow).not.toBeNull();
    expect(Number(groundGlow![1].trim().split(/\s+/)[0])).toBeCloseTo(0.35 * expectedZenith, 4);
    expect(result.warnings.some((w) => /below the horizon/i.test(w))).toBe(false);
  });
});

describe('generateRadianceSky — Criterion 2: CIE overcast monotonicity, selector, no sun, night', () => {
  it('increases zenithRadiance strictly with solar altitude, omits solar disk, uses overcast selector', () => {
    const lowSun = generateRadianceSky({
      skyType: 'cie-overcast',
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T05:30:00Z',
    });
    const highSun = generateRadianceSky({
      skyType: 'cie-overcast',
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T11:30:00Z',
    });

    expect(lowSun.info.sunAboveHorizon).toBe(true);
    expect(highSun.info.sunAboveHorizon).toBe(true);
    expect(highSun.info.solarAltitude).toBeGreaterThan(lowSun.info.solarAltitude);
    expect(highSun.info.zenithRadiance).toBeGreaterThan(lowSun.info.zenithRadiance);
    expect(lowSun.skyRad).not.toContain('void light solar');
    expect(highSun.skyRad).not.toContain('void light solar');

    const args = parseSkyBrightArgs(highSun.skyRad);
    expect(args.selector).toBe(2);
    expect(args.normFactor).toBe(1);
    expect(args.groundRadiance).toBeCloseTo((7 / 9) * 0.2 * highSun.info.zenithRadiance, 4);
  });

  it('emits zero radiance and below-horizon warning at night', () => {
    const night = generateRadianceSky({
      skyType: 'cie-overcast',
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T00:00:00Z',
    });

    expect(night.info.sunAboveHorizon).toBe(false);
    expect(night.info.zenithRadiance).toBe(0);
    expect(night.skyRad).not.toContain('void light solar');
    const args = parseSkyBrightArgs(night.skyRad);
    expect(args.selector).toBe(2);
    expect(args.zenithRadiance).toBe(0);
    expect(args.groundRadiance).toBe(0);
    expect(
      night.warnings.some((w) => /^Sun is below the horizon \(altitude (-?[\d.]+) deg\)/.test(w)),
    ).toBe(true);
  });
});

describe('generateRadianceSky — Criterion 3: Clear sky direction, North rotation, turbidity & altitude', () => {
  it('computes unit sun vector pointing south at northern solar noon and rotates cleanly by northAngle=90', () => {
    const baseOpts: RadianceExportOptions = {
      skyType: 'cie-clear',
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T12:00:00Z',
    };
    const north0 = generateRadianceSky({ ...baseOpts, northAngle: 0 });
    const north90 = generateRadianceSky({ ...baseOpts, northAngle: 90 });

    expect(north0.info.sunAboveHorizon).toBe(true);
    expect(north0.info.turbidity).toBe(3);

    const sun0 = parseSolarPrimitive(north0.skyRad);
    const sun90 = parseSolarPrimitive(north90.skyRad);
    expect(sun0).not.toBeNull();
    expect(sun90).not.toBeNull();
    expect(sun0!.diameterDeg).toBeCloseTo(0.533, 4);

    // Unit-length within 1e-5
    const len0 = Math.hypot(sun0!.dx, sun0!.dy, sun0!.dz);
    const len90 = Math.hypot(sun90!.dx, sun90!.dy, sun90!.dz);
    expect(Math.abs(len0 - 1)).toBeLessThan(1e-5);
    expect(Math.abs(len90 - 1)).toBeLessThan(1e-5);

    // Northern hemisphere solar noon: sun is in the south (dy < 0) and above horizon (dz > 0)
    expect(sun0!.dy).toBeLessThan(0);
    expect(sun0!.dz).toBeGreaterThan(0);

    // Rotating True North by +90 deg CW from model +Y maps (dx0, dy0) -> (dy0, -dx0)
    expect(sun90!.dx).toBeCloseTo(sun0!.dy, 5);
    expect(sun90!.dy).toBeCloseTo(-sun0!.dx, 5);
    expect(sun90!.dz).toBeCloseTo(sun0!.dz, 5);

    // Horizontal components are strictly orthogonal (90 deg rotation)
    const horizDot = sun0!.dx * sun90!.dx + sun0!.dy * sun90!.dy;
    expect(Math.abs(horizDot)).toBeLessThan(1e-5);

    // skybright.cal selector & direction match solar source
    const skyArgs = parseSkyBrightArgs(north0.skyRad);
    expect(skyArgs.selector).toBe(1);
    expect(skyArgs.dx).toBeCloseTo(sun0!.dx, 5);
    expect(skyArgs.dy).toBeCloseTo(sun0!.dy, 5);
    expect(skyArgs.dz).toBeCloseTo(sun0!.dz, 5);
    expect(skyArgs.normFactor).toBeGreaterThan(0);
  });

  it('reduces direct solar radiance with higher turbidity and warns outside [2.01, 5.56]', () => {
    const common: RadianceExportOptions = {
      skyType: 'cie-clear',
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T12:00:00Z',
    };
    const lowTurb = generateRadianceSky({ ...common, turbidity: 2.2 });
    const midTurb = generateRadianceSky({ ...common, turbidity: 3.5 });
    const highTurb = generateRadianceSky({ ...common, turbidity: 5.2 });

    const rLow = parseSolarPrimitive(lowTurb.skyRad)!.radiance;
    const rMid = parseSolarPrimitive(midTurb.skyRad)!.radiance;
    const rHigh = parseSolarPrimitive(highTurb.skyRad)!.radiance;
    expect(rLow).toBeGreaterThan(rMid);
    expect(rMid).toBeGreaterThan(rHigh);
    expect(Number.isFinite(lowTurb.info.zenithRadiance) && lowTurb.info.zenithRadiance > 0).toBe(true);
    expect(Number.isFinite(highTurb.info.zenithRadiance) && highTurb.info.zenithRadiance > 0).toBe(true);
    expect(midTurb.warnings).toHaveLength(0);

    const extrapLow = generateRadianceSky({ ...common, turbidity: 1.8 });
    const extrapHigh = generateRadianceSky({ ...common, turbidity: 6.5 });
    expect(extrapLow.warnings.some((w) => /extrapolat/i.test(w))).toBe(true);
    expect(extrapHigh.warnings.some((w) => /extrapolat/i.test(w))).toBe(true);
  });

  it('warns on altitude outside 2..75 deg and clamps zenith formula above 75 deg without diverging', () => {
    const lowAlt = generateRadianceSky({
      skyType: 'cie-clear',
      latitude: 47.3769,
      longitude: 8.5417,
      sunPosition: { altitude: 1, azimuth: 90 },
    });
    const atClamp = generateRadianceSky({
      skyType: 'cie-clear',
      latitude: 47.3769,
      longitude: 8.5417,
      sunPosition: { altitude: 75, azimuth: 180 },
    });
    const highAlt = generateRadianceSky({
      skyType: 'cie-clear',
      latitude: 47.3769,
      longitude: 8.5417,
      sunPosition: { altitude: 80, azimuth: 180 },
    });
    const zenithSun = generateRadianceSky({
      skyType: 'cie-clear',
      latitude: 0,
      longitude: 0,
      sunPosition: { altitude: 90, azimuth: 180 },
    });

    const altRe = /^Sun altitude (-?[\d.]+) deg is outside the 2 to 75 deg range/;
    expect(lowAlt.warnings.some((w) => altRe.test(w))).toBe(true);
    expect(highAlt.warnings.some((w) => altRe.test(w))).toBe(true);
    expect(atClamp.warnings).toHaveLength(0);
    expect(highAlt.info.zenithRadiance).toBeCloseTo(atClamp.info.zenithRadiance, 6);
    expect(Number.isFinite(zenithSun.info.zenithRadiance)).toBe(true);
    expect(zenithSun.info.zenithRadiance).toBeCloseTo(atClamp.info.zenithRadiance, 6);
  });

  it('emits zero radiance and no solar primitive for clear sky at night', () => {
    const night = generateRadianceSky({
      skyType: 'cie-clear',
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T00:00:00Z',
    });

    expect(night.info.sunAboveHorizon).toBe(false);
    expect(night.info.zenithRadiance).toBe(0);
    expect(night.skyRad).not.toContain('void light solar');
    const args = parseSkyBrightArgs(night.skyRad);
    expect(args.zenithRadiance).toBe(0);
    expect(args.groundRadiance).toBe(0);
    expect(
      night.warnings.some((w) => /^Sun is below the horizon \(altitude (-?[\d.]+) deg\)/.test(w)),
    ).toBe(true);
  });
});

describe('generateRadianceSky — Criterion 4: Strict option and UTC date validation', () => {
  it('rejects unsupported skyType including cie-intermediate', () => {
    expectInvalidOption(() =>
      generateRadianceSky({
        skyType: 'cie-intermediate' as unknown as RadianceExportOptions['skyType'],
        latitude: 47.3769,
        longitude: 8.5417,
      }),
    );
  });

  it('rejects turbidity on overcast/uniform and horizontalIlluminance on clear/overcast or <= 0', () => {
    expectInvalidOption(() =>
      generateRadianceSky({ skyType: 'cie-overcast', turbidity: 3, latitude: 47, longitude: 8 }),
    );
    expectInvalidOption(() =>
      generateRadianceSky({
        skyType: 'uniform',
        horizontalIlluminance: 10_000,
        turbidity: 3,
        latitude: 47,
        longitude: 8,
      }),
    );
    expectInvalidOption(() =>
      generateRadianceSky({
        skyType: 'cie-clear',
        horizontalIlluminance: 10_000,
        latitude: 47,
        longitude: 8,
      }),
    );
    expectInvalidOption(() =>
      generateRadianceSky({
        skyType: 'cie-overcast',
        horizontalIlluminance: 10_000,
        latitude: 47,
        longitude: 8,
      }),
    );
    expectInvalidOption(() =>
      generateRadianceSky({ skyType: 'uniform', latitude: 47, longitude: 8 }),
    );
    expectInvalidOption(() =>
      generateRadianceSky({ skyType: 'uniform', horizontalIlluminance: 0, latitude: 47, longitude: 8 }),
    );
    expectInvalidOption(() =>
      generateRadianceSky({
        skyType: 'uniform',
        horizontalIlluminance: -500,
        latitude: 47,
        longitude: 8,
      }),
    );
  });

  it('rejects naive timezone-less dates and normalizes Z and +02:00 to identical UTC instant & angles', () => {
    expectInvalidOption(() =>
      generateRadianceSky({
        skyType: 'cie-clear',
        latitude: 47.3769,
        longitude: 8.5417,
        date: '2026-06-21T12:00:00',
      }),
    );
    expectInvalidOption(() =>
      generateRadianceSky({
        skyType: 'cie-clear',
        latitude: 47.3769,
        longitude: 8.5417,
        date: '2026-06-21',
      }),
    );
    expectInvalidOption(() =>
      generateRadianceSky({
        skyType: 'cie-clear',
        latitude: 47.3769,
        longitude: 8.5417,
        date: '2026-02-30T12:00:00Z',
      }),
    );
    expectInvalidOption(() =>
      generateRadianceSky({
        skyType: 'cie-clear',
        latitude: 47.3769,
        longitude: 8.5417,
        date: new Date('invalid'),
      }),
    );

    const utc = generateRadianceSky({
      skyType: 'cie-clear',
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T12:00:00Z',
    });
    const cest = generateRadianceSky({
      skyType: 'cie-clear',
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T14:00:00+02:00',
    });
    const dateObj = generateRadianceSky({
      skyType: 'cie-clear',
      latitude: 47.3769,
      longitude: 8.5417,
      date: new Date('2026-06-21T12:00:00.000Z'),
    });

    expect(utc.info.dateIso).toBe('2026-06-21T12:00:00.000Z');
    expect(cest.info.dateIso).toBe(utc.info.dateIso);
    expect(dateObj.info.dateIso).toBe(utc.info.dateIso);
    expect(cest.info.solarAltitude).toBe(utc.info.solarAltitude);
    expect(cest.info.solarAzimuth).toBe(utc.info.solarAzimuth);
    expect(cest.skyRad).toBe(utc.skyRad);
  });

  it('rejects out-of-range lat/lon/groundReflectance/turbidity and partial lat-only or lon-only', () => {
    expectInvalidOption(() => generateRadianceSky({ latitude: 91, longitude: 0 }));
    expectInvalidOption(() => generateRadianceSky({ latitude: -91, longitude: 0 }));
    expectInvalidOption(() => generateRadianceSky({ latitude: 0, longitude: 181 }));
    expectInvalidOption(() => generateRadianceSky({ latitude: 0, longitude: -181 }));
    expectInvalidOption(() => generateRadianceSky({ latitude: Number.NaN, longitude: 0 }));
    expectInvalidOption(() => generateRadianceSky({ latitude: 47.3769 }));
    expectInvalidOption(() => generateRadianceSky({ longitude: 8.5417 }));
    expectInvalidOption(() =>
      generateRadianceSky({ latitude: 47, longitude: 8, groundReflectance: -0.01 }),
    );
    expectInvalidOption(() =>
      generateRadianceSky({ latitude: 47, longitude: 8, groundReflectance: 1.01 }),
    );
    expectInvalidOption(() =>
      generateRadianceSky({ latitude: 47, longitude: 8, turbidity: 1.4 }),
    );
    expectInvalidOption(() =>
      generateRadianceSky({ latitude: 47, longitude: 8, turbidity: 8.6 }),
    );
    expectInvalidOption(() =>
      generateRadianceSky({ latitude: 47, longitude: 8, elevation: Number.POSITIVE_INFINITY }),
    );
    expectInvalidOption(() =>
      generateRadianceSky({ latitude: 47, longitude: 8, northAngle: Number.NaN }),
    );
  });
});

describe('generateRadianceSky — Criterion 5: Warning contracts & IfcSite / TrueNorth extraction', () => {
  it('falls back to Zurich default with required warning prefix when neither options nor IfcSite exist', () => {
    const res = generateRadianceSky({ date: '2026-06-21T12:00:00Z' });
    expect(res.info.locationSource).toBe('default');
    expect(res.info.latitude).toBe(RADIANCE_DEFAULTS.latitude);
    expect(res.info.longitude).toBe(RADIANCE_DEFAULTS.longitude);
    expect(res.info.elevation).toBe(RADIANCE_DEFAULTS.elevation);
    expect(res.warnings.some((w) => w.startsWith('No IfcSite RefLatitude/RefLongitude'))).toBe(true);
  });

  it('extracts IfcSite RefLatitude/RefLongitude/RefElevation (with lengthUnitScale) and TrueNorth from IfcDataStore', () => {
    // Sydney: -33 deg 52' 07.68", +151 deg 12' 33.48", elevation 45,000 mm (= 45 m), TrueNorth = (1, 0) -> 90 deg CW
    const store = buildStepStore(
      [
        "#1=IFCDIRECTION((1.,0.));",
        "#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,#1);",
        "#10=IFCSITE('0000000000000000000001',$,'Sydney Site',$,$,$,$,$,.ELEMENT.,(-33,-52,-7,-680000),(151,12,33,480000),45000.,$,$);",
      ],
      { lengthUnitScale: 0.001 },
    );

    const res = generateRadianceSky({ skyType: 'cie-clear', date: '2026-12-21T02:00:00Z' }, store);
    expect(res.info.locationSource).toBe('ifc-site');
    expect(res.info.latitude).toBeCloseTo(-33.8688, 4);
    expect(res.info.longitude).toBeCloseTo(151.2093, 4);
    expect(res.info.elevation).toBeCloseTo(45, 4);
    expect(res.info.northAngle).toBeCloseTo(90, 4);
    expect(res.info.sunAboveHorizon).toBe(true);
    expect(res.warnings.some((w) => w.startsWith('No IfcSite RefLatitude/RefLongitude'))).toBe(false);
  });

  it('reads RefElevation in the units of the project the site belongs to (#14634)', async () => {
    const project = (id: number, prefix: string, site: string) => `#${id}=IFCPROJECT('${id}',$,'P',$,$,$,$,$,#${id + 1});
#${id + 1}=IFCUNITASSIGNMENT((#${id + 2}));
#${id + 2}=IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);
#${id + 3}=IFCSITE('${id + 3}',$,'S',$,$,$,$,$,.ELEMENT.,${site},$,$);
#${id + 4}=IFCRELAGGREGATES('${id + 4}',$,$,$,#${id},(#${id + 3}));`;
    for (const [first, second, elevation] of [['$', '.MILLI.', '45000.'], ['.MILLI.', '$', '45.']]) {
      const step = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${project(1, first, '$,$,$')}\n${project(101, second, `(47,0,0),(8,0,0),${elevation}`)}\nENDSEC;\nEND-ISO-10303-21;\n`;
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
      expect(generateRadianceSky({ date: '2026-06-21T12:00:00Z' }, store).info.elevation, `${first} first`).toBeCloseTo(45, 6);
    }
  });

  it('supports store.georeferencing siteLocation fallback and option override precedence', () => {
    const store = buildStepStore([], {
      georeferencing: {
        hasGeoreference: true,
        source: 'siteLocation',
        mapConversion: {
          id: 1,
          sourceCRS: 0,
          targetCRS: 1,
          eastings: -0.1278,
          northings: 51.5074,
          orthogonalHeight: 11,
          xAxisAbscissa: Math.cos((30 * Math.PI) / 180),
          xAxisOrdinate: Math.sin((30 * Math.PI) / 180),
        },
      },
    });

    const fromStore = generateRadianceSky({ date: '2026-06-21T12:00:00Z' }, store);
    expect(fromStore.info.locationSource).toBe('ifc-site');
    expect(fromStore.info.latitude).toBeCloseTo(51.5074, 4);
    expect(fromStore.info.longitude).toBeCloseTo(-0.1278, 4);
    expect(fromStore.info.elevation).toBe(11);
    expect(fromStore.info.northAngle).toBeCloseTo(30, 4);

    // Explicit options override store location and northAngle
    const overridden = generateRadianceSky(
      {
        latitude: 35.6762,
        longitude: 139.6503,
        elevation: 40,
        northAngle: -15,
        date: '2026-06-21T03:00:00Z',
      },
      store,
    );
    expect(overridden.info.locationSource).toBe('option');
    expect(overridden.info.latitude).toBe(35.6762);
    expect(overridden.info.longitude).toBe(139.6503);
    expect(overridden.info.elevation).toBe(40);
    expect(overridden.info.northAngle).toBe(-15);
  });

  it('decodes near-equator negative DMS (0,-30,0) and derives northAngle from STEP IfcMapConversion when TrueNorth is absent', () => {
    const angleRad = (45 * Math.PI) / 180;
    const store = buildStepStore([
      `#5=IFCMAPCONVERSION(#1,#2,500000.,9944000.,10.,${Math.cos(angleRad).toFixed(6)},${Math.sin(angleRad).toFixed(6)},1.);`,
      "#10=IFCSITE('0000000000000000000002',$,'Quito South',$,$,$,$,$,.ELEMENT.,(0,-30,0),(-78,-30,0),2850.,$,$);",
    ]);

    const res = generateRadianceSky({ skyType: 'cie-clear', date: '2026-03-21T17:00:00Z' }, store);
    expect(res.info.locationSource).toBe('ifc-site');
    expect(res.info.latitude).toBeCloseTo(-0.5, 4);
    expect(res.info.longitude).toBeCloseTo(-78.5, 4);
    expect(res.info.elevation).toBeCloseTo(2850, 3);
    expect(res.info.northAngle).toBeCloseTo(45, 3);
  });

  it('matches all three viewer-translation warning regex contracts', () => {
    const defaultLoc = generateRadianceSky({ date: '2026-06-21T12:00:00Z' });
    expect(defaultLoc.warnings.some((w) => w.startsWith('No IfcSite RefLatitude/RefLongitude'))).toBe(true);

    const night = generateRadianceSky({
      latitude: 47.3769,
      longitude: 8.5417,
      sunPosition: { altitude: -12.5, azimuth: 10 },
    });
    expect(
      night.warnings.some((w) => /^Sun is below the horizon \(altitude (-?[\d.]+) deg\)/.test(w)),
    ).toBe(true);

    const outOfRange = generateRadianceSky({
      latitude: 47.3769,
      longitude: 8.5417,
      sunPosition: { altitude: 82.4, azimuth: 180 },
    });
    expect(
      outOfRange.warnings.some((w) =>
        /^Sun altitude (-?[\d.]+) deg is outside the (-?[\d.]+) to (-?[\d.]+) deg range/.test(w),
      ),
    ).toBe(true);
  });
});
