/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `select-qualification.ts` had no test file. Its behaviour was reachable only
 * through `step-exporter.test.ts`, which pins the AMBIGUOUS direction (the
 * `{ typed }` marker escape hatch) — so a mutation sweep found that making
 * `#`-references qualifiable and flipping the boolean preference from
 * `IfcBoolean` to `IfcLogical` both left the suite green.
 *
 * Both write a non-conformant or wrong-typed token into the exported STEP file:
 * `IFCDESCRIPTIVEMEASURE('#5')` where an entity reference belongs, and
 * `IFCLOGICAL(.T.)` where a strict reader expects `IFCBOOLEAN(.T.)`.
 */

import { describe, it, expect } from 'vitest';
import { getSchemaRegistryForVersion } from '@ifc-lite/parser';
import { getRealTypedSlots, serializeAttributeSlot } from './attribute-real-slots.js';
import { getSelectDefinedLeaves, getSelectMembers, serializeQualifiedSelectSlot } from './select-qualification.js';
import { serializePositionalOverride } from './step-attribute-serializers.js';

describe('serializeQualifiedSelectSlot — unambiguous members', () => {
  it('qualifies a bare boolean as IfcBoolean, not IfcLogical', () => {
    // IfcPropertySingleValue.NominalValue is IfcValue, whose defined-type
    // leaves contain EXACTLY ONE BOOLEAN (IfcBoolean) and EXACTLY ONE LOGICAL
    // (IfcLogical). Both resolve unambiguously, so only the declared
    // preference order decides — which is precisely what must be pinned.
    expect(serializeQualifiedSelectSlot('IFCPROPERTYSINGLEVALUE', 2, true)).toBe('IFCBOOLEAN(.T.)');
    expect(serializeQualifiedSelectSlot('IFCPROPERTYSINGLEVALUE', 2, false)).toBe('IFCBOOLEAN(.F.)');
  });

  it('qualifies a string in a slot whose SELECT has exactly one STRING member', () => {
    // IfcCurveStyle.CurveWidth is IfcSizeSelect: one STRING leaf
    // (IfcDescriptiveMeasure), several REAL leaves.
    expect(serializeQualifiedSelectSlot('IFCCURVESTYLE', 2, 'thick')).toBe(
      "IFCDESCRIPTIVEMEASURE('thick')",
    );
  });

  it('leaves an ambiguous REAL family to the caller marker', () => {
    // Same slot, a number: IfcSizeSelect has FIVE REAL leaves, so there is no
    // single right answer and the auto-qualifier must decline.
    expect(serializeQualifiedSelectSlot('IFCCURVESTYLE', 2, 3)).toBeNull();
  });
});

describe('serializeQualifiedSelectSlot — values that are never qualifiable', () => {
  it('declines an entity reference even in a slot with one unambiguous STRING member', () => {
    // `#5` is an ENTITY member of the SELECT and must serialize as a bare
    // reference. Qualifying it would emit IFCDESCRIPTIVEMEASURE('#5') — a
    // quoted string where the file needs a live link, so the reference is lost.
    expect(serializeQualifiedSelectSlot('IFCCURVESTYLE', 2, '#5')).toBeNull();
    expect(serializeQualifiedSelectSlot('IFCCURVESTYLE', 2, '  #1234  ')).toBeNull();
  });

  it('declines the null and derived markers and an enum token', () => {
    expect(serializeQualifiedSelectSlot('IFCCURVESTYLE', 2, '$')).toBeNull();
    expect(serializeQualifiedSelectSlot('IFCCURVESTYLE', 2, '*')).toBeNull();
    expect(serializeQualifiedSelectSlot('IFCCURVESTYLE', 2, '.NOTDEFINED.')).toBeNull();
  });

  it('declines a non-finite number', () => {
    expect(serializeQualifiedSelectSlot('IFCCURVESTYLE', 2, NaN)).toBeNull();
    expect(serializeQualifiedSelectSlot('IFCCURVESTYLE', 2, Infinity)).toBeNull();
  });
});

describe('serializeQualifiedSelectSlot — slots that are not SELECTs', () => {
  it('declines a slot the schema does not type as a scalar SELECT', () => {
    // IfcWall.Name is IfcLabel, a plain defined type — not this pass's business.
    expect(serializeQualifiedSelectSlot('IFCWALL', 2, 'W-01')).toBeNull();
  });

  it('declines an entity the registry does not know', () => {
    expect(serializeQualifiedSelectSlot('IFCNOTAREALENTITY', 0, true)).toBeNull();
  });

  it('declines an out-of-range slot index', () => {
    expect(serializeQualifiedSelectSlot('IFCCURVESTYLE', 99, 'thick')).toBeNull();
  });
});

// (#8142) The step-log table generator walks IFC4X3's `IfcValue` through
// IFC4X3's own registry, not the IFC4 pin.
describe('getSelectDefinedLeaves with a registry', () => {
  it('resolves members and bases against the registry it is given', () => {
    const ifc4x3 = getSchemaRegistryForVersion('IFC4X3');
    expect(getSelectDefinedLeaves('IfcValue').get('IfcCountMeasure')).toBe('NUMBER');
    expect(getSelectDefinedLeaves('IfcValue', ifc4x3).get('IfcCountMeasure')).toBe('INTEGER');
    expect(getSelectDefinedLeaves('IfcValue', ifc4x3).get('IfcURIReference')).toBe('STRING');
    expect(getSelectDefinedLeaves('IfcValue').has('IfcURIReference')).toBe(false);
  });

  it('lists aggregate members, which have no base, among the select members', () => {
    expect(getSelectMembers('IfcValue')).toContain('IfcComplexNumber');
    expect(getSelectDefinedLeaves('IfcValue').has('IfcComplexNumber')).toBe(false);
  });
});

