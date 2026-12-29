/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tests for the typed-slot emitter (packages/codegen/src/rust-slot-emitter.ts)
 * behind `rust/core/src/generated/slots.rs` (F3e-0b, #7780).
 *
 * A synthetic three-release schema pins each classification rule; the five
 * committed EXPRESS files then pin the cases the campaign depends on. The Rust
 * side re-derives every generated slot from `attribute_names()` independently
 * (rust/core/src/slot_tests.rs).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseExpressSchema } from '../src/index.js';
import { getAllAttributes } from '../src/generator-schema.js';
import {
  ABSENT,
  classifySlots,
  generateSlots,
  screamingSnake,
  slotSchemaOf,
  type SlotEntity,
  type SlotSchemaInput,
} from '../src/rust-slot-emitter.js';
import { parseRenames, type RenameTable } from '../src/rust-slot-renames.js';

const SCHEMAS = join(dirname(fileURLToPath(import.meta.url)), '..', 'schemas');
const NO_RENAMES: RenameTable = { renames: [], moves: [] };
const input = (version: SlotSchemaInput['version'], source: string): SlotSchemaInput => ({
  version,
  schema: parseExpressSchema(source),
});

const OLD = `
  SCHEMA IFC2X3;
  TYPE IfcLabel = STRING; END_TYPE;
  TYPE IfcCount = INTEGER; END_TYPE;
  ENTITY IfcRoot ABSTRACT;
    Id : IfcLabel;
    Name : OPTIONAL IfcLabel;
  END_ENTITY;
  ENTITY IfcThing SUBTYPE OF (IfcRoot);
    Stays : IfcLabel;
    OldOnly : OPTIONAL IfcLabel;
    Moves : OPTIONAL IfcLabel;
    Flips : IfcLabel;
  END_ENTITY;
  ENTITY IfcGone;
    Value : IfcLabel;
  END_ENTITY;
  END_SCHEMA;
`;
const NEW = `
  SCHEMA IFC4X3_DEV_x;
  TYPE IfcLabel = STRING; END_TYPE;
  TYPE IfcCount = INTEGER; END_TYPE;
  ENTITY IfcRoot ABSTRACT;
    Identification : IfcLabel;
    Name : OPTIONAL IfcLabel;
  END_ENTITY;
  ENTITY IfcThing SUBTYPE OF (IfcRoot);
    Stays : IfcLabel;
    Inserted : OPTIONAL IfcLabel;
    Moves : OPTIONAL IfcLabel;
    Flips : IfcCount;
    Added : OPTIONAL IfcLabel;
  END_ENTITY;
  ENTITY IfcNewer;
    Value : IfcLabel;
  END_ENTITY;
  END_SCHEMA;
`;

function classify(table: RenameTable = NO_RENAMES): Map<string, SlotEntity> {
  const entities = classifySlots(
    input('Ifc4x3', NEW),
    [input('Ifc2x3', OLD)],
    table,
    () => true,
  );
  return new Map(entities.map((e) => [e.name, e]));
}
const attr = (entity: SlotEntity | undefined, name: string) =>
  entity?.attributes.find((a) => a.name === name);

