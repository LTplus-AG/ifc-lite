/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The list this package may set against the list ifcx-param publishes, for every class, attribute and value. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { targetSchema, type ExportSchemaName } from './schema.js';
import { settableKind, statedValues, typeDefaults, type Member } from './settable-attributes.js';

interface Row { ifc: string; value: string }
interface Published {
  classes: Record<string, { schemas: string[]; typeEntity: string; type: Record<string, Row>; occurrence: Record<string, Row> }>;
  enumerations: Record<string, Record<string, string[]>>;
}
const published = JSON.parse(readFileSync(
  new URL('../../../../tests/vectors/ifcx-param/settable-attributes.json', import.meta.url), 'utf8')) as Published;

/** Deprecated in IFC4.3, so not written there under the class the list has. */
const NOT_WRITTEN = { IFC4: [] as string[], IFC4X3: ['IfcCivilElement'] };
const REPLACED = { IFC4: [] as string[], IFC4X3: ['IfcElectricDistributionBoard'] };
const KIND_OF: Record<string, string> = {
  IfcLabel: 'label', IfcIdentifier: 'label', IfcText: 'text', IfcBoolean: 'boolean', IfcInteger: 'integer',
  IfcPositiveLengthMeasure: 'positive', IfcAreaMeasure: 'number', IfcPressureMeasure: 'number', IfcNormalisedRatioMeasure: 'ratio',
};

describe.each([['IFC4', 'IFC4'], ['IFC4X3', 'IFC4X3_ADD2']] as [ExportSchemaName, string][])('settable attributes in %s', (name, key) => {
  const schema = targetSchema(name);
  const classes = Object.entries(published.classes).filter(([className, { schemas }]) =>
    schemas.includes(key) && !NOT_WRITTEN[name].includes(className) && !REPLACED[name].includes(className));

  it('covers the published classes with their type entities, and no other', () => {
    expect(classes.length).toBeGreaterThan(100);
    for (const [className, { typeEntity }] of classes) expect(schema.typeEntity(className)?.name, className).toBe(typeEntity);
    for (const [className, { schemas }] of Object.entries(published.classes)) {
      // A StandardCase class is written as its base, which both schemas have.
      if (!schemas.includes(key) && !className.endsWith('StandardCase')) expect(schema.typeEntity(className), className).toBeUndefined();
    }
    for (const className of [...NOT_WRITTEN[name], 'IfcFlowTerminal', 'IfcOpeningElement', 'IfcSpace', 'IfcDoorStyle', 'IfcNothing']) {
      expect(schema.typeEntity(className), className).toBeUndefined();
    }
  });

  it('gives every attribute of every class the published kind, and no other attribute any', () => {
    for (const [className, entry] of classes) {
      for (const member of ['type', 'occurrence'] satisfies Member[]) {
        const entity = member === 'type' ? schema.typeEntity(className) : schema.occurrenceEntity(className);
        for (const attribute of entity?.attributes ?? []) {
          const at = `${className} ${member} ${attribute}`;
          const row = Object.hasOwn(entry[member], attribute) ? entry[member][attribute] : undefined;
          const kind = settableKind(schema, className, member, attribute);
          if (row?.value !== 'enum') expect(kind, at).toBe(row && KIND_OF[row.ifc]);
          else expect([...kind as readonly string[]].sort(), at).toEqual([...published.enumerations[row.ifc][key]].sort());
        }
        for (const attribute of Object.keys(entry[member])) expect(entity?.attributes, className).toContain(attribute);
      }
    }
  });
});

