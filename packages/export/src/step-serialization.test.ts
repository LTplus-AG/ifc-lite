/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, stepString, serializeValue, type IfcAttributeValue } from '@ifc-lite/data';
import {
  serializeAttributeValue,
  serializeSlotValue,
  serializeStepValue,
  serializeTypedMarker,
  resolveExpressBase,
  tokenIsRealLiteral,
  textEdit,
  toStepReal,
  toStepInteger,
  escapeStepString,
} from './step-serialization.js';
import { SCHEMA_REGISTRY } from '@ifc-lite/parser';
import { serializePropertyValue } from './property-value-serialization.js';
import { toStepRealScaled } from './unit-normalize.js';

describe('literal authoring strings (#9876)', () => {
  it.each(['$', '*', '#42', '.AREA.', "O'Brien"])('preserves %j without changing intentional markers', value => {
    expect(serializeStepValue(stepString(value))).toBe(serializeValue(stepString(value)));
    expect(serializeStepValue([stepString(value)])).toBe(`(${serializeValue(stepString(value))})`);
    expect(serializeStepValue('$')).toBe('$');
    expect(serializeStepValue('*')).toBe('*');
  });
});

describe('#15350 unsupported objects in STEP attributes', () => {
  const roomRef = { 'ifc-lite::entityPath': '/m0/point' } as unknown as IfcAttributeValue;

  it('refuses raw room references rather than stringifying them', () => {
    expect(() => serializeStepValue(roomRef)).toThrow('Unsupported STEP attribute value');
    expect(() => serializeStepValue(['#12', roomRef])).toThrow('Unsupported STEP attribute value');
    const rejected: unknown[] = [];
    serializeSlotValue(roomRef, { reject: (value) => rejected.push(value) });
    expect(rejected).toEqual([roomRef]);
  });

  it('refuses ambiguous markers and invalid typed payloads', () => {
    for (const value of [
      { typed: { type: 'IfcLabel', value: roomRef } },
      { typed: { type: 'IfcLineIndex', value: [1, roomRef] } },
      { typed: { type: 'IfcLabel', value: 'text' }, literal: 'other text' },
    ] as unknown as IfcAttributeValue[]) {
      expect(() => serializeStepValue(value)).toThrow('Unsupported STEP attribute value');
      const rejected: unknown[] = [];
      serializeSlotValue([value], { reject: (rejectedValue) => rejected.push(rejectedValue) });
      expect(rejected).toHaveLength(1);
    }
  });

  it('writes recognized markers and literal text in lists', () => {
    expect(serializeStepValue([{ real: 7 }, { typed: { type: 'IfcBoolean', value: true } }, stepString('#13'), textEdit('$')]))
      .toBe("(7.,IFCBOOLEAN(.T.),'#13','$')");
  });
});

describe('resolveExpressBase', () => {
  it('resolves defined types to their EXPRESS primitive, following alias chains', () => {
    expect(resolveExpressBase('IfcBoolean')).toBe('BOOLEAN');
    expect(resolveExpressBase('IfcLogical')).toBe('LOGICAL');
    expect(resolveExpressBase('IfcInteger')).toBe('INTEGER');
    expect(resolveExpressBase('IfcLengthMeasure')).toBe('REAL');
    // nested alias: IfcPositiveLengthMeasure -> IfcLengthMeasure -> REAL
    expect(resolveExpressBase('IfcPositiveLengthMeasure')).toBe('REAL');
    expect(resolveExpressBase('IfcLabel')).toBe('STRING');
  });

  it('returns null for unknown types and entity/select types', () => {
    expect(resolveExpressBase('IfcWall')).toBeNull();
    expect(resolveExpressBase('NotARealType')).toBeNull();
  });
});

