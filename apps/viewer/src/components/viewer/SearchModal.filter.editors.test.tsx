/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounted behavioral coverage for the pset/qto rule chip editors rendered via
 * `RuleRow` (#13380).
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useState } from 'react';
import { Rule, type FilterRule } from '@ifc-lite/rules';
import { propValueKey, type FilterValueSchema } from '@/lib/search/filter-schema';
import { cleanup, click, render, type } from '@/test/render.js';
import { RuleRow, type RuleRowProps } from './SearchModal.filter.editors.js';

const PSET_QTO: NonNullable<RuleRowProps['psetQto']> = {
  psets: [
    ['Pset_WallCommon', ['FireRating', 'IsExternal']],
    ['Pset_SlabCommon', ['ThermalTransmittance']],
  ],
  qtos: [
    ['Qto_WallBaseQuantities', [['Length', 'length'], ['NetVolume', 'volume']]],
    ['Qto_SlabBaseQuantities', [['GrossArea', 'area']]],
  ],
};

const VALUE_SCHEMA: FilterValueSchema = {
  materials: [],
  classificationSystems: [],
  classifications: [],
  predefinedTypes: [],
  propertyValues: new Map([
    [propValueKey('Pset_WallCommon', 'FireRating'), ['REI60', 'REI90']],
  ]),
};

afterEach(() => {
  cleanup();
});

function mountControlledRule(initial: FilterRule) {
  let latest: FilterRule = initial;

  function Harness() {
    const [rule, setRule] = useState<FilterRule>(initial);
    return (
      <RuleRow
        rule={rule}
        modelOptions={[]}
        tagOptions={new Map()}
        ifcTypeOptions={[]}
        storeyOptions={[]}
        psetQto={PSET_QTO}
        valueSchema={VALUE_SCHEMA}
        onChange={(next) => {
          latest = next;
          setRule(next);
        }}
        onRemove={() => {}}
      />
    );
  }

  const container = render(<Harness />);
  return {
    container,
    getLatest: () => latest,
  };
}

describe('RuleRow pset/qto editors (#13380)', () => {
  it('resets property name and pattern kinds when the property set changes, and hides value input for valueless ops', () => {
    const initial: FilterRule = Rule.property('Pset_WallCommon', 'FireRating', 'eq', 'REI60', {
      setNameKind: 'regex',
      propertyNameKind: 'regex',
      valueKind: 'regex',
    });
    const { container, getLatest } = mountControlledRule(initial);

    const setInput = container.querySelector<HTMLInputElement>('input[aria-label="Property set name"]');
    const propInput = container.querySelector<HTMLInputElement>('input[aria-label="Property name"]');
    const valueInput = container.querySelector<HTMLInputElement>('input[aria-label="Property value"]');
    assert.ok(setInput && propInput && valueInput, 'property inputs render');

    // Focusing the property value input suggests discovered values for Pset_WallCommon.FireRating.
    click(valueInput);
    const options = [...document.body.querySelectorAll('[role="option"]')].map((el) => el.textContent);
    assert.deepEqual(options, ['REI60']);

    // Typing a new value updates the rule and clears valueKind.
    type(valueInput, 'REI90');
    const afterValue = getLatest();
    assert.equal(afterValue.kind, 'property');
    if (afterValue.kind === 'property') {
      assert.equal(afterValue.value, 'REI90');
      assert.equal(afterValue.valueKind, undefined);
    }

    // Switching the property set clears stale propertyName and kind flags.
    type(setInput, 'Pset_SlabCommon');
    const afterSet = getLatest();
    assert.equal(afterSet.kind, 'property');
    if (afterSet.kind === 'property') {
      assert.equal(afterSet.setName, 'Pset_SlabCommon');
      assert.equal(afterSet.propertyName, '');
      assert.equal(afterSet.setNameKind, undefined);
      assert.equal(afterSet.propertyNameKind, undefined);
    }
    assert.equal(propInput.value, '');

    // Toggling SI read-option control updates valueUnit.
    const siButton = container.querySelector<HTMLButtonElement>('button[aria-pressed]');
    assert.ok(siButton, 'SI toggle renders via ReadOptionControls');
    click(siButton);
    const afterSi = getLatest();
    assert.equal(afterSi.kind, 'property');
    if (afterSi.kind === 'property') {
      assert.equal(afterSi.valueUnit, 'si');
    }

    // Valueless property ops omit the value input altogether.
    cleanup();
    const isSetMount = mountControlledRule(Rule.property('Pset_WallCommon', 'FireRating', 'isSet', ''));
    assert.equal(isSetMount.container.querySelector('input[aria-label="Property value"]'), null);
  });

  it('resets quantity name when the quantity set changes and parses numeric values', () => {
    const initial: FilterRule = Rule.quantity('Qto_WallBaseQuantities', 'Length', 'gt', 2.5, {
      setNameKind: 'regex',
      quantityNameKind: 'regex',
    });
    const { container, getLatest } = mountControlledRule(initial);

    const qsetInput = container.querySelector<HTMLInputElement>('input[aria-label="Quantity set name"]');
    const qtyInput = container.querySelector<HTMLInputElement>('input[aria-label="Quantity name"]');
    const valueInput = container.querySelector<HTMLInputElement>('input[aria-label="Quantity value"]');
    assert.ok(qsetInput && qtyInput && valueInput, 'quantity inputs render');

    // Focusing the quantity name input filters discovered quantities for the active qset.
    click(qtyInput);
    const qtyOptions = [...document.body.querySelectorAll('[role="option"]')].map((el) => el.textContent);
    assert.deepEqual(qtyOptions, ['Length']);

    // Typing a numeric value parses floats; invalid text falls back to 0.
    type(valueInput, '4.75');
    const afterNumeric = getLatest();
    assert.equal(afterNumeric.kind, 'quantity');
    if (afterNumeric.kind === 'quantity') {
      assert.equal(afterNumeric.value, 4.75);
    }

    type(valueInput, '');
    const afterEmpty = getLatest();
    assert.equal(afterEmpty.kind, 'quantity');
    if (afterEmpty.kind === 'quantity') {
      assert.equal(afterEmpty.value, 0);
    }

    // Changing the quantity set clears stale quantityName and kind flags.
    type(qsetInput, 'Qto_SlabBaseQuantities');
    const afterQset = getLatest();
    assert.equal(afterQset.kind, 'quantity');
    if (afterQset.kind === 'quantity') {
      assert.equal(afterQset.setName, 'Qto_SlabBaseQuantities');
      assert.equal(afterQset.quantityName, '');
      assert.equal(afterQset.setNameKind, undefined);
      assert.equal(afterQset.quantityNameKind, undefined);
    }
    assert.equal(qtyInput.value, '');
  });
});
