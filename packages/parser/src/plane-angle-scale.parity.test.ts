/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The plane-angle unit readers of this package against the vectors the native
 * reader is held to (`rust/core/tests/plane_angle_scale_parity.rs`).
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EntityExtractor } from './entity-extractor.js';
import { projectPlaneAngleUnitToDegrees } from './georef-coordinate-operation.js';
import { declaredPlaneAngleToRadians, IfcParser } from './index.js';
import { extractProjectUnits } from './project-units.js';

interface AngleVector {
  name: string;
  radians: number;
  /** An SI prefix of the unit that is not an `IfcSIPrefix` member. */
  unknownPrefix?: string;
  units: string[];
  /** The assigned units when there are others than #3. */
  assigned?: string;
}

const doc: { source: string[]; cases: AngleVector[]; geometryCases: AngleVector[] } = JSON.parse(
  readFileSync(new URL('../../../rust/core/tests/fixtures/plane_angle_scale_vectors.json', import.meta.url), 'utf8'),
);

const encode = (vector: AngleVector, assigned = vector.assigned ?? '(#3)') => new TextEncoder().encode(
  doc.source.join('\n').replace('(#3)', assigned).replace('{units}', () => vector.units.join('\n')));
const parse = (source: Uint8Array) => new IfcParser().parseColumnar(source.slice().buffer);

describe('plane-angle unit shared vectors', () => {
  it('carries the whole fixture', () => {
    expect(doc.cases).toHaveLength(14);
  });

  for (const vector of doc.cases) {
    it(vector.name, async () => {
      const source = encode(vector);
      const store = await parse(source);
      const displayed = extractProjectUnits(source, store.entityIndex).unitForMeasure('IfcPlaneAngleMeasure');
      // Geometry has to assume a scale for an unknown prefix; a label names no unit instead (#15057).
      if (vector.unknownPrefix !== undefined) expect(displayed).toBeNull();
      else expect((displayed?.siScale ?? NaN) / vector.radians).toBeCloseTo(1, 12);

      const extractor = new EntityExtractor(source);
      const degrees = projectPlaneAngleUnitToDegrees([1], (id) => {
        const ref = store.entityIndex.byId.get(id);
        return ref ? extractor.extractEntity(ref) ?? undefined : undefined;
      });
      if (vector.unknownPrefix !== undefined) {
        // A map conversion is written with this one, so it refuses rather than guess.
        expect(degrees).toBeUndefined();
        return;
      }
      expect(((degrees ?? NaN) * Math.PI) / 180 / vector.radians).toBeCloseTo(1, 12);
    });
  }
});

describe('the plane-angle unit geometry is built with (#14664)', () => {
  it('has cases', () => {
    expect(doc.geometryCases.length).toBeGreaterThan(0);
  });

  for (const vector of [...doc.cases, ...doc.geometryCases]) {
    it(vector.name, async () => {
      const source = encode(vector);
      const { entityIndex } = await parse(source);
      const reports: string[] = [];
      const radians = declaredPlaneAngleToRadians(source, entityIndex, 1, message => reports.push(message));
      expect((radians ?? 1) / vector.radians).toBeCloseTo(1, 12);
      // The words of the native reader, which names the IfcSIUnit that has the prefix.
      const carrier = vector.units.find(line => line.includes(`.${vector.unknownPrefix}.`))?.split('=')[0];
      expect(reports).toEqual(vector.unknownPrefix === undefined ? []
        : [`units: Unrecognized SI prefix "${vector.unknownPrefix}" on unit ${carrier}, reading the unit without a prefix`]);
    });
  }

  it('takes no number for the reference of the project to its units', async () => {
    const text = new TextDecoder().decode(encode({ name: '', radians: 0.001, units: ['#3=IFCSIUNIT(*,.PLANEANGLEUNIT.,.MILLI.,.RADIAN.);'] }));
    for (const [units, radians] of [['#2', 0.001], ['2', undefined]] as const) {
      const source = new TextEncoder().encode(text.replace('$,#2);', `$,${units});`));
      expect(declaredPlaneAngleToRadians(source, (await parse(source)).entityIndex, 1), units).toBe(radians);
    }
  });

  it('goes on to the next angle unit behind one with an unusable factor, and tells when there is none', async () => {
    const skipped = doc.geometryCases.filter(({ name }) => name.includes('is skipped'));
    expect(skipped.length).toBeGreaterThan(0);
    for (const vector of skipped) {
      const alone = encode(vector);
      expect(declaredPlaneAngleToRadians(alone, (await parse(alone)).entityIndex, 1), vector.name).toBeUndefined();
      const source = encode({ ...vector, units: [...vector.units, '#10=IFCSIUNIT(*,.PLANEANGLEUNIT.,.MILLI.,.RADIAN.);'] }, '(#3,#10)');
      expect(declaredPlaneAngleToRadians(source, (await parse(source)).entityIndex, 1), vector.name).toBe(0.001);
    }
  });
});
