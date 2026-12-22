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
import { IfcParser } from './index.js';
import { extractProjectUnits } from './project-units.js';

interface AngleVector {
  name: string;
  radians: number;
  /** An SI prefix of the unit that is not an `IfcSIPrefix` member. */
  unknownPrefix?: string;
  units: string[];
}

const doc: { source: string[]; cases: AngleVector[] } = JSON.parse(
  readFileSync(new URL('../../../rust/core/tests/fixtures/plane_angle_scale_vectors.json', import.meta.url), 'utf8'),
);

describe('plane-angle unit shared vectors', () => {
  it('carries the whole fixture', () => {
    expect(doc.cases).toHaveLength(13);
  });

  for (const vector of doc.cases) {
    it(vector.name, async () => {
      const text = doc.source.join('\n').replace('{units}', () => vector.units.join('\n'));
      const source = new TextEncoder().encode(text);
      const store = await new IfcParser().parseColumnar(source.buffer as ArrayBuffer);
      const displayed = extractProjectUnits(source, store.entityIndex).unitForMeasure('IfcPlaneAngleMeasure');
      expect((displayed?.siScale ?? NaN) / vector.radians).toBeCloseTo(1, 12);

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
