/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PropertyValueType } from '@ifc-lite/data';
import type { TranslationKey } from '@/i18n';
import {
  detectValueType,
  extractRawValue,
  formatDisplayValue,
  formatValue,
  getTypeNameKey,
  PARSE_INVALID,
  parseValue,
} from './property-editor-values.js';

const t = (key: TranslationKey): string => key;

describe('extractRawValue', () => {
  it('unwraps [IFCTYPE, value] tuples and "IFCTYPE,value" strings', () => {
    assert.equal(extractRawValue(['IFCLABEL', 'Wall A']), 'Wall A');
    assert.equal(extractRawValue(['ifcreal', 2.5]), 2.5);
    assert.equal(extractRawValue('IFCTEXT,a,b'), 'a,b');
    assert.equal(extractRawValue('IFCLABEL,'), '');
  });

  it('leaves untyped values and nullish inputs untouched', () => {
    assert.deepEqual(extractRawValue(['FOO', 'bar']), ['FOO', 'bar']);
    assert.deepEqual(extractRawValue(['IFCLABEL', 'a', 'b']), ['IFCLABEL', 'a', 'b']);
    assert.equal(extractRawValue('plain, text'), 'plain, text');
    assert.equal(extractRawValue(null), null);
    assert.equal(extractRawValue(undefined), undefined);
  });
});

describe('formatValue', () => {
  it('formats raw and typed values for inline edit inputs', () => {
    assert.equal(formatValue(null), '');
    assert.equal(formatValue(undefined), '');
    assert.equal(formatValue(['IFCLABEL', null]), '');
    assert.equal(formatValue(true), 'true');
    assert.equal(formatValue(['IFCBOOLEAN', false]), 'false');
    assert.equal(formatValue(0), '0');
    assert.equal(formatValue(['IFCREAL', 1.5]), '1.5');
    assert.equal(formatValue([1, 2]), '[1,2]');
    assert.equal(formatValue('IFCLABEL,Door'), 'Door');
  });
});

describe('formatDisplayValue', () => {
  it('renders nullish values as an em dash', () => {
    assert.equal(formatDisplayValue(null, t), '\u2014');
    assert.equal(formatDisplayValue(undefined, t), '\u2014');
  });

  it('translates booleans and STEP logical enums', () => {
    assert.equal(formatDisplayValue(true, t), 'propertyEditor.inline.true');
    assert.equal(formatDisplayValue(false, t), 'propertyEditor.inline.false');
    assert.equal(formatDisplayValue('.T.', t), 'propertyEditor.inline.true');
    assert.equal(formatDisplayValue('.f.', t), 'propertyEditor.inline.false');
    assert.equal(formatDisplayValue(['IFCLOGICAL', '.U.'], t), 'common.unknown');
  });

  it('formats numbers, arrays, and plain text', () => {
    assert.equal(formatDisplayValue(42, t), (42).toLocaleString());
    assert.equal(
      formatDisplayValue(3.14159265, t),
      (3.14159265).toLocaleString(undefined, { maximumFractionDigits: 6 }),
    );
    assert.equal(formatDisplayValue([1, 2], t), '[1,2]');
    assert.equal(formatDisplayValue('IFCLABEL,Beam', t), 'Beam');
  });
});

