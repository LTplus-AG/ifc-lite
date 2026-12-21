/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, expectTypeOf, it } from 'vitest';
import * as data from './file-schema-identifier.js';

it('accepts digit-only STEP revisions and preserves long validated chains (#14370)', () => {
  expect(Object.hasOwn(data, 'validateStepTargetSchema')).toBe(true);
  expectTypeOf<'IFC4_ADD2_TC1'>().toMatchTypeOf<data.StepTargetIdentifier<'IFC4'>>();
  expectTypeOf<'IFC4X3_RC10'>().toMatchTypeOf<data.StepTargetIdentifier>();
  expectTypeOf<'IFC4_ADD-1'>().not.toMatchTypeOf<data.StepTargetIdentifier>();
  expectTypeOf<'IFC4_ADD1.5'>().not.toMatchTypeOf<data.StepTargetIdentifier>();
  expectTypeOf<'IFC4_TC1e2'>().not.toMatchTypeOf<data.StepTargetIdentifier>();
  expectTypeOf<'IFC4X3_ADD2'>().not.toMatchTypeOf<data.StepTargetIdentifier<'IFC4'>>();

  for (const label of ['IFC4_ADD2_TC1_RC1', 'IFC4X2_TC0001_ADD123_RC04', 'IFC2X3_TC1', 'IFC4X3_RC10']) {
    const resolved = data.validateStepTargetSchema(' ' + label.toLowerCase() + ' ');
    if (!resolved) throw new Error('Expected a validated STEP identifier');
    const target: data.StepTargetIdentifier = resolved.normalized;
    expect(target).toBe(label);
    expect(data.validateStepTargetSchema(target)).toEqual(resolved);
  }
  for (const invalid of ['IFC4_ADD-1', 'IFC4_ADD1.5', 'IFC4_TC1e2', 'IFC4_RC', 'IFC4_ADD2_TC1_RC-1']) {
    expect(() => data.validateStepTargetSchema(invalid)).toThrow(/unsupported target schema/);
  }
});