describe('serializeTypedMarker', () => {
  it('emits a type-qualified token per the declared primitive', () => {
    expect(serializeTypedMarker('IfcBoolean', true)).toBe('IFCBOOLEAN(.T.)');
    expect(serializeTypedMarker('IfcBoolean', false)).toBe('IFCBOOLEAN(.F.)');
    expect(serializeTypedMarker('IfcLengthMeasure', 3)).toBe('IFCLENGTHMEASURE(3.)');
    expect(serializeTypedMarker('IfcInteger', 5)).toBe('IFCINTEGER(5)');
    expect(serializeTypedMarker('IfcLabel', "O'Brien")).toBe("IFCLABEL('O''Brien')");
    // subsumes { real }
    expect(serializeTypedMarker('IfcReal', 450)).toBe('IFCREAL(450.)');
  });

  it('is reachable through the { typed } marker in serializeStepValue', () => {
    expect(serializeStepValue({ typed: { type: 'IfcBoolean', value: true } })).toBe('IFCBOOLEAN(.T.)');
    expect(serializeStepValue({ typed: { type: 'IfcLengthMeasure', value: 3 } })).toBe('IFCLENGTHMEASURE(3.)');
  });

  it('writes the digits of an integer beyond 2^53 as given, not the nearest double', () => {
    for (const digits of ['1234567890123456789', '-9007199254740993', '+9007199254740993']) {
      expect(serializeTypedMarker('IfcInteger', digits)).toBe(`IFCINTEGER(${digits})`);
      expect(serializeTypedMarker('IfcCountMeasure', digits)).toBe(`IFCCOUNTMEASURE(${digits})`);
    }
    // Smaller text, and every REAL, keeps the form it had.
    expect(serializeTypedMarker('IfcInteger', '9007199254740991')).toBe('IFCINTEGER(9007199254740991)');
    expect(serializeTypedMarker('IfcCountMeasure', '3')).toBe('IFCCOUNTMEASURE(3.)');
    expect(serializeTypedMarker('IfcReal', '3')).toBe('IFCREAL(3.)');
  });

  // The marker accepts `value: string`, so a caller may copy a STEP token or a
  // word straight from the parser. Boolean/logical inner values must normalize
  // rather than fall to JS truthiness (`'.F.'` is a truthy string).
  it('normalizes string / numeric boolean and logical inner values', () => {
    expect(serializeTypedMarker('IfcBoolean', '.F.')).toBe('IFCBOOLEAN(.F.)');
    expect(serializeTypedMarker('IfcBoolean', 'false')).toBe('IFCBOOLEAN(.F.)');
    expect(serializeTypedMarker('IfcBoolean', 0)).toBe('IFCBOOLEAN(.F.)');
    expect(serializeTypedMarker('IfcBoolean', '.T.')).toBe('IFCBOOLEAN(.T.)');
    expect(serializeTypedMarker('IfcLogical', '.T.')).toBe('IFCLOGICAL(.T.)');
    expect(serializeTypedMarker('IfcLogical', '.F.')).toBe('IFCLOGICAL(.F.)');
    expect(serializeTypedMarker('IfcLogical', '.U.')).toBe('IFCLOGICAL(.U.)');
    expect(serializeTypedMarker('IfcLogical', 'UNKNOWN')).toBe('IFCLOGICAL(.U.)');
  });
});

describe('tokenIsRealLiteral', () => {
  it('recognizes REAL literals with either sign', () => {
    for (const t of ['0.4', '-0.4', '+0.4', '4.', '1.5E-7', '+1E3', '-2.E+5']) {
      expect(tokenIsRealLiteral(t)).toBe(true);
    }
  });

  it('rejects INTEGER literals and non-numeric tokens', () => {
    for (const t of ['4', '-4', '+4', '#42', '.AREA.', '$', "'x'", '']) {
      expect(tokenIsRealLiteral(t)).toBe(false);
    }
  });
});

/** A conforming STEP REAL: mantissa carries a decimal point, exponent (if any)
 *  is uppercase `E`. Rejects the invalid `5e-8.` / lowercase-`e` forms. */
const STEP_REAL_RE = /^-?\d+\.\d*(?:E[+-]?\d+)?$/;

