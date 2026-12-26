/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema-shaped STEP writer guards (#15350 PR 2):
 *  - unsupported objects and non-scalar `{ typed }` payloads refused with warning;
 *  - declared text slots (scalar + 40 text-list slots + IFC2X3 IfcTable.Name) quote token-like strings;
 *  - declared reference slots (scalar, 1,247 1D ref lists, 6 2D B-spline ControlPointsList) enforce exact depth
 *    and refuse null/$/star inside lists;
 *  - scalar named-ref edits refuse non-reference text with old token kept + warning;
 *  - all-slots schema sweep across IFC2X3/IFC4/IFC4X3 + public fixture round-trip with zero false refusals.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PropertyValueType, stepString, type IfcAttributeValue } from '@ifc-lite/data';
import { decodeIfcString } from '@ifc-lite/encoding';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { getSchemaRegistryForVersion, IfcParser, StepTokenizer } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';
import { getRealTypedSlots, serializeAttributeSlot } from './attribute-real-slots.js';
import { getStringTypedSlots } from './attribute-slot-types.js';
import { serializeNamedAttribute, serializePositionalOverride } from './step-attribute-serializers.js';
import { applySourceLineMutations } from './step-attribute-mutations.js';
import { applyOverlayEntityOverrides } from './step-overlay-attribute-overrides.js';
import { splitTopLevelListItems, splitTopLevelStepArguments } from './step-argument-parser.js';
import { frameArgs, stepRecordFrame } from './step-record-frame.js';
import { textEdit } from './step-serialization.js';
import type { IfcSchemaVersion } from './schema-converter.js';

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');
const ROOM_REF = { 'ifc-lite::entityPath': '/m0/point' } as unknown as IfcAttributeValue;