describe('detectValueType', () => {
  it('detects IFC tuple prefixes', () => {
    assert.equal(detectValueType(['IFCBOOLEAN', true], PropertyValueType.String), PropertyValueType.Boolean);
    assert.equal(detectValueType(['IFCLOGICAL', '.U.'], PropertyValueType.String), PropertyValueType.Boolean);
    assert.equal(detectValueType(['IFCREAL', 1], PropertyValueType.String), PropertyValueType.Real);
    assert.equal(detectValueType(['IFCINTEGER', 2], PropertyValueType.String), PropertyValueType.Integer);
    assert.equal(detectValueType(['IFCIDENTIFIER', 'A1'], PropertyValueType.String), PropertyValueType.Identifier);
    assert.equal(detectValueType(['IFCLABEL', 'L1'], PropertyValueType.String), PropertyValueType.Label);
    assert.equal(detectValueType(['IFCTEXT', 'note'], PropertyValueType.Label), PropertyValueType.String);
  });

  it('detects "IFCTYPE,value" strings, STEP logical enums, and JS primitives', () => {
    assert.equal(detectValueType('IFCREAL,2.5', PropertyValueType.String), PropertyValueType.Real);
    assert.equal(detectValueType('IFCINTEGER,4', PropertyValueType.String), PropertyValueType.Integer);
    assert.equal(detectValueType('IFCIDENTIFIER,ID-1', PropertyValueType.String), PropertyValueType.Identifier);
    assert.equal(detectValueType('IFCLABEL,Wall', PropertyValueType.String), PropertyValueType.Label);
    assert.equal(detectValueType('IFCTEXT,Body', PropertyValueType.Label), PropertyValueType.String);
    assert.equal(detectValueType('.T.', PropertyValueType.String), PropertyValueType.Boolean);
    assert.equal(detectValueType('.U.', PropertyValueType.String), PropertyValueType.Boolean);
    assert.equal(detectValueType(false, PropertyValueType.String), PropertyValueType.Boolean);
    assert.equal(detectValueType(0, PropertyValueType.String), PropertyValueType.Integer);
    assert.equal(detectValueType(3.25, PropertyValueType.String), PropertyValueType.Real);
    assert.equal(detectValueType('free text', PropertyValueType.Label), PropertyValueType.Label);
  });
});

describe('parseValue', () => {
  it('returns PARSE_INVALID for non-numeric Real and Integer inputs', () => {
    assert.equal(parseValue('abc', PropertyValueType.Real), PARSE_INVALID);
    assert.equal(parseValue('abc', PropertyValueType.Integer), PARSE_INVALID);
  });

  it('parses valid numbers including zero and treats empty input as null', () => {
    assert.equal(parseValue('0', PropertyValueType.Real), 0);
    assert.equal(parseValue('0', PropertyValueType.Integer), 0);
    assert.equal(parseValue('1.50', PropertyValueType.Real), 1.5);
    assert.equal(parseValue('-7.9', PropertyValueType.Integer), -7);
    assert.equal(parseValue('', PropertyValueType.Real), null);
    assert.equal(parseValue('', PropertyValueType.Integer), null);
  });

  it('parses Boolean and Logical values with empty string as null', () => {
    assert.equal(parseValue('', PropertyValueType.Boolean), null);
    assert.equal(parseValue('', PropertyValueType.Logical), null);
    assert.equal(parseValue('TRUE', PropertyValueType.Boolean), true);
    assert.equal(parseValue('false', PropertyValueType.Logical), false);
  });

  it('passes text types through verbatim', () => {
    assert.equal(parseValue('  spaced ', PropertyValueType.Label), '  spaced ');
    assert.equal(parseValue('', PropertyValueType.String), '');
  });
});

describe('getTypeNameKey', () => {
  it('maps each PropertyValueType to its i18n key', () => {
    assert.equal(getTypeNameKey(PropertyValueType.Label), 'propertyEditor.valueType.label');
    assert.equal(getTypeNameKey(PropertyValueType.Identifier), 'propertyEditor.valueType.identifier');
    assert.equal(getTypeNameKey(PropertyValueType.Real), 'propertyEditor.valueType.real');
    assert.equal(getTypeNameKey(PropertyValueType.Integer), 'propertyEditor.valueType.integer');
    assert.equal(getTypeNameKey(PropertyValueType.Boolean), 'propertyEditor.valueType.boolean');
    assert.equal(getTypeNameKey(PropertyValueType.Logical), 'propertyEditor.valueType.logical');
    assert.equal(getTypeNameKey(PropertyValueType.String), 'propertyEditor.valueType.string');
  });
});