describe('toStepReal', () => {
  it('rewrites exponential magnitudes into valid STEP REAL literals', () => {
    // Regression: these previously produced `5e-8.` / `1e+21.` (invalid) or a
    // lowercase `e`, all nonconforming ISO-10303-21.
    expect(toStepReal(5e-8)).toBe('5.E-8');
    expect(toStepReal(1e21)).toBe('1.E+21');
    expect(toStepReal(1.5e-7)).toBe('1.5E-7');
  });

  it('keeps normal-magnitude values with a decimal point', () => {
    expect(toStepReal(0.001)).toBe('0.001');
    expect(toStepReal(100)).toBe('100.');
    expect(toStepReal(-0.35)).toBe('-0.35');
  });

  // EXPORT-STEP-5 (#7679): a NaN measure used to be written as a real zero.
  it('refuses non-finite input instead of writing a made-up 0.', () => {
    for (const v of [NaN, Infinity, -Infinity]) {
      expect(() => toStepReal(v)).toThrow(/no finite value/);
    }
  });

  it('writes an INTEGER only for a finite value below 1e21', () => {
    expect(toStepInteger(-0)).toBe('0');
    expect(toStepInteger(2 ** 53 - 1)).toBe('9007199254740991');
    // Beyond 2^53 the digits are still a STEP INTEGER (an i64 such as 1e16).
    expect(toStepInteger(1e16)).toBe('10000000000000000');
    expect(toStepInteger(1e20)).toBe('100000000000000000000');
    for (const v of [NaN, Infinity, 1e21, -1e21]) expect(toStepInteger(v)).toBeNull();
  });

  it('serializePropertyValue omits an Integer that has no STEP spelling', () => {
    expect(serializePropertyValue('abc', PropertyValueType.Integer)).toBe('$');
    expect(serializePropertyValue(1e21, PropertyValueType.Integer)).toBe('$');
    expect(serializePropertyValue(Infinity, PropertyValueType.Integer)).toBe('$');
    expect(serializePropertyValue(2.6, PropertyValueType.Integer)).toBe('IFCINTEGER(3)');
  });

  it('every output matches the STEP REAL grammar', () => {
    for (const v of [5e-8, 1e21, 1.5e-7, 0.001, 100, -0.35, -2.5e12, 3.14]) {
      expect(toStepReal(v)).toMatch(STEP_REAL_RE);
    }
  });
});

describe('serializePropertyValue (Real)', () => {
  it('emits a valid STEP REAL inside IFCREAL for exponential and normal values', () => {
    expect(serializePropertyValue(5e-8, PropertyValueType.Real)).toBe('IFCREAL(5.E-8)');
    expect(serializePropertyValue(1e21, PropertyValueType.Real)).toBe('IFCREAL(1.E+21)');
    expect(serializePropertyValue(1.5e-7, PropertyValueType.Real)).toBe('IFCREAL(1.5E-7)');
    expect(serializePropertyValue(0.001, PropertyValueType.Real)).toBe('IFCREAL(0.001)');
    expect(serializePropertyValue(100, PropertyValueType.Real)).toBe('IFCREAL(100.)');
    expect(serializePropertyValue(-0.35, PropertyValueType.Real)).toBe('IFCREAL(-0.35)');
  });

  it('maps non-finite Real input to $', () => {
    expect(serializePropertyValue(NaN, PropertyValueType.Real)).toBe('$');
    expect(serializePropertyValue(Infinity, PropertyValueType.Real)).toBe('$');
    expect(serializePropertyValue(-Infinity, PropertyValueType.Real)).toBe('$');
    expect(serializePropertyValue('not a number', PropertyValueType.Real)).toBe('$');
  });
});

