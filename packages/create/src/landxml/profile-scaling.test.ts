/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { assembleProfile, checkProfile, type VerticalSegment } from './profile-geometry.js';
import { mapAlignments } from './alignment-mapping.js';
import { writeAlignments } from './writers.js';
import { mapProfiles } from './profile-mapping.js';
import type { LandXmlIfcAlignment } from './source-types.js';

const metres = {
  linearUnit: 'meter', elevationUnit: 'meter', linearScaleToMeters: 1, elevationScaleToMeters: 1, assumed: false,
};

function branch(id: number): LandXmlIfcAlignment {
  const point = (easting: number) => ({ kind: 'coordinates' as const, point: { northing: id * 5, easting } });
  return {
    name: 'Branch ' + id, sourceId: 'road-' + id, staStart: 0, profileSourceIds: ['design-' + id],
    segments: [{
      sourceId: 'line-' + id, ordinal: 0,
      primitive: { kind: 'line', start: point(0), end: point(30000), declaredLength: 30000 },
    }],
  };
}

describe('vertical profile mapping on large alignments (#15259)', () => {
  it('checks all design elevations in order with linear segment reads', () => {
    const points = Array.from({ length: 512 }, (_, i) => ({
      sourceId: 'point-' + i, distAlong: i * 5, height: 30 + i / 128 + Math.sin(i / 30),
    }));
    const curves: VerticalSegment[][] = points.map(() => []);
    let reads = 0;
    const grades = assembleProfile('profile', points, curves).map(segment => ({
      ...segment,
      get startDistAlong() { reads++; return segment.startDistAlong; },
    }));
    checkProfile(grades, points, curves);
    expect(reads).toBeLessThan(points.length * 8);
    points[500].height += 0.02;
    expect(() => checkProfile(grades, points, curves)).toThrow(/misses PVI 501/);
  });

  it('matches curves supplied in reverse order and still checks the authored elevation', () => {
    let reads = 0;
    const pvis = Array.from({ length: 256 }, (_, i) => ({
      sourceId: 'point-' + i, get station() { reads++; return i * 100; }, elevation: 30 + i % 2,
    }));
    const verticalCurves = pvis.slice(1, -1).map(({ station, elevation }, i) => ({
      sourceId: 'curve-' + i, station, elevation, kind: 'parabolic', length: 60, lengthIn: null, lengthOut: null, radius: null,
    })).reverse();
    const profile = { sourceId: 'design-0', name: 'Design', parentAlignmentSourceId: 'road-0', kind: 'design', pvis, verticalCurves };
    const roads = [branch(0)];
    const mapped = mapAlignments(roads, metres, false, () => null);
    reads = 0;
    const result = mapProfiles([profile], roads, mapped, metres);
    expect(result.refused).toEqual([]);
    expect(result.mapped[0].segments.filter(s => s.type === 'PARABOLICARC').map(s => s.sourceId))
      .toEqual(verticalCurves.map(c => c.sourceId).reverse());
    expect(reads).toBeLessThan(pvis.length * 8);
    verticalCurves[0].elevation += 0.1;
    expect(mapProfiles([profile], roads, mapped, metres).refused[0].reason).toMatch(/vertical curve 1 is not at an interior PVI/);
  });

  it('keeps first-record linkage and input order across a network of profiles', () => {
    let reads = 0;
    const roads = Array.from({ length: 256 }, (_, i) => ({
      ...branch(i), get sourceId() { reads++; return 'road-' + i; },
    }));
    roads.push({ ...roads[0], profileSourceIds: ['other'] });
    const profiles = roads.slice(0, -1).map((road, i) => ({
      sourceId: 'design-' + i, name: road.name, parentAlignmentSourceId: road.sourceId, kind: 'design',
      pvis: [{ sourceId: 'a', station: 0, elevation: 10 }, { sourceId: 'b', station: 100, elevation: 11 }],
      verticalCurves: [],
    })).reverse();
    const mapped = mapAlignments(roads, metres, false, () => null);
    reads = 0;
    const result = mapProfiles(profiles, roads, mapped, metres);
    expect(result.refused).toEqual([]);
    expect(result.mapped.map(p => p.sourceId)).toEqual(profiles.map(p => p.sourceId));
    expect(reads).toBeLessThan(roads.length * 16);
  });
});

it('checks the earliest containing segment even on overlapping joins or reversed samples (#15259)', () => {
  const segment = (startDistAlong: number, horizontalLength: number, startHeight: number): VerticalSegment => ({
    startDistAlong, horizontalLength, startHeight, startGradient: 0, endGradient: 0, type: 'CONSTANTGRADIENT',
    sourceId: 'grade', radiusOfCurvature: null,
  });
  const segments = [segment(0, 10, 0), segment(10.005, 0.001, 0.005), segment(10.001, 0.003, 0.009)];
  const point = (distAlong: number, height: number) => ({ sourceId: 'sample', distAlong, height });
  checkProfile(segments, [point(10.002, 0.009), point(10.0055, 0.005), point(0, 0)], []);
  const joined = [segment(0, 10, 0), segment(10, 10, 0.009)];
  checkProfile(joined, [point(10 + 0.5e-6, -0.005)], []);
});

it('preserves the first matching elevation when scaled stations overflow (#15259)', () => {
  const roads = [{ ...branch(0), staStart: 1e306 }];
  const units = { ...metres, linearScaleToMeters: 1000 };
  const mapped = mapAlignments(roads, units, false, () => null);
  const pvis = [10, 20, 30].map(elevation => ({ sourceId: 'p' + elevation, station: 1e306, elevation }));
  const curve = { ...pvis[1], kind: 'parabolic', length: 60, lengthIn: null, lengthOut: null, radius: null };
  const profile = { sourceId: 'design-0', name: 'Design', kind: 'design', parentAlignmentSourceId: 'road-0', pvis, verticalCurves: [curve] };
  const reason = () => mapProfiles([profile], roads, mapped, units).refused[0].reason;
  expect(reason()).toBe('the profile misses PVI 1 (not reached)');
  curve.station = NaN;
  expect(reason()).toMatch(/vertical curve 1 is not at an interior PVI/);
});

it('writes the first linked design in alignment order without rescanning profiles (#15259)', () => {
  const roads = Array.from({ length: 128 }, (_, i) => branch(i));
  const { mapped } = mapAlignments(roads, metres, false, () => null);
  let reads = 0;
  const profiles = mapped.map(({ sourceId }, i) => ({
    name: 'Design ' + i, sourceId: 'design-' + i, segments: [],
    get alignmentSourceId() { reads++; return sourceId; },
  })).reverse();
  profiles.push({ ...profiles[0], name: 'Duplicate' });
  const names: (string | undefined)[] = [];
  const unused = (): never => { throw new Error('Unexpected terrain operation'); };
  writeAlignments({
    siteId: 1, addSurface: unused, addSurveyPoint: unused, addPropertySet: unused, setGeoreferencing: unused,
    addAlignment(params) {
      names.push(params.Vertical?.Name);
      return { alignmentId: 1, horizontalId: 2, compositeCurveId: 3, segmentIds: [], referentId: 4, equationReferentIds: [] };
    },
  }, mapped, id => id, profiles);
  expect(names).toEqual(roads.map((_, i) => 'Design ' + i));
  expect(reads).toBeLessThan(4 * profiles.length);
});
