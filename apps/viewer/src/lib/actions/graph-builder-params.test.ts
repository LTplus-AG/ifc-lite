/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { costScheduleParams, costValueParams, structuralLoadGroupParams } from './graph-builder-params';

test('#13379: Cost builder inputs accept exact IFC vocabularies', () => {
  assert.deepEqual(costScheduleParams({ Name: 'Estimate', PredefinedType: 'ESTIMATE' }),
    { Name: 'Estimate', PredefinedType: 'ESTIMATE' });
  assert.throws(() => costScheduleParams({ Name: 'Estimate', PredefinedType: 'RIGID_JOINED_MEMBER' }), /PredefinedType.*not one of/);
  const AppliedValue = { Type: 'IfcMonetaryMeasure', Value: 0 };
  assert.deepEqual(costValueParams({ AppliedValue }), { AppliedValue });
  assert.throws(() => costValueParams({ AppliedValue: { Type: 'IfcLabel', Value: 0 } }), /AppliedValue\.Type.*not one of/);
});

test('#13379: Structural load groups preserve typed values and omit absent fields', () => {
  const input = { Name: 'Self weight', ActionType: 'PERMANENT_G', ActionSource: 'DEAD_LOAD_G', SelfWeightCoefficients: [0, 0, -1] };
  assert.deepEqual(structuralLoadGroupParams(input), input);
  assert.throws(() => structuralLoadGroupParams({ ...input, ActionSource: 'PERMANENT_G' }), /ActionSource.*not one of/);
});