describe('serializeAttributeValue (string attributes)', () => {
  // A source attribute already written as a quoted STEP string must stay a
  // quoted string — user free-text can never be reinterpreted as a typed token.
  const stringToken = "'Old Name'";

  it('quotes free-text that resembles STEP tokens', () => {
    expect(serializeAttributeValue('#12', stringToken)).toBe("'#12'");
    expect(serializeAttributeValue('$', stringToken)).toBe("'$'");
    expect(serializeAttributeValue('*', stringToken)).toBe("'*'");
    expect(serializeAttributeValue('.FOO.', stringToken)).toBe("'.FOO.'");
  });

  it('escapes apostrophes inside a string attribute value', () => {
    expect(serializeAttributeValue("O'Brien", stringToken)).toBe("'O''Brien'");
  });

  it('clears a string attribute to $ on empty input', () => {
    expect(serializeAttributeValue('', stringToken)).toBe('$');
  });

  it('still infers typed tokens when the source token is not a quoted string', () => {
    // Enum source -> enum; numeric source -> number; ref passthrough.
    expect(serializeAttributeValue('bar', '.FOO.')).toBe('.BAR.');
    expect(serializeAttributeValue('5', '3')).toBe('5');
    expect(serializeAttributeValue('#7', '$')).toBe('#7');
  });

  it('escapes quotes and backslashes together', () => {
    expect(serializeAttributeValue("a'b\\c", stringToken)).toBe("'a''b\\\\c'");
    expect(serializeAttributeValue("\\'", stringToken)).toBe("'\\\\'''");
  });

  it("treats a value of two literal quote chars ('') as content, not empty", () => {
    expect(serializeAttributeValue("''", stringToken)).toBe("''''''");
  });

  it('preserves leading/trailing whitespace of a string value verbatim', () => {
    expect(serializeAttributeValue('  padded  ', stringToken)).toBe("'  padded  '");
    // Whitespace-wrapped token-lookalikes stay strings too.
    expect(serializeAttributeValue(' $ ', stringToken)).toBe("' $ '");
    expect(serializeAttributeValue(' #12 ', stringToken)).toBe("' #12 '");
  });

  it('recognizes a quoted source token with surrounding whitespace', () => {
    expect(serializeAttributeValue('#12', "  'Old'  ")).toBe("'#12'");
  });

  it("does not mistake a lone quote char token (') for a quoted string", () => {
    // Malformed 1-char token: falls through to inference, quoting the value.
    expect(serializeAttributeValue('free text', "'")).toBe("'free text'");
  });
});

describe('toStepRealScaled', () => {
  it('formats scaled values through the shared STEP REAL rewrite', () => {
    expect(toStepRealScaled(5e-8)).toBe('5.E-8');
    expect(toStepRealScaled(1e21)).toBe('1.E+21');
    expect(toStepRealScaled(-0)).toBe('0.');
    expect(toStepRealScaled(NaN)).toBe('0.');
    expect(toStepRealScaled(Infinity)).toBe('0.');
    expect(toStepRealScaled(-Infinity)).toBe('0.');
    // 12-sig-digit rounding erases FP noise from unit multiplies.
    expect(toStepRealScaled(0.1 + 0.2)).toBe('0.3');
    for (const v of [Number.MAX_VALUE, Number.MIN_VALUE, -1.5e-300, 1e-7, 123.456]) {
      expect(toStepRealScaled(v)).toMatch(STEP_REAL_RE);
    }
  });
});

/**
 * `escapeStepString` no longer has an implementation here (#3300): this
 * package re-exports `@ifc-lite/data`'s. Full coverage -- non-ASCII `\X2\`/
 * `\X4\` directives, one-space-per-control-char (#3284), and the vector
 * comparison against `ifc_lite_export::step_text::escape` -- lives once, in
 * `packages/data/src/step-serializers.test.ts`. This is a wiring check that
 * the re-export resolves to a working function, not a second copy of that
 * suite.
 */
describe('escapeStepString (re-exported from @ifc-lite/data, #3300)', () => {
  it('escapes quotes, backslashes and non-ASCII the way @ifc-lite/data does', () => {
    expect(escapeStepString("O'Brien\\x")).toBe("O''Brien\\\\x");
    expect(escapeStepString('\u00C4')).toBe('\\X2\\00C4\\X0\\');
  });
});

/**
 * F4 M-export-a (CORE-6): numbers are recognised by core's one grammar, in the
 * value AND in the token being replaced. The same rows, with the same expected
 * text, are `attribute_value_reads_numbers_by_the_core_grammar` in
 * `rust/export/src/step_log/attrs_tests.rs`.
 */