describe('stated attributes', () => {
  const ifc4 = targetSchema('IFC4');
  const ifc4x3 = targetSchema('IFC4X3');

  it('writes each kind as its STEP token', () => {
    const { values, skipped, fault } = statedValues(ifc4, 'IfcDoor', 'occurrence', {
      Description: "a 'b' \\ ü", OverallHeight: 2, OverallWidth: 0.9, OperationType: 'SINGLE_SWING_LEFT', Tag: 'T1',
    });
    expect({ skipped, fault }).toEqual({ skipped: [], fault: undefined });
    expect(values).toEqual({
      Description: "'a ''b'' \\\\ \\X2\\00FC\\X0\\'", OverallHeight: '2.', OverallWidth: '0.9', OperationType: '.SINGLE_SWING_LEFT.', Tag: "'T1'",
    });
  });

  it('leaves out what may not be set, has the wrong kind or is out of range', () => {
    const { values, skipped, fault } = statedValues(ifc4x3, 'IfcTendon', 'occurrence', {
      Name: 'x', GlobalId: 'x', ObjectPlacement: 1, TensionForce: 5, ToString: 1, constructor: 1, Tag: 7,
      AnchorageSlip: 0, FrictionCoefficient: 1.5, PreStress: 1e6,
    });
    expect(fault).toBeUndefined();
    expect(values).toEqual({ PreStress: '1000000.' });
    expect(skipped).toHaveLength(9);
  });

  it('refuses an enumeration value the target lacks, and only there', () => {
    const stated = { OperationType: 'LIFTING_HORIZONTAL' };
    expect(statedValues(ifc4, 'IfcDoor', 'type', stated).fault?.code).toBe('enumeration');
    expect(statedValues(ifc4x3, 'IfcDoor', 'type', stated)).toMatchObject({ fault: undefined, values: { OperationType: '.LIFTING_HORIZONTAL.' } });
  });

  it('leaves out an enumeration value that is no string, and goes on', () => {
    for (const PredefinedType of [JSON.parse('{"toString":null}'), ['TEE'], 3, null]) {
      const { values, skipped, deprecated, fault } = statedValues(ifc4x3, 'IfcCableCarrierFitting', 'occurrence', { PredefinedType, Tag: 'x' });
      expect({ values, deprecated, fault }).toEqual({ values: { Tag: "'x'" }, deprecated: [], fault: undefined });
      expect(skipped).toEqual(['PredefinedType has a value its IFC type does not take']);
    }
  });

  it('refuses USERDEFINED without its text', () => {
    expect(statedValues(ifc4, 'IfcValve', 'type', { PredefinedType: 'USERDEFINED' }).fault?.message).toContain('ElementType');
    expect(statedValues(ifc4, 'IfcValve', 'type', { PredefinedType: 'USERDEFINED', ElementType: 'mine' }).fault).toBeUndefined();
    expect(statedValues(ifc4, 'IfcValve', 'occurrence', { PredefinedType: 'USERDEFINED' }).fault?.message).toContain('ObjectType');
    expect(statedValues(ifc4, 'IfcDoor', 'type', { UserDefinedOperationType: 'mine' })).toMatchObject({ values: {}, fault: undefined });
  });

  it('refuses a label over 255 characters, counted as code points after NFC, and takes a longer text', () => {
    const fault = (Tag: string) => statedValues(ifc4, 'IfcValve', 'occurrence', { Tag }).fault?.code;
    expect(fault('x'.repeat(255))).toBeUndefined();
    expect(fault('x'.repeat(256))).toBe('stringLength');
    // NFC writes this letter as two.
    expect(fault('\u0958'.repeat(200))).toBe('stringLength');
    expect(fault('\u{1F3E0}'.repeat(255))).toBeUndefined();
    expect(fault('u\u0308'.repeat(255))).toBeUndefined();
    expect(statedValues(ifc4, 'IfcValve', 'occurrence', { Description: 'x'.repeat(300) }).fault).toBeUndefined();
  });

  it('leaves to the type what the type decides', () => {
    const type = statedValues(ifc4, 'IfcDoor', 'type', { PredefinedType: 'DOOR', OperationType: 'SINGLE_SWING_LEFT' }).values;
    const same = statedValues(ifc4, 'IfcDoor', 'occurrence', { PredefinedType: 'DOOR', OperationType: 'SINGLE_SWING_LEFT', OverallWidth: 1 }, type);
    expect(same).toEqual({ values: { OverallWidth: '1.' }, skipped: [], deprecated: [], fault: undefined });
    const other = statedValues(ifc4, 'IfcDoor', 'occurrence', { PredefinedType: 'GATE', OperationType: 'SINGLE_SWING_RIGHT' }, type);
    expect(other.values).toEqual({});
    expect(other.skipped).toHaveLength(2);
    const open = { PredefinedType: typeDefaults(ifc4, 'IfcDoorType').PredefinedType };
    expect(statedValues(ifc4, 'IfcDoor', 'occurrence', { PredefinedType: 'GATE' }, open).values).toEqual({ PredefinedType: '.GATE.' });
  });

  it('writes a deprecated value as the one IFC4.3 names instead, and says so', () => {
    for (const [stated, written] of [['TEE', 'JUNCTION'], ['CROSS', 'JUNCTION'], ['REDUCER', 'TRANSITION']]) {
      for (const member of ['type', 'occurrence'] satisfies Member[]) {
        const result = statedValues(ifc4x3, 'IfcCableCarrierFitting', member, { PredefinedType: stated });
        expect(result).toMatchObject({ values: { PredefinedType: `.${written}.` }, skipped: [], fault: undefined });
        expect(result.deprecated).toEqual([{ name: `PredefinedType ${stated}`, as: written }]);
        expect(statedValues(ifc4, 'IfcCableCarrierFitting', member, { PredefinedType: stated }))
          .toEqual({ values: { PredefinedType: `.${stated}.` }, skipped: [], deprecated: [], fault: undefined });
      }
    }
  });

  it('writes a value that only the documentation deprecates as it is, and says so', () => {
    const notes = (schema: typeof ifc4, className: string, PredefinedType: string) => {
      const { values, deprecated, fault } = statedValues(schema, className, 'type', { PredefinedType });
      expect([values, fault]).toEqual([{ PredefinedType: `.${PredefinedType}.` }, undefined]);
      return deprecated.length;
    };
    for (const schema of [ifc4, ifc4x3]) {
      for (const value of ['COMPLEX', 'ELEMENT', 'PARTIAL']) expect(notes(schema, 'IfcBuildingElementProxy', value)).toBe(1);
      expect(notes(schema, 'IfcSanitaryTerminal', 'WCSEAT')).toBe(1);
      expect(notes(schema, 'IfcSanitaryTerminal', 'SINK')).toBe(0);
    }
    expect([notes(ifc4, 'IfcFooting', 'CAISSON_FOUNDATION'), notes(ifc4x3, 'IfcFooting', 'CAISSON_FOUNDATION')]).toEqual([0, 1]);
  });

  it('writes the class that replaces a deprecated one, with every value the old one had', () => {
    expect(ifc4x3.typeEntity('IfcElectricDistributionBoard')?.name).toBe('IfcDistributionBoardType');
    expect(ifc4x3.occurrenceEntity('IfcElectricDistributionBoard')?.name).toBe('IfcDistributionBoard');
    expect(ifc4.typeEntity('IfcElectricDistributionBoard')?.name).toBe('IfcElectricDistributionBoardType');
    for (const PredefinedType of published.enumerations.IfcElectricDistributionBoardTypeEnum.IFC4X3_ADD2) {
      expect(statedValues(ifc4x3, 'IfcElectricDistributionBoard', 'type', { PredefinedType, ElementType: 'x' }).fault).toBeUndefined();
    }
  });

  it('refuses deprecated values and skips deprecated attributes', () => {
    expect(statedValues(ifc4, 'IfcWall', 'type', { PredefinedType: 'STANDARD' }).fault?.message).toContain('deprecated');
    expect(statedValues(ifc4x3, 'IfcBuildingElementProxy', 'type', { PredefinedType: 'PROVISIONFORVOID' }).fault?.message).toContain('deprecated');
    expect(statedValues(ifc4, 'IfcBuildingElementProxy', 'type', { PredefinedType: 'PROVISIONFORVOID' }).fault).toBeUndefined();
    for (const schema of [ifc4, ifc4x3]) {
      expect(statedValues(schema, 'IfcReinforcingBar', 'occurrence', { SteelGrade: 'B500', BarLength: 1, NominalDiameter: 1, BarSurface: 'PLAIN', Tag: 'T' }).values).toEqual({ Tag: "'T'" });
      expect(statedValues(schema, 'IfcReinforcingBar', 'type', { BarLength: 1, NominalDiameter: 1 }).values).toEqual({ BarLength: '1.', NominalDiameter: '1.' });
      expect(statedValues(schema, 'IfcReinforcingMesh', 'occurrence', { MeshLength: 1, LongitudinalBarSpacing: 1, TransverseBarNominalDiameter: 1 }).skipped).toHaveLength(3);
      expect(statedValues(schema, 'IfcMechanicalFastener', 'occurrence', { NominalDiameter: 1, NominalLength: 1 }).skipped).toHaveLength(2);
      expect(statedValues(schema, 'IfcPile', 'occurrence', { ConstructionType: 'COMPOSITE' })).toMatchObject({ values: {}, fault: undefined });
      expect(statedValues(schema, 'IfcStairFlight', 'occurrence', { NumberOfRisers: 3, NumberOfTreads: 2, RiserHeight: 1, TreadLength: 1 }).values).toEqual({});
    }
    const bar = { NominalDiameter: 0.01, SheathDiameter: 0.02 };
    expect(statedValues(ifc4, 'IfcTendon', 'type', bar).values).toEqual({});
    expect(statedValues(ifc4x3, 'IfcTendon', 'type', bar).values).toEqual({ NominalDiameter: '0.01', SheathDiameter: '0.02' });
  });
});