describe('classifySlots (synthetic)', () => {
  it('stable: same position wherever the entity is declared', () => {
    const thing = classify().get('IfcThing');
    expect(attr(thing, 'Stays')).toMatchObject({ index: 2, bySchema: null, kind: 'Text' });
  });

  it('trailing: past the end of the older record, absent either way', () => {
    // Added sits at 6, past IfcThing's six-slot 2X3 record; IfcNewer exists in the newer release only.
    const thing = classify().get('IfcThing');
    expect(attr(thing, 'Added')).toMatchObject({ index: 6, bySchema: null });
    expect(classify().get('IfcNewer')?.attributes[0]).toMatchObject({ index: 0, bySchema: null });
  });

  it('moving: a different position, or something else at the position, per schema', () => {
    const thing = classify().get('IfcThing');
    // Inserted exists only in the newer release (at 3, where 2X3 has OldOnly).
    expect(attr(thing, 'Inserted')?.bySchema).toEqual([ABSENT, ABSENT, ABSENT, ABSENT, 3]);
    // Moves is at 4 in both releases: stable, not moving.
    expect(attr(thing, 'Moves')?.bySchema).toBeNull();
  });

  it('an attribute only an older release declares still gets a slot', () => {
    const thing = classify().get('IfcThing');
    expect(attr(thing, 'OldOnly')).toMatchObject({ index: 3, bySchema: [3, ABSENT, ABSENT, ABSENT, ABSENT] });
    // An entity IFC4X3 dropped keeps its slots under the older names.
    expect(classify().get('IfcGone')?.attributes.map((a) => a.name)).toEqual(['Value']);
  });

  it('a kind that differs between releases is read as Select', () => {
    expect(attr(classify().get('IfcThing'), 'Flips')).toMatchObject({ kind: 'Select', bySchema: null });
  });

  it('a listed same-position rename shares one slot; unlisted, it is two', () => {
    expect(attr(classify().get('IfcRoot'), 'Identification')?.bySchema).toEqual([ABSENT, ABSENT, ABSENT, ABSENT, 0]);
    expect(attr(classify().get('IfcRoot'), 'Id')?.bySchema).toEqual([0, ABSENT, ABSENT, ABSENT, ABSENT]);
    const renamed = classify({
      renames: [{ name: 'Identification', aliases: ['Id'], entities: ['IfcRoot'] }],
      moves: [],
    }).get('IfcThing');
    expect(attr(renamed, 'Identification')).toMatchObject({ index: 0, bySchema: null });
    expect(attr(renamed, 'Id')).toBeUndefined();
  });

  it('a rename row covers subtypes of the listed entity', () => {
    const thing = classify({
      renames: [{ name: 'Identification', aliases: ['Id'], entities: ['IfcRoot'] }],
      moves: [],
    }).get('IfcThing');
    expect(attr(thing, 'Identification')?.bySchema).toBeNull();
  });

  it('a rename whose names sit at different positions fails generation', () => {
    expect(() =>
      classify({
        renames: [{ name: 'Added', aliases: ['OldOnly'], entities: ['IfcThing'] }],
        moves: [],
      }),
    ).toThrow(/must keep the position/);
  });

  it('two attributes of one entity with the same slot name fail generation', () => {
    const clash = (src: string) => () =>
      classifySlots(input('Ifc4x3', src), [], NO_RENAMES, () => true);
    expect(
      clash('SCHEMA IFC4X3_x;\nTYPE T = STRING; END_TYPE;\nENTITY IfcA;\n  DeltaT : T;\n  Delta_T : T;\nEND_ENTITY;\nEND_SCHEMA;\n'),
    ).toThrow(/both name the slot DELTA_T/);
  });

  it('a moves row joins a spelling that moved into one schema slot, and one that never moves fails', () => {
    const old = 'SCHEMA IFC2X3;\nTYPE T = STRING; END_TYPE;\nENTITY IfcA;\n  UrlReference : T;\nEND_ENTITY;\nEND_SCHEMA;\n';
    const next =
      'SCHEMA IFC4X3_x;\nTYPE T = STRING; END_TYPE;\nENTITY IfcA;\n  Extra : T;\n  URLReference : T;\nEND_ENTITY;\nEND_SCHEMA;\n';
    const run = (moves: RenameTable['moves'], newer = next) =>
      classifySlots(input('Ifc4x3', newer), [input('Ifc2x3', old)], { renames: [], moves }, () => true);
    const row = { name: 'URLReference', aliases: ['UrlReference'], entities: ['IfcA'] };
    expect(() => run([])).toThrow(/both name the slot URL_REFERENCE/);
    // Without the row the new spelling would be "trailing" in IFC2X3, a plain
    // Slot(1) that reads past the end of a record holding the URL at 0 (#13678).
    const [a] = run([row]);
    expect(a.attributes.map((s) => [s.name, s.bySchema])).toEqual([
      ['Extra', [ABSENT, ABSENT, ABSENT, ABSENT, 0]],
      ['URLReference', [0, ABSENT, ABSENT, ABSENT, 1]],
    ]);
    const same = 'SCHEMA IFC4X3_x;\nTYPE T = STRING; END_TYPE;\nENTITY IfcA;\n  URLReference : T;\nEND_ENTITY;\nEND_SCHEMA;\n';
    expect(() => run([row], same)).toThrow(/never moves; a same-position spelling belongs under "renames"/);
    const shadow = { renames: [{ ...row, name: 'Extra' }], moves: [row] };
    expect(() => classifySlots(input('Ifc4x3', next), [input('Ifc2x3', old)], shadow, () => true)).toThrow(
      /UrlReference on IfcA is listed by two rows/,
    );
    expect(() => run([row, { name: 'Extra', aliases: ['Nope'], entities: ['IfcA'] }])).toThrow(
      /Nope -> Extra matches no entity that declares both names/,
    );
  });

  it('rejects a move whose canonical name exists only after normalisation (#13806)', () => {
    const newer = NEW.replace('Stays :', 'Extra : IfcLabel;\n    Stays :');
    expect(() => classifySlots(input('Ifc4x3', newer), [input('Ifc2x3', OLD)], {
      renames: [],
      moves: [{ name: 'Invented', aliases: ['Stays'], entities: ['IfcThing'] }],
    }, () => true)).toThrow(/Stays -> Invented matches no entity that declares both names/);
  });

  it('accepts separate rows with one canonical name but never repeats an alias (#13806)', () => {
    const latest = NEW.replace('Identification :', 'Current :');
    const row = (...aliases: string[]) => ({ name: 'Current', aliases, entities: ['IfcRoot'] });
    const classifyRows = (...renames: ReturnType<typeof row>[]) => classifySlots(
      input('Ifc4x3', latest), [input('Ifc4', NEW), input('Ifc2x3', OLD)], { renames, moves: [] }, () => true,
    );
    const combined = classifyRows(row('Id', 'Identification'));
    expect(classifyRows(row('Id'), row('Identification'))).toEqual(combined);
    expect(classifyRows(row('Identification'), row('Id'))).toEqual(combined);
    expect(() => classifyRows(row('Id'), row('Id'))).toThrow(/Id on IfcRoot is listed by two rows/);
  });

  it('rejects chains across rename and move scopes, including inherited names (#13806)', () => {
    const newest = NEW.replace('Identification :', 'Extra : IfcLabel;\n    Current :');
    expect(() => classifySlots(input('Ifc4x3', newest), [input('Ifc4', NEW), input('Ifc2x3', OLD)], {
      renames: [{ name: 'Identification', aliases: ['Id'], entities: ['IfcRoot'] }],
      moves: [{ name: 'Current', aliases: ['Identification'], entities: ['IfcThing'] }],
    }, () => true)).toThrow(/Identification on IfcThing is listed by two rows/);
  });

  it('checks each named root and alias and keeps a former subtype’s own spelling (#13806)', () => {
    const row = { name: 'Identification', aliases: ['Id'], entities: ['IfcRoot'] };
    expect(() => classify({ renames: [{ ...row, aliases: ['Id', 'Bogus'] }], moves: [] })).toThrow(/Bogus/);
    expect(() => classify({ renames: [{ ...row, entities: ['IfcRoot', 'IfcGone'] }], moves: [] })).toThrow(/IfcGone/);
    const reparented = NEW.replace('IfcThing SUBTYPE OF (IfcRoot);', 'IfcThing;\n    Extra : IfcLabel;\n    Id : IfcLabel;');
    const entities = classifySlots(input('Ifc4x3', reparented), [input('Ifc2x3', OLD)],
      { renames: [row], moves: [] }, () => true);
    const child = entities.find((e) => e.name === 'IfcThing');
    expect(attr(child, 'Identification')).toBeUndefined();
    expect(attr(child, 'Id')?.bySchema).toEqual([0, ABSENT, ABSENT, ABSENT, 1]);
  });

  it('accepts a move followed by a same-position rename in one row (#13806)', () => {
    const middle = NEW.replace('Identification :', 'Extra : IfcLabel;\n    Middle :');
    const latest = middle.replace('Middle :', 'Current :');
    const entities = classifySlots(input('Ifc4x3', latest), [input('Ifc4', middle), input('Ifc2x3', OLD)], {
      renames: [], moves: [{ name: 'Current', aliases: ['Id', 'Middle'], entities: ['IfcRoot'] }],
    }, () => true);
    const root = entities.find((e) => e.name === 'IfcRoot');
    expect(attr(root, 'Current')?.bySchema).toEqual([0, 1, ABSENT, ABSENT, 1]);
    expect(attr(root, 'Middle')).toBeUndefined();
  });

  it('keeps unrelated names separate after an inherited rename (#13806)', () => {
    const latest = NEW.replace('IfcThing SUBTYPE OF (IfcRoot);', 'IfcThing;\n    Extra : IfcLabel;\n    Id : IfcLabel;');
    const entities = classifySlots(input('Ifc4x3', latest), [input('Ifc4', NEW), input('Ifc2x3', OLD)], {
      renames: [{ name: 'Identification', aliases: ['Id'], entities: ['IfcRoot'] }], moves: [],
    }, () => true);
    const child = entities.find((e) => e.name === 'IfcThing');
    expect(attr(child, 'Identification')?.bySchema).toEqual([0, 0, ABSENT, ABSENT, ABSENT]);
    expect(attr(child, 'Id')?.bySchema).toEqual([ABSENT, ABSENT, ABSENT, ABSENT, 1]);
  });

  it('refuses to widen a published rename to Select (#13806)', () => {
    const latest = NEW.replace('Identification : IfcLabel', 'Identification : IfcCount');
    expect(() => classifySlots(input('Ifc4x3', latest), [input('Ifc2x3', OLD)], {
      renames: [{ name: 'Identification', aliases: ['Id'], entities: ['IfcRoot'], publishedSchemaSlots: true }], moves: [],
    }, () => true)).toThrow(/published aliases must share the same slot kind/);
  });

  it.each([OLD, OLD.replace('IfcThing', 'IfcFormer')])('rejects a reused canonical name on a reparented subtype (#13806, case %#)', (old) => {
    const latest = NEW.replace('IfcThing SUBTYPE OF (IfcRoot);', 'IfcThing;\n    Identification : IfcLabel;');
    expect(() => classifySlots(input('Ifc4x3', latest), [input('Ifc4', NEW), input('Ifc2x3', old)], {
      renames: [{ name: 'Identification', aliases: ['Id'], entities: ['IfcRoot'] }], moves: [],
    }, () => true)).toThrow(/IfcThing also declares Identification outside the rename scope/);
  });

  it('the entity filter keeps entities outside the IfcType universe out', () => {
    const only = classifySlots(input('Ifc4x3', NEW), [], NO_RENAMES, (n) => n === 'IfcNewer');
    expect(only.map((e) => e.name)).toEqual(['IfcNewer']);
  });
});

