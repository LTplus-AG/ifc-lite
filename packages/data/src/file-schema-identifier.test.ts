/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, expectTypeOf, it } from 'vitest';
import * as data from './file-schema-identifier.js';

it('accepts digit-only STEP revisions and preserves long validated chains (#14370)', () => {
  expect(Object.hasOwn(data, 'validateStepTargetSchema')).toBe(true);
  expectTypeOf<'IFC4_ADD2_TC1'>().toExtend<data.StepTargetIdentifier<'IFC4'>>();
  expectTypeOf<'IFC4X3_RC10'>().toExtend<data.StepTargetIdentifier>();
  expectTypeOf<'IFC5'>().toEqualTypeOf<data.StepTargetIdentifier<'IFC5'>>();
  expectTypeOf<string>().not.toExtend<data.StepTargetIdentifier>();
  expectTypeOf<'IFC4_ADD2_TC1_RC1'>().not.toExtend<data.StepTargetIdentifier>();
  expectTypeOf<'IFC4_ADD-1'>().not.toExtend<data.StepTargetIdentifier>();
  expectTypeOf<'IFC4_ADD+1'>().not.toExtend<data.StepTargetIdentifier>();
  expectTypeOf<'IFC4_ADD1.5'>().not.toExtend<data.StepTargetIdentifier>();
  expectTypeOf<'IFC4_TC1e2'>().not.toExtend<data.StepTargetIdentifier>();
  expectTypeOf<'IFC5_ADD1'>().not.toExtend<data.StepTargetIdentifier>();
  expectTypeOf<'IFC4X3_ADD2'>().not.toExtend<data.StepTargetIdentifier<'IFC4'>>();

  expect(data.validateStepTargetSchema(' ifc5 ')).toEqual({
    family: 'IFC5', normalized: 'IFC5', token: 'IFC5',
  });
  expect(data.validateStepTargetSchema('IFC4X3')).toEqual({
    family: 'IFC4X3', normalized: 'IFC4X3', token: 'IFC4X3_ADD2',
  });

  for (const label of ['IFC4_ADD2_TC1_RC1', 'IFC4X2_TC0001_ADD123_RC04', 'IFC2X3_TC1', 'IFC4X3_RC10']) {
    const resolved = data.validateStepTargetSchema(' ' + label.toLowerCase() + ' ');
    if (!resolved) throw new Error('Expected a validated STEP identifier');
    const target: data.StepTargetIdentifier = resolved.normalized;
    if (resolved.family === 'IFC4') {
      const ifc4Target: data.StepTargetIdentifier<'IFC4'> = resolved.normalized;
      expect(ifc4Target).toBe(label);
    } else if (resolved.family !== 'IFC5') {
      const stepTarget: data.StepTargetIdentifier<'IFC2X3' | 'IFC4' | 'IFC4X3'> = resolved.normalized;
      expect(stepTarget).toBe(label);
    }
    expect(target).toBe(label);
    expect(data.validateStepTargetSchema(target)).toEqual(resolved);
  }
  for (const invalid of ['IFC4_ADD-1', 'IFC4_ADD+1', 'IFC4_ADD1.5', 'IFC4_TC1e2', 'IFC4_RC', 'IFC5_ADD1', 'IFC4_ADD2_TC1_RC-1']) {
    expect(() => data.validateStepTargetSchema(invalid)).toThrow(/unsupported target schema/);
  }
});