describe('serializeAttributeValue (the shared number grammar)', () => {
  it.each([
    ['3', '.5', '3.'],
    ['.5', '1', '0.5'],
    ['+1', '2', '1'],
    ['1.E5', '2.', '100000.'],
    ['2.5', '+1.', '2.5'],
    ['7', '1.E3', '7.'],
    ['1E400', '2', '$'],
    ['1..2', '2', "'1..2'"],
    ['12abc', '2', "'12abc'"],
    ['5', "'x'", "'5'"],
    ['5', '$', "'5'"],
  ])('%j over %j is %j', (value, current, expected) => {
    expect(serializeAttributeValue(value, current)).toBe(expected);
  });
});

describe('serializeTypedMarker type-name guard', () => {
  it('refuses a type name that would break out of the attribute list', () => {
    for (const bad of ["IfcLabel('x'));\n#999=IFCWALL(", 'IfcLabel(', 'Ifc Label', 'Ifc;', '', '1abc']) {
      expect(() => serializeTypedMarker(bad, 'x')).toThrow(/not an IFC identifier/);
    }
    expect(serializeTypedMarker('IfcLabel', 'x')).toBe("IFCLABEL('x')");
  });
});

describe('defined-type base lookup ignores spelling (#8312)', () => {
  it('resolves upper-case and prefix-less names to the same base', () => {
    for (const name of ['IfcLengthMeasure', 'IFCLENGTHMEASURE', 'ifclengthmeasure', 'LengthMeasure', 'LENGTHMEASURE']) {
      expect(resolveExpressBase(name)).toBe('REAL');
    }
    expect(resolveExpressBase('IFCPOSITIVELENGTHMEASURE')).toBe('REAL');
    expect(resolveExpressBase('IFCNOSUCHTYPE')).toBeNull();
    expect(resolveExpressBase('CONSTRUCTOR')).toBeNull();
  });

  it('sees a type added to a registry after an earlier lookup', () => {
    const registry = { ...SCHEMA_REGISTRY, types: { ...SCHEMA_REGISTRY.types } };
    expect(resolveExpressBase('IFCCUSTOMMEASURE', registry)).toBeNull();
    registry.types.IfcCustomMeasure = 'REAL';
    expect(resolveExpressBase('IFCCUSTOMMEASURE', registry)).toBe('REAL');
  });

  it('encodes the inner value from the base, not the JSON shape', () => {
    for (const name of ['IfcLengthMeasure', 'IFCLENGTHMEASURE', 'LengthMeasure']) {
      expect(serializeTypedMarker(name, 3)).toBe('IFCLENGTHMEASURE(3.)');
    }
    expect(serializeTypedMarker('LABEL', 42)).toBe("IFCLABEL('42')");
    expect(serializeTypedMarker('ifcboolean', 'false')).toBe('IFCBOOLEAN(.F.)');
    expect(serializeTypedMarker('COUNTMEASURE', 3)).toBe('IFCCOUNTMEASURE(3.)');
  });
});

// #8447: indexed-polycurve segments must keep their defined aggregate type.
describe('typed indexed segments', () => {
  it('writes line and arc indices without converting integers into references', () => {
    expect(serializeTypedMarker('IfcLineIndex', [1, 2, 3])).toBe('IFCLINEINDEX((1,2,3))');
    expect(serializeTypedMarker('IfcArcIndex', [2, 3, 4])).toBe('IFCARCINDEX((2,3,4))');
  });
  it('refuses invalid segment aggregates instead of emitting malformed STEP', () => {
    expect(() => serializeTypedMarker('IfcArcIndex', [1, 2])).toThrow(/segment indices/);
    expect(() => serializeTypedMarker('IfcLineIndex', [0, 2])).toThrow(/segment indices/);
    expect(() => serializeTypedMarker('IfcLineIndex', [1, Infinity])).toThrow(/segment indices/);
    expect(() => serializeTypedMarker('IfcLabel', [1, 2])).toThrow(/segment indices/);
  });
});

it('#13360 review round 4 finding 1 exports serializeStepValue from both the export barrel and step-records', async () => {
  const [barrel, stepRecords] = await Promise.all([
    import('./index.js'),
    import('./step-records.js'),
  ]);
  expect(typeof barrel.serializeStepValue).toBe('function');
  expect(stepRecords.serializeStepValue).toBe(barrel.serializeStepValue);
});
