/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { getAttributeXsdTypes } from '@ifc-lite/data';
import { getAttributeNamesForSchema, getSchemaRegistryForVersion, type IfcAttributeValue } from '@ifc-lite/parser';
import { getRealTypedSlots, serializeAttributeSlot, serializeEntityArgs } from './attribute-real-slots.js';
import { resolveExpressBase } from './step-serialization.js';

const VERSIONS = ['IFC2X3', 'IFC4', 'IFC4X3'] as const;

describe('attributes that hold a REAL (#14996)', () => {
  it.each(VERSIONS)('finds every attribute %s declares with a REAL type', (version) => {
    const registry = getSchemaRegistryForVersion(version);
    const missing: string[] = [];
    let found = 0;
    for (const [type, { allAttributes = [] }] of Object.entries(registry.entities)) {
      const real = getRealTypedSlots(type, version);
      allAttributes.forEach((attribute, index) => {
        if (resolveExpressBase(attribute.type, registry) !== 'REAL') return;
        found++;
        if (!real.has(index)) missing.push(`${type}.${attribute.name}`);
      });
    }

    expect(missing).toEqual([]);
    expect(found).toBeGreaterThan(300);
  });

  it.each([
    ['IfcLShapeProfileDef', 'Width', VERSIONS],
    ['IfcCShapeProfileDef', 'Width', VERSIONS],
    ['IfcRectangularPyramid', 'Height', VERSIONS],
    ['IfcRightCircularCone', 'Height', VERSIONS],
    ['IfcRightCircularCylinder', 'Height', VERSIONS],
    ['IfcChamferEdgeFeature', 'Width', ['IFC2X3']],
    ['IfcChamferEdgeFeature', 'Height', ['IFC2X3']],
    ['IfcRigidOperation', 'Height', ['IFC4X3']],
  ] as const)('writes a whole number in %s.%s with a decimal point', (type, name, versions) => {
    for (const version of versions) {
      const index = getAttributeNamesForSchema(type, version).indexOf(name);
      expect(serializeAttributeSlot(type, index, 100, version), version).toBe('100.');
    }
  });

  it.each(VERSIONS)('leaves an attribute that can hold a whole number as it is in %s', (version) => {
    // The XSD table lists both number types here as well, but the pixels are counted.
    const names = getAttributeNamesForSchema('IfcPixelTexture', version);
    for (const name of ['Width', 'Height']) {
      expect(getAttributeXsdTypes(version, 'IfcPixelTexture', name)).toEqual(expect.arrayContaining(['xs:double', 'xs:integer']));
      expect(serializeAttributeSlot('IfcPixelTexture', names.indexOf(name), 100, version)).toBe('100');
    }
    // A SELECT of integer, real and other types.
    expect(getRealTypedSlots('IfcPropertySingleValue', version).has(2)).toBe(false);
  });

  it.each(VERSIONS)('never marks an entity, SELECT, or STRING attribute as REAL in %s (#15069)', (version) => {
    const registry = getSchemaRegistryForVersion(version);
    const bad: string[] = [];
    for (const [type, { allAttributes = [] }] of Object.entries(registry.entities)) {
      for (const index of getRealTypedSlots(type, version)) {
        const attr = allAttributes[index];
        const member = attr?.type.replace(/(\[\])+$/, '') ?? '';
        const inner = / OF (\w+)$/.exec(registry.types[member] ?? '')?.[1] ?? member;
        const base = resolveExpressBase(inner, registry) ?? inner.toUpperCase();
        if (base !== 'REAL' && base !== 'NUMBER') bad.push(`${type}.${attr?.name ?? index}:${attr?.type}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('attributes that hold STEP BINARY literals', () => {
  it.each(VERSIONS)('writes IfcPixelTexture.Pixel entries as ISO 10303-21 BINARY literals in %s', (version) => {
    const pixelIndex = getAttributeNamesForSchema('IfcPixelTexture', version).indexOf('Pixel');
    expect(serializeAttributeSlot('IfcPixelTexture', pixelIndex, ['0FF'], version)).toBe('("0FF")');
    expect(serializeAttributeSlot('IfcPixelTexture', pixelIndex, ['"0FF"'], version)).toBe('("0FF")');
    expect(serializeAttributeSlot('IfcPixelTexture', pixelIndex, ['0ff', '"0"', '"30"', '"31"', '"23b"'], version)).toBe('("0FF","0","30","31","23B")');
    expect(serializeAttributeSlot('IfcPixelTexture', pixelIndex, null, version)).toBe('$');

    const badPixels: IfcAttributeValue[] = [
      ['"0FF'],
      ['0FF"'],
      ['*'],
      ['4FF'],
      ['3A'],
      ['3a1'],
      ['1'],
      ['2'],
      ['3'],
      ['0FF', null],
      ['0FF', '$'],
      ['0FF', '*'],
      [['0FF']],
      '0FF',
    ];
    for (const bad of badPixels) {
      const reasons: string[] = [];
      const token = serializeAttributeSlot('IfcPixelTexture', pixelIndex, bad, version, undefined, undefined, (_attr, reason) => {
        reasons.push(reason);
      });
      expect(token).toBe('$');
      expect(reasons).toHaveLength(1);
    }
  });

  it('throws from serializeEntityArgs on invalid or wrong-depth BINARY values when no onRejected callback is supplied', () => {
    const pixelArgs = (pixel: IfcAttributeValue): IfcAttributeValue[] => [true, true, null, null, null, 1, 1, 1, pixel];

    expect(serializeEntityArgs('IfcPixelTexture', pixelArgs(['0FF']), 'IFC4')).toBe('.T.,.T.,$,$,$,1,1,1,("0FF")');
    expect(serializeEntityArgs('IfcPixelTexture', pixelArgs(null), 'IFC4')).toBe('.T.,.T.,$,$,$,1,1,1,$');

    const invalidPixels: IfcAttributeValue[] = [['0FF', null], ['0FF', '$'], ['0FF', '*'], [['0FF']], '0FF'];
    for (const badPixel of invalidPixels) {
      expect(() => serializeEntityArgs('IfcPixelTexture', pixelArgs(badPixel), 'IFC4')).toThrow(/IfcPixelTexture\.Pixel.*STEP BINARY/);
    }

    const rejectedPixels: IfcAttributeValue[] = [[['0FF']], ['0FF', null]];
    for (const badPixel of rejectedPixels) {
      const rejected: Array<[string, string]> = [];
      const body = serializeEntityArgs('IfcPixelTexture', pixelArgs(badPixel), 'IFC4', undefined, undefined, (attr, reason) => {
        rejected.push([attr, reason]);
      });
      expect(body).toBe('.T.,.T.,$,$,$,1,1,1,$');
      expect(rejected).toHaveLength(1);
      expect(rejected[0][0]).toBe('Pixel');
    }

    const blobArgs = (code: IfcAttributeValue): IfcAttributeValue[] => [true, true, null, null, null, 'PNG', code];
    expect(serializeEntityArgs('IfcBlobTexture', blobArgs('0FF'), 'IFC4')).toBe(".T.,.T.,$,$,$,'PNG',\"0FF\"");
    expect(() => serializeEntityArgs('IfcBlobTexture', blobArgs(['0FF']), 'IFC4')).toThrow(/IfcBlobTexture\.RasterCode.*STEP BINARY/);

    const blobRejected: Array<[string, string]> = [];
    expect(
      serializeEntityArgs('IfcBlobTexture', blobArgs(['0FF']), 'IFC4', undefined, undefined, (attr, reason) => {
        blobRejected.push([attr, reason]);
      }),
    ).toBe(".T.,.T.,$,$,$,'PNG',$");
    expect(blobRejected).toHaveLength(1);
    expect(blobRejected[0][0]).toBe('RasterCode');
  });

  it('respects schema-specific BINARY vs BOOLEAN on IfcBlobTexture.RasterCode', () => {
    const ifc4Index = getAttributeNamesForSchema('IfcBlobTexture', 'IFC4').indexOf('RasterCode');
    expect(serializeAttributeSlot('IfcBlobTexture', ifc4Index, '0ff', 'IFC4')).toBe('"0FF"');
    expect(serializeAttributeSlot('IfcBlobTexture', ifc4Index, '"0FF"', 'IFC4X3')).toBe('"0FF"');

    const ifc2x3Index = getAttributeNamesForSchema('IfcBlobTexture', 'IFC2X3').indexOf('RasterCode');
    expect(serializeAttributeSlot('IfcBlobTexture', ifc2x3Index, true, 'IFC2X3')).toBe('.T.');
  });
});