// (#14981) IFC2X3 declares stiffness attributes on the four boundary-condition
// classes as direct REAL measures, not SELECTs. Wrapping them in a type name
// produces schema-invalid STEP.
describe('serializeQualifiedSelectSlot with a schema registry (#14981)', () => {
  const ifc2x3 = getSchemaRegistryForVersion('IFC2X3');
  const ifc4 = getSchemaRegistryForVersion('IFC4');
  const ifc4x3 = getSchemaRegistryForVersion('IFC4X3');

  it.each([
    ['IFCBOUNDARYNODECONDITION', [1, 2, 3, 4, 5, 6], 'IFCLINEARSTIFFNESSMEASURE(2000.)'],
    ['IFCBOUNDARYNODECONDITIONWARPING', [1, 2, 3, 4, 5, 6, 7], 'IFCLINEARSTIFFNESSMEASURE(2000.)'],
    ['IFCBOUNDARYEDGECONDITION', [1, 2, 3, 4, 5, 6], 'IFCMODULUSOFLINEARSUBGRADEREACTIONMEASURE(2000.)'],
    ['IFCBOUNDARYFACECONDITION', [1, 2, 3], 'IFCMODULUSOFSUBGRADEREACTIONMEASURE(2000.)'],
  ] as const)('does not type-qualify %s stiffness slots in IFC2X3, while IFC4 still qualifies them', (entity, slots, expectedSlot1Ifc4) => {
    for (const slot of slots) {
      expect(serializeQualifiedSelectSlot(entity, slot, 2000, { registry: ifc2x3 })).toBeNull();
      expect(serializeQualifiedSelectSlot(entity, slot, true, { registry: ifc2x3 })).toBeNull();
    }
    expect(serializeQualifiedSelectSlot(entity, 1, 2000, { registry: ifc4 })).toBe(expectedSlot1Ifc4);
    expect(serializeQualifiedSelectSlot(entity, 1, true, { registry: ifc4 })).toBe('IFCBOOLEAN(.T.)');
  });

  it('uses IFC2X3 SELECT members for IfcAppliedValue, IfcCostValue, and IfcMetric', () => {
    // In IFC2X3 neither IfcAppliedValueSelect nor IfcMetricValueSelect includes IfcBoolean.
    expect(serializeQualifiedSelectSlot('IFCAPPLIEDVALUE', 2, true, { registry: ifc2x3 })).toBeNull();
    expect(serializeQualifiedSelectSlot('IFCCOSTVALUE', 2, true, { registry: ifc2x3 })).toBeNull();
    expect(serializeQualifiedSelectSlot('IFCMETRIC', 9, true, { registry: ifc2x3 })).toBeNull();
    // In IFC2X3 IfcMetricValueSelect has IfcText as its sole STRING leaf.
    expect(serializeQualifiedSelectSlot('IFCMETRIC', 9, 'pass', { registry: ifc2x3 })).toBe("IFCTEXT('pass')");
    // In IFC4 IfcAppliedValueSelect includes IfcValue -> IfcBoolean.
    expect(serializeQualifiedSelectSlot('IFCAPPLIEDVALUE', 2, true, { registry: ifc4 })).toBe('IFCBOOLEAN(.T.)');
  });

  it('qualifies IFC4X3-only SELECT slots against the IFC4X3 registry', () => {
    expect(serializeQualifiedSelectSlot('IFCRIGIDOPERATION', 2, 'note', { registry: ifc4x3 })).toBe(
      "IFCDESCRIPTIVEMEASURE('note')",
    );
  });

  it('keeps the IFC2X3 registry while following a different countSchema (#14981, #15053)', () => {
    const boundaryReal = getRealTypedSlots('IfcBoundaryNodeCondition', 'IFC2X3');
    const propReal = getRealTypedSlots('IfcPropertySingleValue', 'IFC2X3');
    const count = { typed: { type: 'IfcCountMeasure', value: 2.5 } };

    // IFC2X3 -> IFC4X3: IFC2X3 boundary stiffness stays a bare REAL, while countSchema rounds IfcCountMeasure.
    expect(serializeAttributeSlot('IfcBoundaryNodeCondition', 1, 2000, 'IFC2X3', undefined, 'IFC4X3')).toBe('2000.');
    expect(serializePositionalOverride('IfcBoundaryNodeCondition', 1, 2000, '$', boundaryReal, 'IFC2X3', undefined, 'IFC4X3')).toBe('2000.');
    expect(serializeAttributeSlot('IfcPropertySingleValue', 2, count, 'IFC2X3', undefined, 'IFC4X3')).toBe('IFCCOUNTMEASURE(3)');
    expect(serializePositionalOverride('IfcPropertySingleValue', 2, count, '$', propReal, 'IFC2X3', undefined, 'IFC4X3')).toBe('IFCCOUNTMEASURE(3)');

    // IFC2X3 -> IFC4: IFC2X3 boundary stiffness still uses IFC2X3 (not IFC4's SELECT), and countSchema keeps fractions.
    expect(serializeAttributeSlot('IfcBoundaryNodeCondition', 1, 2000, 'IFC2X3', undefined, 'IFC4')).toBe('2000.');
    expect(serializePositionalOverride('IfcBoundaryNodeCondition', 1, 2000, '$', boundaryReal, 'IFC2X3', undefined, 'IFC4')).toBe('2000.');
    expect(serializeAttributeSlot('IfcPropertySingleValue', 2, count, 'IFC2X3', undefined, 'IFC4')).toBe('IFCCOUNTMEASURE(2.5)');
  });
});