describe('names', () => {
  it('SCREAMING_SNAKE from the canonical spelling', () => {
    expect(screamingSnake('GlobalId')).toBe('GLOBAL_ID');
    expect(screamingSnake('URLReference')).toBe('URL_REFERENCE');
    expect(screamingSnake('UAxes')).toBe('U_AXES');
    expect(screamingSnake('DeltaT_Constant')).toBe('DELTA_T_CONSTANT');
    expect(screamingSnake('ModelOrDraughting')).toBe('MODEL_OR_DRAUGHTING');
  });

  it('schema labels resolve to their family', () => {
    expect(slotSchemaOf('IFC4X3_DEV_923b0514')).toBe('Ifc4x3');
    expect(slotSchemaOf('IFC4X2')).toBe('Ifc4x2');
    expect(slotSchemaOf('IFC4X1')).toBe('Ifc4x1');
    expect(slotSchemaOf('IFC4_ADD2_TC1')).toBe('Ifc4');
    expect(slotSchemaOf('IFC2X3')).toBe('Ifc2x3');
    expect(() => slotSchemaOf('IFC5')).toThrow();
  });
});

describe('committed schemas', () => {
  const read = (file: string) => parseExpressSchema(readFileSync(join(SCHEMAS, file), 'utf-8').replace(/\r\n?/g, '\n'));
  const table = parseRenames(JSON.parse(readFileSync(join(SCHEMAS, 'attribute-renames.json'), 'utf-8')));
  const canonical = { version: 'Ifc4x3' as const, schema: read('IFC4X3.exp') };
  const others = [
    { version: 'Ifc2x3' as const, schema: read('IFC2X3_TC1.exp') },
    { version: 'Ifc4' as const, schema: read('IFC4_ADD2_TC1.exp') },
    { version: 'Ifc4x1' as const, schema: read('IFC4X1.exp') },
    { version: 'Ifc4x2' as const, schema: read('IFC4X2.exp') },
  ];
  const entities = new Map(classifySlots(canonical, others, table, () => true).map((e) => [e.name, e]));

  it('IfcLinearPlacement and IfcAlignment.Axis are schema slots at the right positions (X1)', () => {
    const linear = entities.get('IfcLinearPlacement');
    expect(attr(linear, 'PlacementRelTo')?.bySchema).toBeNull();
    expect(attr(linear, 'RelativePlacement')?.bySchema).toEqual([ABSENT, ABSENT, ABSENT, ABSENT, 1]);
    expect(attr(linear, 'CartesianPosition')?.bySchema).toEqual([ABSENT, ABSENT, 3, 4, 2]);
    const alignment = entities.get('IfcAlignment');
    expect(attr(alignment, 'Axis')?.bySchema).toEqual([ABSENT, ABSENT, 7, 7, ABSENT]);
    expect(attr(alignment, 'PredefinedType')?.bySchema).toEqual([ABSENT, ABSENT, 8, 8, 7]);
  });

  it('a semantic replacement is a moving slot that is absent in IFC2X3, never an alias', () => {
    const space = entities.get('IfcSpace');
    expect(attr(space, 'PredefinedType')?.bySchema?.[0]).toBe(ABSENT);
    expect(attr(space, 'InteriorOrExteriorSpace')?.bySchema?.slice(1)).toEqual([ABSENT, ABSENT, ABSENT, ABSENT]);
    const properties = entities.get('IfcProfileProperties');
    expect(attr(properties, 'Name')?.bySchema).toEqual([ABSENT, 0, 0, 0, 0]);
    expect(attr(properties, 'ProfileName')?.bySchema).toEqual([0, ABSENT, ABSENT, ABSENT, ABSENT]);
    for (const row of [...table.renames, ...table.moves]) {
      expect(row.aliases).not.toContain('CompositionType');
      expect(row.aliases).not.toContain('InteriorOrExteriorSpace');
      expect(row.aliases).not.toContain('ShapeType');
      expect(row.aliases).not.toContain('BarRole');
      expect(row.aliases).not.toContain('OperationType');
    }
  });

  it('stable positions are what the geometry readers index today', () => {
    expect(attr(entities.get('IfcProject'), 'UnitsInContext')).toMatchObject({ index: 8, bySchema: null, kind: 'Ref' });
    expect(attr(entities.get('IfcWallStandardCase'), 'ObjectPlacement')).toMatchObject({ index: 5, bySchema: null });
    expect(attr(entities.get('IfcProductDefinitionShape'), 'Representations')).toMatchObject({
      index: 2,
      kind: 'RefList',
    });
  });

  it('IfcImageTexture.URLReference is a schema slot: 4 in IFC2X3, 5 from IFC4 (#13678)', () => {
    expect(attr(entities.get('IfcImageTexture'), 'URLReference')).toMatchObject({
      index: 5,
      kind: 'Text',
      bySchema: [4, 5, 5, 5, 5],
    });
  });

  it('resolves the structural axis, IFC2X3 approvals and renamed fields (#13806)', () => {
    const axis = entities.get('IfcStructuralCurveConnection');
    expect(attr(axis, 'AxisDirection')).toMatchObject({ index: 8, bySchema: null, kind: 'Ref', publishedAliases: ['AXIS'] });
    expect(attr(axis, 'Axis')).toBeUndefined();
    const approval = entities.get('IfcApproval');
    expect(attr(approval, 'Status')?.bySchema).toEqual([2, 4, 4, 4, 4]);
    expect(attr(approval, 'Level')?.bySchema).toEqual([3, 5, 5, 5, 5]);
    expect(attr(approval, 'Qualifier')?.bySchema).toEqual([4, 6, 6, 6, 6]);
    for (const name of ['ActionRequest', 'Permit', 'ProjectOrder', 'Task', 'ConstructionResource', 'CrewResource']) {
      expect(attr(entities.get('Ifc' + name), 'Identification')).toMatchObject({ index: 5, bySchema: null });
    }
    const profile = entities.get('IfcAsymmetricIShapeProfileDef');
    expect(attr(profile, 'BottomFlangeWidth')).toMatchObject({ index: 3, bySchema: null });
    expect(attr(profile, 'BottomFlangeThickness')).toMatchObject({ index: 6, bySchema: null });
    expect(attr(profile, 'BottomFlangeFilletRadius')).toMatchObject({ index: 7, bySchema: null });
    expect(attr(entities.get('IfcCostValue'), 'Category')).toMatchObject({ index: 6, bySchema: null });
  });

  it('pins both older-only names and trailing additions per release (#13678, #13806)', () => {
    // A new trailing spelling beside an older-only name may be a move. Review
    // both lists against EXPRESS before accepting changes to these pairs.
    const versions = ['Ifc2x3', 'Ifc4', 'Ifc4x1', 'Ifc4x2', 'Ifc4x3']; // SLOT_SCHEMAS (bySchema order)
    const flagged: Record<string, [string, string]> = {};
    for (const entity of entities.values()) {
      const home = 31 - Math.clz32(entity.declaredMask!);
      for (const { version, schema } of others) {
        const i = versions.indexOf(version);
        if (i === home || !(entity.declaredMask! & (1 << i))) continue;
        const length = getAllAttributes(schema.entities.find((e) => e.name === entity.name)!, schema).length;
        // Position in this older schema; ABSENT (255) is never inside a record.
        const at = (a: (typeof entity.attributes)[number]) => a.bySchema?.[i] ?? a.index;
        const olderOnly = entity.attributes.filter((a) => a.bySchema?.[home] === ABSENT && at(a) < length);
        const trailing = entity.attributes.filter((a) => at(a) !== ABSENT && at(a) >= length);
        if (olderOnly.length && trailing.length) {
          flagged[`${entity.name}@${version}`] = [
            olderOnly.map((a) => a.name).join(', '),
            trailing.map((a) => a.name).join(', '),
          ];
        }
      }
    }
    expect(flagged).toEqual({
      'IfcApproval@Ifc2x3': ['ApprovalDateTime', 'RequestingApproval, GivingApproval'],
      'IfcAsymmetricIShapeProfileDef@Ifc2x3': ['CentreOfGravityInY', 'BottomFlangeSlope, TopFlangeEdgeRadius, TopFlangeSlope'],
      'IfcConstructionEquipmentResource@Ifc2x3': ['ResourceGroup, ResourceConsumption', 'PredefinedType'],
      'IfcConstructionProductResource@Ifc2x3': ['ResourceGroup, ResourceConsumption', 'PredefinedType'],
      'IfcCrewResource@Ifc2x3': ['ResourceGroup, ResourceConsumption', 'PredefinedType'],
      'IfcLaborResource@Ifc2x3': ['ResourceGroup, ResourceConsumption, SkillSet', 'PredefinedType'],
      'IfcLibraryInformation@Ifc2x3': ['LibraryReference', 'Description'],
      'IfcProfileProperties@Ifc2x3': ['ProfileName', 'Properties'],
      'IfcTextureMap@Ifc2x3': ['TextureMaps', 'Vertices, MappedTo'],
    });
  });

  it('every renamed or moved pair resolves to a single slot', () => {
    for (const row of [...table.renames, ...table.moves]) {
      for (const entityName of row.entities) {
        const entity = entities.get(entityName);
        if (!entity) continue;
        for (const alias of row.aliases) expect(attr(entity, alias), `${entityName}.${alias}`).toBeUndefined();
      }
    }
  });

  it('emits one struct per entity with consts, and the test table binds each to its const', () => {
    const universe = [...canonical.schema.entities, ...others.flatMap((o) => o.schema.entities)];
    const { slots: source, table: index } = generateSlots(canonical, others, universe, table);
    const uniqueCount = new Set(universe.map((e) => e.name)).size;
    expect(source).toContain(`pub(crate) const KNOWN_SCHEMA_MASKS: [u8; ${uniqueCount}] = [`);
    expect(source).toContain('pub struct IfcLinearPlacement;');
    expect(source).toContain('pub const CARTESIAN_POSITION: SchemaSlot<Ref>');
    expect(source).toContain('pub const UNITS_IN_CONTEXT: Slot<Ref> = Slot::new(8, ids::IFCPROJECT);');
    expect(source).toContain('pub const AXIS_DIRECTION: SchemaSlot<Ref>');
    expect(source).toContain('pub const AXIS: SchemaSlot<Ref> = Self::AXIS_DIRECTION;');
    expect(index).toContain('published_fixed("IfcStructuralCurveConnection", "AxisDirection", IfcStructuralCurveConnection::AXIS_DIRECTION),');
    expect(index).toContain('moving("IfcAlignment", "Axis", IfcAlignment::AXIS),');
    expect(index).toContain('fixed("IfcProject", "UnitsInContext", IfcProject::UNITS_IN_CONTEXT),');
    expect(source).not.toContain('fixed("IfcProject"');
    // Deterministic: the same inputs give the same bytes.
    expect(generateSlots(canonical, others, universe, table)).toEqual({ slots: source, table: index });
  });

  it('parseRenames rejects malformed rows', () => {
    expect(() => parseRenames({})).toThrow(/renames/);
    expect(() => parseRenames({ renames: [{ name: 'A', aliases: [], entities: ['E'] }] })).toThrow(/needs name/);
    expect(() => parseRenames({ renames: [], moves: [{ name: 'A', aliases: ['B'] }] })).toThrow(/moves row 0 needs name/);
    expect(() => parseRenames({ renames: [
      { name: 'A', aliases: ['B'], entities: ['E'], publishedSchemaSlots: 'false' },
    ] })).toThrow(/renames row 0/);
    expect(() => parseRenames({ renames: [], moves: {} })).toThrow(/"moves" must be an array/);
    expect(() => parseRenames({ renames: [], moves: null })).toThrow(/"moves" must be an array/);
    expect(parseRenames({ renames: [] }).moves).toEqual([]);
    expect(() => parseRenames({ renames: [], omit: [] })).toThrow(/unknown section\(s\) omit \("omit" became "moves"\)/);
  });
});