describe('#15350 PR 2: declared text, reference, and object guards', () => {
  it('quotes text-list slots (e.g. TagList, MiddleNames) and refuses wrong depth or non-text leaves', () => {
    const warnings: string[] = [];
    const created = serializeAttributeSlot(
      'IfcCartesianPointList3D',
      1,
      ['#12', '.T.', '*', '$', "O'x"],
      'IFC4X3',
      undefined,
      undefined,
      (name, reason) => warnings.push(`${name}: ${reason}`),
    );
    expect(created).toBe("('#12','.T.','*','$','O''x')");
    expect(warnings).toEqual([]);

    const edited = serializePositionalOverride(
      'IfcPerson',
      3,
      ['#12', '.USERDEFINED.', '*'],
      "('Old')",
      getRealTypedSlots('IfcPerson', 'IFC4'),
      'IFC4',
      undefined,
      undefined,
      (_v, reason) => warnings.push(reason ?? 'bad'),
    );
    expect(edited).toBe("('#12','.USERDEFINED.','*')");
    expect(warnings).toEqual([]);

    for (const bad of ['#12', [['#12']], [12], ['#12', null]] as unknown as IfcAttributeValue[]) {
      const rej: string[] = [];
      expect(serializeAttributeSlot('IfcCartesianPointList3D', 1, bad, 'IFC4X3', undefined, undefined, (_n, r) => rej.push(r))).toBe('$');
      expect(rej).toEqual(['expected a STEP text list']);

      const editRej: string[] = [];
      expect(serializePositionalOverride('IfcCartesianPointList3D', 1, bad, "('A')", new Set(), 'IFC4X3', undefined, undefined, (_v, r) => editRej.push(r ?? ''))).toBeNull();
      expect(editRej).toEqual(['expected a STEP text list']);
    }
  });

  it('enforces exact list depth and valid leaves on reference lists (e.g. IfcRelAggregates.RelatedObjects)', () => {
    const warnings: string[] = [];
    expect(serializeAttributeSlot('IfcRelAggregates', 5, ['#012', '#13'], 'IFC4', undefined, undefined, (_n, r) => warnings.push(r)))
      .toBe('(#12,#13)');
    expect(serializeAttributeSlot('IfcRelAggregates', 5, [], 'IFC4', undefined, undefined, (_n, r) => warnings.push(r)))
      .toBe('()');
    expect(warnings).toEqual([]);

    for (const bad of [
      '#12',
      [['#12']],
      [[['#12']]],
      ['#12', ['#13']],
      ['#12', null],
      ['#12', '$'],
      ['#12', '*'],
      ['#12', 'not-a-ref'],
    ] as unknown as IfcAttributeValue[]) {
      const rej: string[] = [];
      expect(serializeAttributeSlot('IfcRelAggregates', 5, bad, 'IFC4', undefined, undefined, (_n, r) => rej.push(r))).toBe('$');
      expect(rej).toEqual(['expected a STEP reference list']);

      const editRej: string[] = [];
      expect(serializePositionalOverride('IfcRelAggregates', 5, bad, '(#12)', new Set(), 'IFC4', undefined, undefined, (_v, r) => editRej.push(r ?? ''))).toBeNull();
      expect(editRej).toEqual(['expected a STEP reference list']);
    }
  });

  it('recognizes B-spline 2D ControlPointsList in IFC4 and IFC4X3 and enforces depth 2', () => {
    for (const version of ['IFC4', 'IFC4X3'] as const) {
      for (const cls of ['IfcBSplineSurface', 'IfcBSplineSurfaceWithKnots', 'IfcRationalBSplineSurfaceWithKnots']) {
        const okWarnings: string[] = [];
        expect(serializeAttributeSlot(cls, 2, [['#012', '#13'], ['#14', '#15']], version, undefined, undefined, (_n, r) => okWarnings.push(r)))
          .toBe('((#12,#13),(#14,#15))');
        expect(okWarnings).toEqual([]);

        for (const bad of ['#12', ['#12'], [[['#12']]], [['#12'], '#13'], [['#12', null]]] as unknown as IfcAttributeValue[]) {
          const rej: string[] = [];
          expect(serializeAttributeSlot(cls, 2, bad, version, undefined, undefined, (_n, r) => rej.push(r))).toBe('$');
          expect(rej).toEqual(['expected a STEP reference nested list']);
        }
      }
    }
  });

  it('quotes IfcTable.Name in IFC2X3 across named, positional, and creation paths', () => {
    expect(getStringTypedSlots('IfcTable', 'IFC2X3').has(0)).toBe(true);
    expect(serializeNamedAttribute('IfcTable', 0, '#12', '$', new Set(), 'IFC2X3')).toBe("'#12'");
    expect(serializeAttributeSlot('IfcTable', 0, '#12', 'IFC2X3')).toBe("'#12'");
    expect(serializeAttributeSlot('IfcTable', 0, '*', 'IFC2X3')).toBe("'*'");
    expect(serializeAttributeSlot('IfcTable', 0, ' $ ', 'IFC2X3')).toBe("' $ '");
    expect(serializeAttributeSlot('IfcTable', 0, '$', 'IFC2X3')).toBe('$');
    expect(serializePositionalOverride('IfcTable', 0, '.T.', '$', new Set(), 'IFC2X3')).toBe("'.T.'");
  });

  it('keeps whole-slot $ and * allowed wherever main allows them, and refuses unsupported objects with warning', () => {
    expect(serializeAttributeSlot('IfcRelAggregates', 5, '$', 'IFC4')).toBe('$');
    expect(serializeAttributeSlot('IfcRelAggregates', 5, '*', 'IFC4')).toBe('*');
    expect(serializeAttributeSlot('IfcRelAggregates', 5, null, 'IFC4')).toBe('$');
    expect(serializeAttributeSlot('IfcCartesianPointList3D', 1, '$', 'IFC4X3')).toBe('$');
    expect(serializeAttributeSlot('IfcCartesianPointList3D', 1, '*', 'IFC4X3')).toBe('*');
    expect(serializeAttributeSlot('IfcWall', 2, textEdit('$'), 'IFC4')).toBe("'$'");
    expect(serializeAttributeSlot('IfcWall', 2, stepString('#12'), 'IFC4')).toBe("'#12'");

    const rejCreate: string[] = [];
    expect(serializeAttributeSlot('IfcRelAggregates', 5, ['#12', ROOM_REF], 'IFC4', undefined, undefined, (n, r) => rejCreate.push(`${n}: ${r}`)))
      .toBe('$');
    expect(rejCreate).toEqual(['RelatedObjects: this object is not a supported STEP attribute value']);

    const rejSource: string[] = [];
    const orig = "#10=IFCRELAGGREGATES('g',$,$,$,#1,(#2));";
    const mutated = applySourceLineMutations(
      { getPositionalMutationsForEntity: () => new Map([[5, [['#3']]]]) } as unknown as Parameters<typeof applySourceLineMutations>[0],
      10,
      orig,
      'IFCRELAGGREGATES',
      undefined,
      'IFC4',
      true,
      (attr, reason) => rejSource.push(`${attr}: ${reason}`),
    );
    expect(mutated.text).toBe(orig);
    expect(mutated.positional).toBe(false);
    expect(rejSource).toEqual(['RelatedObjects: expected a STEP reference list']);
  });

  it('refuses non-reference text in scalar named reference edits while preserving the old token', () => {
    const warnings: string[] = [];
    const orig = "#5=IFCWALL('g',#2,'W',$,$,#3,#4,$,.STANDARD.);";
    const mutated = applySourceLineMutations(
      null,
      5,
      orig,
      'IFCWALL',
      new Map([['OwnerHistory', '[object Object]']]),
      'IFC4',
      false,
      (attr, reason) => warnings.push(`${attr}: ${reason}`),
    );
    expect(mutated.text).toBe(orig);
    expect(mutated.attributed).toBe(false);
    expect(warnings).toEqual(['OwnerHistory: expected a STEP reference value']);

    const overlayWarnings: string[] = [];
    const overlayArgs = applyOverlayEntityOverrides(
      "'g',#2,'W',$,$,#3,#4,$,.STANDARD.",
      'IfcWall',
      new Map([['OwnerHistory', 'not-a-ref']]),
      null,
      'IFC4',
      (attr, reason) => overlayWarnings.push(`${attr}: ${reason}`),
    );
    expect(overlayArgs).toBe("'g',#2,'W',$,$,#3,#4,$,.STANDARD.");
    expect(overlayWarnings).toEqual(['OwnerHistory: expected a STEP reference value']);
  });

  it('refuses scalar named edits on text-list and reference-list slots, keeping old lists and warning', () => {
    const personOrig = "#8=IFCPERSON($,'Doe','Ann',('M'),$,$,$,$);";
    const personWarns: string[] = [];
    const personMut = applySourceLineMutations(
      null,
      8,
      personOrig,
      'IFCPERSON',
      new Map([['MiddleNames', '#12']]),
      'IFC4',
      false,
      (attr, reason) => personWarns.push(`${attr}: ${reason}`),
    );
    expect(personMut.text).toBe(personOrig);
    expect(personMut.attributed).toBe(false);
    expect(personWarns).toEqual(['MiddleNames: expected a STEP text list']);

    const relOrig = "#9=IFCRELAGGREGATES('g',$,$,$,#1,(#2));";
    const relWarns: string[] = [];
    const relMut = applySourceLineMutations(
      null,
      9,
      relOrig,
      'IFCRELAGGREGATES',
      new Map([['RelatedObjects', '#7']]),
      'IFC4',
      false,
      (attr, reason) => relWarns.push(`${attr}: ${reason}`),
    );
    expect(relMut.text).toBe(relOrig);
    expect(relMut.attributed).toBe(false);
    expect(relWarns).toEqual(['RelatedObjects: expected a STEP reference list']);

    const overlayWarns: string[] = [];
    const overlayRel = applyOverlayEntityOverrides(
      "'g',$,$,$,#1,(#2)",
      'IfcRelAggregates',
      new Map([['RelatedObjects', '#7']]),
      null,
      'IFC4',
      (attr, reason) => overlayWarns.push(`${attr}: ${reason}`),
    );
    expect(overlayRel).toBe("'g',$,$,$,#1,(#2)");
    expect(overlayWarns).toEqual(['RelatedObjects: expected a STEP reference list']);
  });

  it('refuses unsupported objects inside typed segment index arrays without throwing when reject is present', () => {
    const badSeg = [{ typed: { type: 'IfcLineIndex', value: [1, ROOM_REF] } }] as unknown as IfcAttributeValue;
    const rejCreate: string[] = [];
    expect(serializeAttributeSlot('IfcIndexedPolyCurve', 1, badSeg, 'IFC4', undefined, undefined, (n, r) => rejCreate.push(`${n}: ${r}`)))
      .toBe('$');
    expect(rejCreate).toEqual(['Segments: this object is not a supported STEP attribute value']);

    const rejEdit: string[] = [];
    expect(serializePositionalOverride('IfcIndexedPolyCurve', 1, badSeg, '(IFCLINEINDEX((1,2)))', new Set(), 'IFC4', undefined, undefined, (_v, r) => rejEdit.push(r ?? '')))
      .toBeNull();
    expect(rejEdit).toEqual(['this object is not a supported STEP attribute value']);
  });

  it('writes parser/room [type, value] tuples as typed SELECT tokens across scalar and aggregate SELECT slots', () => {
    for (const version of ['IFC2X3', 'IFC4', 'IFC4X3'] as const) {
      const warns: string[] = [];
      expect(serializeAttributeSlot('IfcTrimmedCurve', 1, [['IFCPARAMETERVALUE', 1.5]], version, undefined, undefined, (_n, r) => warns.push(r)))
        .toBe('(IFCPARAMETERVALUE(1.5))');
      expect(serializeAttributeSlot('IfcTrimmedCurve', 2, ['#12', ['IFCPARAMETERVALUE', 3]], version, undefined, undefined, (_n, r) => warns.push(r)))
        .toBe('(#12,IFCPARAMETERVALUE(3.))');
      expect(serializePositionalOverride('IfcTrimmedCurve', 1, [['IFCPARAMETERVALUE', 1.5]], '$', new Set(), version, undefined, undefined, (_v, r) => warns.push(r ?? '')))
        .toBe('(IFCPARAMETERVALUE(1.5))');
      expect(warns).toEqual([]);
    }

    // Scalar SELECT slots
    expect(serializeAttributeSlot('IfcAppliedValue', 2, ['IFCMONETARYMEASURE', 5], 'IFC4')).toBe('IFCMONETARYMEASURE(5.)');
    expect(serializeAttributeSlot('IfcPropertySingleValue', 2, ['IFCLABEL', 'Wall A'], 'IFC4')).toBe("IFCLABEL('Wall A')");
    // Aggregate SELECT slots
    expect(serializeAttributeSlot('IfcIndexedPolyCurve', 1, [['IFCLINEINDEX', [1, 2]], ['IFCARCINDEX', [2, 3, 4]]], 'IFC4'))
      .toBe('(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)))');
    expect(serializeAttributeSlot('IfcPropertyListValue', 2, [['IFCLABEL', '#12'], ['IFCLENGTHMEASURE', 3]], 'IFC4'))
      .toBe("(IFCLABEL('#12'),IFCLENGTHMEASURE(3.))");
    // Text list slot must NOT reinterpret ['IFCPARAMETERVALUE', '1.5'] as a typed token
    expect(serializeAttributeSlot('IfcCartesianPointList3D', 1, ['IFCPARAMETERVALUE', '1.5'], 'IFC4X3'))
      .toBe("('IFCPARAMETERVALUE','1.5')");

    // Aggregate defined-type SELECT members (IfcComplexNumber, IfcCompoundPlaneAngleMeasure, IfcPropertySetDefinitionSet)
    expect(serializeAttributeSlot('IfcPropertySingleValue', 2, ['IFCCOMPLEXNUMBER', [1.5, 2.5]], 'IFC4'))
      .toBe('IFCCOMPLEXNUMBER((1.5,2.5))');
    expect(serializeAttributeSlot('IfcPropertySingleValue', 2, ['IFCCOMPOUNDPLANEANGLEMEASURE', [10, 20, 30]], 'IFC4'))
      .toBe('IFCCOMPOUNDPLANEANGLEMEASURE((10,20,30))');
    for (const version of ['IFC4', 'IFC4X3'] as const) {
      const warns: string[] = [];
      expect(serializeAttributeSlot('IfcRelDefinesByProperties', 5, ['IFCPROPERTYSETDEFINITIONSET', ['#012', '#22']], version, undefined, undefined, (_n, r) => warns.push(r)))
        .toBe('IFCPROPERTYSETDEFINITIONSET((#12,#22))');
      expect(serializePositionalOverride('IfcRelDefinesByProperties', 5, ['IFCPROPERTYSETDEFINITIONSET', ['#12', '#22']], '#10', new Set(), version, undefined, undefined, (_v, r) => warns.push(r ?? '')))
        .toBe('IFCPROPERTYSETDEFINITIONSET((#12,#22))');
      expect(serializeAttributeSlot('IfcRelDefinesByProperties', 5, ['#012', '#22'], version, undefined, undefined, (_n, r) => warns.push(r)))
        .toBe('(#12,#22)');
      expect(serializePositionalOverride('IfcRelDefinesByProperties', 5, ['#12', '#22'], '#10', new Set(), version, undefined, undefined, (_v, r) => warns.push(r ?? '')))
        .toBe('(#12,#22)');
      expect(warns).toEqual([]);
    }
    // Scalar payload for an aggregate SELECT member refuses instead of falling through
    const rejScalarForAgg: string[] = [];
    expect(serializeAttributeSlot('IfcPropertySingleValue', 2, ['IFCCOMPLEXNUMBER', 1], 'IFC4', undefined, undefined, (n, r) => rejScalarForAgg.push(`${n}: ${r}`)))
      .toBe('$');
    expect(rejScalarForAgg[0]).toContain('NominalValue:');
    expect(serializePositionalOverride('IfcPropertySingleValue', 2, ['IFCCOMPLEXNUMBER', 1], '$', new Set(), 'IFC4', undefined, undefined, (_v, r) => rejScalarForAgg.push(r ?? '')))
      .toBeNull();
    expect(rejScalarForAgg).toHaveLength(2);

    // Exhaustive table covering every declared SELECT defined-type category across IFC2X3/IFC4/IFC4X3
    const selectTable: Array<{
      entity: string; slot: number; version: IfcSchemaVersion;
      valid: IfcAttributeValue; expected: string;
      invalid: IfcAttributeValue;
    }> = [
      // 7 scalar EXPRESS bases
      { entity: 'IfcPropertySingleValue', slot: 2, version: 'IFC4', valid: ['IFCLENGTHMEASURE', 3], expected: 'IFCLENGTHMEASURE(3.)', invalid: ['IFCLENGTHMEASURE', [3]] },
      { entity: 'IfcPropertySingleValue', slot: 2, version: 'IFC4', valid: ['IFCLABEL', 'Wall'], expected: "IFCLABEL('Wall')", invalid: ['IFCLABEL', ['Wall']] },
      { entity: 'IfcPropertySingleValue', slot: 2, version: 'IFC4', valid: ['IFCINTEGER', 7], expected: 'IFCINTEGER(7)', invalid: ['IFCINTEGER', [7]] },
      { entity: 'IfcPropertySingleValue', slot: 2, version: 'IFC4', valid: ['IFCCOUNTMEASURE', 4], expected: 'IFCCOUNTMEASURE(4.)', invalid: ['IFCCOUNTMEASURE', [4]] },
      { entity: 'IfcPropertySingleValue', slot: 2, version: 'IFC4', valid: ['IFCBOOLEAN', true], expected: 'IFCBOOLEAN(.T.)', invalid: ['IFCBOOLEAN', [true]] },
      { entity: 'IfcPropertySingleValue', slot: 2, version: 'IFC4', valid: ['IFCLOGICAL', '.U.'], expected: 'IFCLOGICAL(.U.)', invalid: ['IFCLOGICAL', ['.U.']] },
      { entity: 'IfcPropertySingleValue', slot: 2, version: 'IFC4', valid: ['IFCBINARY', '0'], expected: "IFCBINARY('0')", invalid: ['IFCBINARY', ['0']] },
      // 5 aggregate defined types
      { entity: 'IfcPropertySingleValue', slot: 2, version: 'IFC4', valid: ['IFCCOMPLEXNUMBER', [1.5, 2.5]], expected: 'IFCCOMPLEXNUMBER((1.5,2.5))', invalid: ['IFCCOMPLEXNUMBER', [1.5]] },
      { entity: 'IfcPropertySingleValue', slot: 2, version: 'IFC4', valid: ['IFCCOMPOUNDPLANEANGLEMEASURE', [10, 20, 30]], expected: 'IFCCOMPOUNDPLANEANGLEMEASURE((10,20,30))', invalid: ['IFCCOMPOUNDPLANEANGLEMEASURE', [10, 20]] },
      { entity: 'IfcIndexedPolyCurve', slot: 1, version: 'IFC4', valid: [['IFCLINEINDEX', [1, 2]]], expected: '(IFCLINEINDEX((1,2)))', invalid: [['IFCLINEINDEX', [1]]] },
      { entity: 'IfcIndexedPolyCurve', slot: 1, version: 'IFC4', valid: [['IFCARCINDEX', [1, 2, 3]]], expected: '(IFCARCINDEX((1,2,3)))', invalid: [['IFCARCINDEX', [1, 2]]] },
      { entity: 'IfcRelDefinesByProperties', slot: 5, version: 'IFC4', valid: ['IFCPROPERTYSETDEFINITIONSET', ['#012', '#22']], expected: 'IFCPROPERTYSETDEFINITIONSET((#12,#22))', invalid: ['IFCPROPERTYSETDEFINITIONSET', ['bad']] },
      // 1 enum defined type in SELECT (IFC2X3/IFC4 IfcPresentationStyleSelect)
      { entity: 'IfcPresentationStyleAssignment', slot: 0, version: 'IFC4', valid: [['IFCNULLSTYLE', '.NULL.']], expected: '(IFCNULLSTYLE(.NULL.))', invalid: [['IFCNULLSTYLE', 'bad']] },
    ];
    for (const row of selectTable) {
      const okWarns: string[] = [];
      expect(serializeAttributeSlot(row.entity, row.slot, row.valid, row.version, undefined, undefined, (_n, r) => okWarns.push(r))).toBe(row.expected);
      expect(serializePositionalOverride(row.entity, row.slot, row.valid, '$', new Set(), row.version, undefined, undefined, (_v, r) => okWarns.push(r ?? ''))).toBe(row.expected);
      expect(okWarns).toEqual([]);

      const badCreate: string[] = [];
      expect(serializeAttributeSlot(row.entity, row.slot, row.invalid, row.version, undefined, undefined, (_n, r) => badCreate.push(r))).toBe('$');
      expect(badCreate).toHaveLength(1);
      const badEdit: string[] = [];
      expect(serializePositionalOverride(row.entity, row.slot, row.invalid, '$', new Set(), row.version, undefined, undefined, (_v, r) => badEdit.push(r ?? ''))).toBeNull();
      expect(badEdit).toHaveLength(1);
    }
    // Unsupported or non-member SELECT tuples refuse the whole slot with warning (no fallthrough or throw)
    const rejNonMember: string[] = [];
    expect(serializeAttributeSlot('IfcTrimmedCurve', 1, [['IFCPARAMETERVALUE', 1], ['IFCLABEL', 'x']], 'IFC4', undefined, undefined, (n, r) => rejNonMember.push(`${n}: ${r}`)))
      .toBe('$');
    expect(rejNonMember).toHaveLength(1);
    expect(rejNonMember[0]).toContain('Trim1:');
    expect(rejNonMember[0]).toContain('IfcTrimmingSelect');

    const rejNestedRef: string[] = [];
    expect(serializePositionalOverride('IfcTrimmedCurve', 1, [['#12']], '(#12)', new Set(), 'IFC4', undefined, undefined, (_v, r) => rejNestedRef.push(r ?? '')))
      .toBeNull();
    expect(rejNestedRef[0]).toContain('IfcTrimmingSelect');

    const rejBadComplex: string[] = [];
    expect(serializeAttributeSlot('IfcPropertySingleValue', 2, ['IFCCOMPLEXNUMBER', [1.5]], 'IFC4', undefined, undefined, (n, r) => rejBadComplex.push(`${n}: ${r}`)))
      .toBe('$');
    expect(rejBadComplex[0]).toContain('NominalValue:');

    // Unsupported object inside a typed tuple is refused with warning (both create and edit)
    const rejCreate: string[] = [];
    expect(serializeAttributeSlot('IfcTrimmedCurve', 1, [['IFCPARAMETERVALUE', ROOM_REF]], 'IFC4', undefined, undefined, (n, r) => rejCreate.push(`${n}: ${r}`)))
      .toBe('$');
    expect(rejCreate).toEqual(['Trim1: this object is not a supported STEP attribute value']);

    const rejEdit: string[] = [];
    expect(serializePositionalOverride('IfcTrimmedCurve', 1, [['IFCPARAMETERVALUE', ROOM_REF]], '(#12)', new Set(), 'IFC4', undefined, undefined, (_v, r) => rejEdit.push(r ?? '')))
      .toBeNull();
    expect(rejEdit).toEqual(['this object is not a supported STEP attribute value']);
  });

  it('all-slots sweep across IFC2X3, IFC4, and IFC4X3: every text and reference slot at every depth', () => {
    const TEXTS = ['#12', '#012', '.T.', '.U.', '.USERDEFINED.', '*', '12', '1.5', '(#1)', "IFCLABEL('x')", '[object Object]', ' #12 ', "O'x"];
    const q = (t: string) => `'${t.replace(/'/g, "''")}'`;
    const faults: string[] = [];
    let checks = 0;

    for (const v of ['IFC2X3', 'IFC4', 'IFC4X3'] as const) {
      const r = getSchemaRegistryForVersion(v);
      const kind = (t: string, seen = new Set<string>()): { base: string; depth: number } => {
        const depth = (t.match(/\[\]/g) ?? []).length;
        const name = t.replace(/\[\]/g, '');
        if (Object.prototype.hasOwnProperty.call(r.entities, name)) return { base: 'ref', depth };
        if (Object.prototype.hasOwnProperty.call(r.enums, name)) return { base: 'enum', depth };
        if (seen.has(name)) return { base: 'other', depth };
        seen.add(name);
        const members = Object.prototype.hasOwnProperty.call(r.selects, name) ? r.selects[name] : undefined;
        if (members?.length) {
          const kinds = members.map((m) => kind(m, new Set(seen)));
          return { base: kinds.every((k) => k.base === 'ref' && k.depth === 0) ? 'ref' : 'select', depth };
        }
        const alias = Object.prototype.hasOwnProperty.call(r.types, name) ? r.types[name] : name;
        const agg = /^(?:LIST|SET|ARRAY|BAG)\s*\[[^\]]*\]\s*OF\s+(?:UNIQUE\s+)?(\w+)/i.exec(alias);
        if (agg) { const inner = kind(agg[1], seen); return { base: inner.base, depth: depth + 1 + inner.depth }; }
        if (/^ENUMERATION\b/i.test(alias)) return { base: 'enum', depth };
        if (/^STRING\b/i.test(alias)) return { base: 'string', depth };
        const next = /^\w+$/.exec(alias)?.[0];
        if (next && next !== name) { const k = kind(next, seen); return { base: k.base, depth: depth + k.depth }; }
        return { base: 'other', depth };
      };

      for (const e of Object.values(r.entities)) {
        (e.allAttributes ?? []).forEach((at, i) => {
          const k = kind(at.type);
          const depth = k.depth + (at.isArray || at.isList || at.isSet ? 1 : 0);
          const nest = (x: unknown, d = depth): IfcAttributeValue => {
            let o: unknown = x;
            for (let j = 0; j < d; j++) o = [o];
            return o as IfcAttributeValue;
          };
          const step = (x: string) => '('.repeat(depth) + x + ')'.repeat(depth);
          if (k.base === 'string') {
            for (const text of TEXTS) {
              checks += 2;
              const gotCreate = serializeAttributeSlot(e.name, i, nest(text), v, undefined, undefined, () => {});
              const gotEdit = serializePositionalOverride(e.name, i, nest(text), '$', getRealTypedSlots(e.name, v), v, undefined, undefined, () => {});
              if (gotCreate !== step(q(text))) faults.push(`create ${v} ${e.name}.${at.name} (${text}) => ${gotCreate}`);
              if (gotEdit !== step(q(text))) faults.push(`edit ${v} ${e.name}.${at.name} (${text}) => ${gotEdit}`);
            }
          }
          if (k.base === 'ref') {
            checks += 2;
            const gotCreate = serializeAttributeSlot(e.name, i, nest('#12'), v, undefined, undefined, () => {});
            const gotEdit = serializePositionalOverride(e.name, i, nest('#12'), '$', getRealTypedSlots(e.name, v), v, undefined, undefined, () => {});
            if (gotCreate !== step('#12')) faults.push(`create ${v} ${e.name}.${at.name} => ${gotCreate}`);
            if (gotEdit !== step('#12')) faults.push(`edit ${v} ${e.name}.${at.name} => ${gotEdit}`);
            // Wrong depth (+1) must be refused on both paths.
            const rejCreate: string[] = [];
            const rejEdit: string[] = [];
            serializeAttributeSlot(e.name, i, nest('#12', depth + 1), v, undefined, undefined, (_n, reason) => rejCreate.push(reason));
            serializePositionalOverride(e.name, i, nest('#12', depth + 1), '$', getRealTypedSlots(e.name, v), v, undefined, undefined, (_val, reason) => rejEdit.push(reason ?? ''));
            if (rejCreate.length !== 1 || rejEdit.length !== 1) faults.push(`depth+1 not refused on ${v} ${e.name}.${at.name}`);
          }
        });
      }
    }

    expect(checks).toBeGreaterThan(200_000);
    expect(faults).toEqual([]);
  }, 30_000);

  it('refuses zero valid attribute values across real public IFC fixtures', () => {
    const parseStepToken = (raw: string): IfcAttributeValue => {
      const t = raw.trim();
      if (t === '$') return null;
      if (t === '*') return '*';
      if (t === '.T.') return true;
      if (t === '.F.') return false;
      if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) {
        return decodeIfcString(t.slice(1, -1).replace(/''/g, "'"));
      }
      if (/^#\d+$/.test(t) || /^\.[A-Z0-9_]+\.$/i.test(t)) return t;
      if (t.startsWith('(') && t.endsWith(')')) {
        const inner = t.slice(1, -1).trim();
        if (inner === '') return [];
        const items = splitTopLevelListItems(inner);
        return items ? items.map(parseStepToken) : null;
      }
      const typed = /^([A-Z][A-Z0-9_]*)\(([\s\S]*)\)$/i.exec(t);
      if (typed) return { typed: { type: typed[1], value: parseStepToken(typed[2]) as string | number | boolean } };
      if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(t)) {
        const n = Number(t);
        if (Number.isFinite(n)) return n;
      }
      return t;
    };

    const fixtures = [
      'apps/landing/samples/hello-wall.ifc',
      'apps/landing/public/world/model/terrace.ifc',
      'apps/viewer/public/samples/building-architecture.ifc',
      'apps/viewer/public/samples/infra-bridge.ifc',
      'apps/viewer/public/_fixtures/AC20-FZK-Haus.ifc',
    ];
    let totalAttrs = 0;
    const refusals: string[] = [];

    const decoder = new TextDecoder();
    for (const rel of fixtures) {
      const bytes = new Uint8Array(readFileSync(join(REPO_ROOT, rel)));
      const text = decoder.decode(bytes);
      const m = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/i.exec(text);
      const s = (m?.[1] ?? 'IFC4').toUpperCase();
      const schema: IfcSchemaVersion = s.includes('2X3') ? 'IFC2X3' : s.includes('4X3') ? 'IFC4X3' : 'IFC4';
      for (const ref of new StepTokenizer(bytes).scanEntitiesFast()) {
        const line = decoder.decode(bytes.subarray(ref.offset, ref.offset + ref.length));
        const frame = stepRecordFrame(line);
        if (!frame) continue;
        const rawArgs = splitTopLevelStepArguments(frameArgs(line, frame));
        if (!rawArgs) continue;
        const realSlots = getRealTypedSlots(ref.type, schema);
        for (let i = 0; i < rawArgs.length; i++) {
          const val = parseStepToken(rawArgs[i]);
          totalAttrs++;
          serializeAttributeSlot(ref.type, i, val, schema, undefined, undefined, (n, r) => {
            refusals.push(`${rel} create ${ref.type}.${n}: ${r} (raw=${rawArgs[i]})`);
          });
          serializePositionalOverride(ref.type, i, val, rawArgs[i], realSlots, schema, undefined, undefined, (_v, r) => {
            refusals.push(`${rel} edit ${ref.type}[${i}]: ${r ?? 'not-a-number'} (raw=${rawArgs[i]})`);
          });
        }
      }
    }

    expect(totalAttrs).toBeGreaterThan(95_000);
    expect(refusals).toEqual([]);
  }, 30_000);

  it('reports refused HasProperties on consumed regenerated sets once, ordered before source warnings, and stays quiet on deletion-only (#15350)', async () => {
    const src = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
      "FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0aaaaaaaaaaaaaaaaaaaaa',$,'P',$,$,$,$,$,$);",
      "#10=IFCWALL('0bbbbbbbbbbbbbbbbbbbbb',$,'W1',$,$,$,$,$,.NOTDEFINED.);",
      "#11=IFCWALL('0ccccccccccccccccccccc',$,'W2',$,$,$,$,$,.NOTDEFINED.);",
      "#21=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('ok'),$);",
      "#30=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('old'),$);",
      "#34=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'Pset_Shared',$,(#30));",
      "#35=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#10,#11),#34);",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
    const parse = async () => new IfcParser().parseColumnar(new TextEncoder().encode(src).buffer, { disableWorkerScan: true });

    // 1. Both owners regenerate #34 (consumed/withheld) while normal source #21 also has a refused edit:
    //    #34 warns ONCE (deduplicated across owners) and appears BEFORE #21's source warning.
    const both = await parse();
    const bothView = new MutablePropertyView(null, 'm');
    bothView.setPositionalAttribute(34, 4, { typed: { type: 'IFC;BAD', value: 1 } });
    bothView.setPositionalAttribute(21, 0, { typed: { type: 'IFC;BAD', value: 1 } });
    bothView.setProperty(10, 'Pset_Shared', 'Note', 'w1', PropertyValueType.String);
    bothView.setProperty(11, 'Pset_Shared', 'Note', 'w2', PropertyValueType.String);
    const bothRes = new StepExporter(both, bothView).export({ schema: 'IFC4', applyMutations: true });
    expect(bothRes.stats.warnings).toEqual([
      'entity #34: attribute HasProperties not written - expected a STEP reference list',
      'entity #21: attribute Name not written - expected a STEP text value',
    ]);

    // 2. Split shared set (only #10 edits; #11 keeps original #34): #34 survives in source pass, no duplicate warning.
    const split = await parse();
    const splitView = new MutablePropertyView(null, 'm');
    splitView.setPositionalAttribute(34, 4, { typed: { type: 'IFC;BAD', value: 1 } });
    splitView.setProperty(10, 'Pset_Shared', 'Note', 'w1', PropertyValueType.String);
    const splitRes = new StepExporter(split, splitView).export({ schema: 'IFC4', applyMutations: true });
    expect(splitRes.stats.warnings).toEqual([
      'entity #34: attribute HasProperties not written - expected a STEP reference list',
    ]);

    // 3. Deletion-only stays quiet.
    const del = await parse();
    const delView = new MutablePropertyView(null, 'm');
    delView.setPositionalAttribute(34, 4, { typed: { type: 'IFC;BAD', value: 1 } });
    delView.deletePropertySet(10, 'Pset_Shared');
    delView.deletePropertySet(11, 'Pset_Shared');
    const delRes = new StepExporter(del, delView).export({ schema: 'IFC4', applyMutations: true });
    expect(delRes.stats.warnings).toEqual([]);
  });
});
