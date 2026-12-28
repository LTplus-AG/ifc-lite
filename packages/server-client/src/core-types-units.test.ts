/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Issue #15311: ModelMetadata carries optional snake_case unit fields.
 * Older servers omit them.
 */

import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ModelMetadata } from './core-types.js';

describe('ModelMetadata unit fields (#15311)', () => {
  it('accepts declared area scale 1.0 and undeclared status without a scale', () => {
    const declared: ModelMetadata = {
      schema_version: 'IFC4',
      entity_count: 1,
      geometry_entity_count: 0,
      coordinate_info: { origin_shift: [0, 0, 0], is_geo_referenced: false },
      length_unit_scale: 0.001,
      area_unit_scale: 1.0,
      area_unit_status: 'declared',
      volume_unit_scale: 1.0,
      volume_unit_status: 'declared',
    };
    expect(declared.area_unit_scale).toBe(1.0);
    expect(declared.area_unit_status).toBe('declared');

    const undeclared: ModelMetadata = {
      schema_version: 'IFC4',
      entity_count: 1,
      geometry_entity_count: 0,
      coordinate_info: { origin_shift: [0, 0, 0], is_geo_referenced: false },
      area_unit_status: 'undeclared',
    };
    expect(undeclared.area_unit_scale).toBeUndefined();
    expectTypeOf<ModelMetadata>().toHaveProperty('area_unit_status');
  });
});
