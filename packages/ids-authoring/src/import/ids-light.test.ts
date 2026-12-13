/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDS-Light import. Oracles: the IDS parser (the written XML reads back
 * with the facets the YAML described), the conformance audit (no errors),
 * and the grounding gate (an import with no notes passed it).
 * Inputs are the IDS-Light editor's own examples and course scenarios.
 */

import { auditIDSDocument, parseIDS, writeIdsXml, type IDSPropertyFacet } from '@ifc-lite/ids';
import { beforeAll, describe, expect, it } from 'vitest';
import { counterIds } from '../../test/corpus.js';
import { describeChange, diffDocuments, diffToOps } from '../diff/index.js';
import { commit, undo } from '../history/history.js';
import { createLintContext } from '../lint/context.js';
import type { LintContext } from '../lint/types.js';
import { apply } from '../reducer/apply.js';
import type { FacetDraft, ValueInput } from '../ops/types.js';
import { importIdsLight, parseIdsLight } from './ids-light.js';
import { buildImport, eq, MAX_IMPORT_BYTES, type ImportSpec } from './plan.js';
import { readIdsz, writeIdsz } from '../sidecar/idsz.js';
import { attachSidecar, createSidecar } from '../sidecar/sidecar.js';

let lint: LintContext;
beforeAll(async () => {
  lint = await createLintContext();
});

const BASIC = `ids:
  title: "Basic Building Elements (IDS-Light)"
  description: "Essential requirements for doors, spaces, and walls"
  author: "bim@example.com"
  date: "2025-01-15"
  ifcVersion: "IFC4"
  rules:
    - name: "IfcDoor - In Wall with FireRating"
      entity: "IfcDoor"
      requiredPartOf: # must be contained in a wall
        - entity: "IfcWall"
      properties:
        - name: "Pset_DoorCommon.FireRating"
          datatype: "string"
          presence: "required"
          allowed_values: ["EI30", "EI60", "EI90"]
    - name: "IfcSpace - Name and Area"
      entity: "IfcSpace"
      attributes:
        - name: "Name"
          presence: "required"
      quantities:
        - name: "Qto_SpaceBaseQuantities.NetFloorArea"
          datatype: "area"
    - entity: "IfcWall"
      quantities:
        - name: "Qto_WallBaseQuantities.Width"
`;

const FACETS = `ids:
  title: "Facets"
  ifcVersion: "IFC4X3"
  rules:
    - name: "Terminals in spaces"
      entity: "IfcAirTerminal"
      predefinedType: "DIFFUSER"
      partOf:
        - entity: "IfcSpace"
          relation: "IFCRELCONTAINEDINSPATIALSTRUCTURE"
      classification: { system: "Uniclass", value: "Pr_70_65_03" }
      materials:
        - value: "Steel"
          instructions: "dropped: applicability"
      properties:
        - name: "Pset_AirTerminalTypeCommon.DischargeDirection"
          allowed_values: ["PARALLEL", "PERPENDICULAR"]
          pattern: "[A-Z]+"
          instructions: "Air discharge direction"
          uri: "https://identifier.buildingsmart.org/uri/x"
      requiredClassifications:
        - system: "eBKP"
      requiredMaterials:
        - value: "Concrete"
      requiredPartOf:
        - entity: "IfcBuildingStorey"
      attributes:
        - name: "Tag"
          presence: "prohibited"
`;

function imported(text: string) {
  const out = importIdsLight(text, { newId: counterIds(0x1d5), at: '2026-12-13T00:00:00.000Z', ref: 'test.yaml', gate: lint.gate });
  if (!out.ok) throw new Error(JSON.stringify(out.errors));
  return out;
}

describe('importIdsLight', () => {
  it('maps rules to specifications the parser reads back, audit-clean', async () => {
    const { state, notes, specCount } = imported(BASIC);
    expect(specCount).toBe(3);
    expect(notes).toEqual([]);
    const xml = writeIdsXml(state.doc.ids);
    const audit = await auditIDSDocument(xml);
    expect(audit.issues.filter((i) => i.severity === 'error')).toEqual([]);
    const ids = parseIDS(xml);
    expect(ids.info).toMatchObject({ title: 'Basic Building Elements (IDS-Light)', author: 'bim@example.com', date: '2025-01-15' });
    expect(ids.specifications.map((s) => [s.name, s.ifcVersions])).toEqual([
      ['IfcDoor - In Wall with FireRating', ['IFC4']],
      ['IfcSpace - Name and Area', ['IFC4']],
      ['IfcWall', ['IFC4']],
    ]);
    const [door, space, wall] = ids.specifications;
    expect(door.applicability.facets[0]).toMatchObject({ type: 'entity', name: { type: 'simpleValue', value: 'IFCDOOR' } });
    expect(door.requirements.map((r) => r.facet.type)).toEqual(['partOf', 'property']);
    expect(door.requirements[0].facet).toMatchObject({ anyRelation: true, entity: { name: { value: 'IFCWALL' } } });
    expect(door.requirements[1].facet).toMatchObject({
      propertySet: { value: 'Pset_DoorCommon' },
      baseName: { value: 'FireRating' },
      dataType: { value: 'IFCLABEL' },
      value: { type: 'enumeration', values: ['EI30', 'EI60', 'EI90'] },
    });
    expect(space.requirements.map((r) => [r.facet.type, r.optionality])).toEqual([['attribute', 'required'], ['property', 'required']]);
    expect((space.requirements[1].facet as IDSPropertyFacet).dataType).toMatchObject({ value: 'IFCAREAMEASURE' });
    // No datatype on a quantity: guessed from its name, as the editor does.
    expect((wall.requirements[0].facet as IDSPropertyFacet).dataType).toMatchObject({ value: 'IFCLENGTHMEASURE' });
    // Height, depth, perimeter, diameter and radius are lengths in the base quantity sets too.
    const tall = imported('ids:\n  title: T\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcWall\n      quantities:\n        - name: Qto_WallBaseQuantities.Height\n        - name: Qto_SlabBaseQuantities.Depth\n        - name: Qto_SlabBaseQuantities.Perimeter\n        - name: Qto_PileBaseQuantities.Diameter\n        - name: Qto_X.Radius\n        - name: Qto_BeamBaseQuantities.NetWeight\n          allowed_values: [1.50, 2]\n        - name: Qto_X.Count\n          allowed_values: [1, 2]\n        - name: Qto_X.OuterDiameterArea\n        - name: Qto_X.Discount\n        - name: Qto_X.VolumeFraction\n        - name: Qto_X.Height_mm\n        - name: Qto_X.AreaNetArea\n        - name: Qto_BeamBaseQuantities.GrossWeight\n          allowed_values: [\'1.5\', \'2\']\n        - name: Qto_X.Slope\n          allowed_values: [true, false]\n');
    expect(tall.state.doc.ids.specifications[0].requirements).toHaveLength(14);
    const q = Object.fromEntries(tall.state.doc.ids.specifications[0].requirements.map((r) => {
      const f = r.facet as IDSPropertyFacet;
      return [(f.baseName as { value: string }).value, f];
    }));
    // A name the guess does not know, or whose last word is not measured, demands no data type rather than IFCREAL.
    expect(Object.fromEntries(Object.entries(q).map(([name, f]) => [name, (f.dataType as { value: string } | undefined)?.value]))).toEqual({
      Height: 'IFCLENGTHMEASURE', Depth: 'IFCLENGTHMEASURE', Perimeter: 'IFCLENGTHMEASURE', Diameter: 'IFCLENGTHMEASURE', Radius: 'IFCLENGTHMEASURE',
      NetWeight: undefined, Count: 'IFCCOUNTMEASURE', OuterDiameterArea: 'IFCAREAMEASURE', Discount: undefined, VolumeFraction: undefined,
      Height_mm: undefined, AreaNetArea: 'IFCAREAMEASURE', GrossWeight: undefined, Slope: undefined,
    });
    // Still a number: its values compare as numbers, also when written as text.
    expect(q.NetWeight).toMatchObject({ value: { type: 'enumeration', base: 'xs:double' } });
    expect(q.GrossWeight).toMatchObject({ value: { type: 'enumeration', values: ['1.5', '2'], base: 'xs:double' } });
    expect(q.Count).toMatchObject({ value: { type: 'enumeration', base: 'xs:integer' } });
    // Not numbers: no numeric base.
    expect(q.Slope.value).not.toMatchObject({ base: 'xs:double' });
  });

  it('commits one import transaction, and one undo empties it', () => {
    const { state } = imported(BASIC);
    expect(state.history.past).toHaveLength(1);
    expect(state.history.past[0].source).toEqual({ by: 'import', format: 'yaml', ref: 'test.yaml' });
    expect(undo(state).doc.ids.specifications).toEqual([]);
  });

  it('records where each specification came from, and an .idsz bundle keeps it (#13369)', () => {
    const out = importIdsLight(BASIC, { ref: 'doors.yaml', newId: counterIds(0x9e0), at: '2026-12-13T10:00:00.000Z' });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    const { doc } = out.state;
    const specs = doc.ids.specifications;
    expect(Object.keys(doc.meta.provenance).sort()).toEqual(specs.map((s) => s.id).sort());
    expect(doc.meta.provenance[specs[0].id]).toEqual([{ by: 'import', format: 'yaml', ref: 'doors.yaml', at: '2026-12-13T10:00:00.000Z', opId: expect.any(String) }]);
    // Through the bundle and back.
    const xml = writeIdsXml(doc.ids);
    const bundled = readIdsz(writeIdsz({ xml, sidecar: createSidecar(doc, xml) }));
    const reopened = attachSidecar(parseIDS(xml), bundled.sidecar!);
    expect(reopened.doc.meta.provenance[specs[0].id]?.[0]).toMatchObject({ by: 'import', format: 'yaml', ref: 'doors.yaml' });
    // One undo empties the provenance with the rest.
    expect(undo(out.state).doc.meta.provenance).toEqual({});
  });

  it('choosing a relation on an any-relation partOf writes it, and undo brings "any" back', () => {
    const { state } = imported('ids:\n  title: T\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcDoor\n      partOf: [{ entity: IfcBuilding }]\n');
    const facetId = state.doc.nodes.specs[0].applicability[1].id;
    const before = state.doc.ids.specifications[0].applicability.facets[1];
    expect(before).toMatchObject({ anyRelation: true });
    const { state: picked } = commit(state, [{ kind: 'facet.setRelation', opId: counterIds(0xabc)(), payload: { facetId, relation: 'IfcRelAggregates' } }]);
    expect(picked.doc.ids.specifications[0].applicability.facets[1]).not.toHaveProperty('anyRelation');
    expect(writeIdsXml(picked.doc.ids)).toContain('relation="IFCRELAGGREGATES"');
    expect(undo(picked).doc.ids.specifications[0].applicability.facets[1]).toEqual(before);
    // Naming the default relation is still a change: diff reports it and its patch rebuilds it.
    const { state: named } = commit(state, [{ kind: 'facet.setRelation', opId: counterIds(0xabd)(), payload: { facetId, relation: 'IfcRelContainedInSpatialStructure' } }]);
    const diff = diffDocuments(state.doc, named.doc);
    expect(diff.entries).toMatchObject([{ kind: 'facet.relationChanged', old: { anyRelation: true }, new: { relation: 'IfcRelContainedInSpatialStructure' } }]);
    expect(describeChange(diff.entries[0])).toMatch(/from any relation to IfcRelContainedInSpatialStructure/);
    expect(diffDocuments(apply(state.doc, diffToOps(state.doc, diff)).doc, named.doc).entries).toEqual([]);
    const back = diffDocuments(named.doc, state.doc);
    expect(diffDocuments(apply(named.doc, diffToOps(named.doc, back)).doc, state.doc).entries).toEqual([]);
  });

  it('notes what the grounding gate finds, and still opens the document', () => {
    const { state, notes } = imported('ids:\n  title: T\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcWalll\n');
    expect(notes).toEqual([{ ref: 'ids.rules[0]', message: expect.stringMatching(/^GATE-ENT-001 .*IFCWALLL.*did you mean IfcWall/) }]);
    expect(state.doc.ids.specifications).toHaveLength(1);
  });

  it('carries every facet kind, and notes what IDS 1.0 cannot hold', async () => {
    const { state, notes } = imported(FACETS);
    expect(notes).toEqual([{ ref: 'ids.rules[0].materials[0]', message: 'instructions on an applicability facet are not part of IDS 1.0; dropped' }]);
    // The legacy single `classification` is noted under its own key.
    expect(imported('ids:\n  title: T\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcWall\n      classification: { system: eBKP, instructions: x }\n').notes).toEqual([
      { ref: 'ids.rules[0].classification', message: 'instructions on an applicability facet are not part of IDS 1.0; dropped' },
    ]);
    const xml = writeIdsXml(state.doc.ids);
    expect((await auditIDSDocument(xml)).issues.filter((i) => i.severity === 'error')).toEqual([]);
    const [spec] = parseIDS(xml).specifications;
    // IFC4X3 in IDS-Light is IFC4X3_ADD2 in the document; the parser reads that token back as IFC4X3.
    expect(state.doc.ids.specifications[0].ifcVersions).toEqual(['IFC4X3_ADD2']);
    expect(spec.ifcVersions).toEqual(['IFC4X3']);
    expect(spec.applicability.facets.map((f) => f.type)).toEqual(['entity', 'partOf', 'classification', 'material']);
    expect(spec.applicability.facets[0]).toMatchObject({ predefinedType: { value: 'DIFFUSER' } });
    expect(spec.applicability.facets[1]).toMatchObject({ relation: 'IfcRelContainedInSpatialStructure', entity: { name: { value: 'IFCSPACE' } } });
    expect(spec.applicability.facets[2]).toMatchObject({ system: { value: 'Uniclass' }, value: { value: 'Pr_70_65_03' } });
    expect(spec.requirements.map((r) => r.facet.type)).toEqual(['partOf', 'classification', 'material', 'attribute', 'property']);
    expect(spec.requirements[3].optionality).toBe('prohibited');
    const prop = spec.requirements[4];
    expect(prop.instructions).toBe('Air discharge direction');
    expect(prop.facet).toMatchObject({ uri: 'https://identifier.buildingsmart.org/uri/x' });
    // allowed_values and pattern together: one restriction holding both.
    const value = (prop.facet as IDSPropertyFacet).value;
    expect(JSON.stringify(value)).toContain('PARALLEL');
    expect(JSON.stringify(value)).toContain('[A-Z]+');
  });

  it('reads JSON as well as YAML', () => {
    const json = JSON.stringify({ ids: { ifcVersion: 'IFC2X3', rules: [{ entity: 'IfcDoor', properties: [{ name: 'Pset_DoorCommon.IsExternal', datatype: 'boolean', allowed_values: [true] }] }] } });
    const [spec] = imported(json).state.doc.ids.specifications;
    expect(spec.ifcVersions).toEqual(['IFC2X3']);
    expect(spec.requirements[0].facet).toMatchObject({ dataType: { value: 'IFCBOOLEAN' }, value: { type: 'simpleValue', value: 'true' } });
  });

  it('leaves out what it cannot place, with a note per item', () => {
    const { state, notes } = imported(`ids:
  title: T
  ifcVersion: IFC4
  author: Some Teacher
  rules:
    - entity: IfcDoor
      properties:
        - name: FireRating
        - name: Pset_DoorCommon.AcousticRating
      attributes:
        - name: Name
          uri: https://example.com/a
`);
    expect(notes).toEqual([
      { ref: 'ids.author', message: '"Some Teacher" is not an e-mail address, which IDS requires; left out' },
      { ref: 'ids.rules[0].attributes[0]', message: 'attribute facets carry no uri; dropped' },
      { ref: 'ids.rules[0].properties[0]', message: '"FireRating" is not written PropertySet.Name; left out' },
    ]);
    expect(state.doc.ids.info.author).toBeUndefined();
    expect(state.doc.ids.specifications[0].requirements.map((r) => r.facet.type)).toEqual(['attribute', 'property']);
  });

  it('numbers a numeric measure enumeration, and leaves out a date IDS cannot hold', () => {
    const { state, notes } = imported(`ids:
  title: T
  ifcVersion: IFC4
  date: 15.01.2024
  rules:
    - entity: IfcWall
      properties:
        - name: Pset_WallCommon.ThermalTransmittance
          allowed_values: [0.2, 0.3]
        - name: Pset_X.Power
          datatype: power
          allowed_values: [100]
        - name: Pset_X.ThermalTransmittanceSource
          datatype: string
          allowed_values: [measured, calculated]
        - name: Pset_X.ThermalTransmittanceNote
          allowed_values: [measured]
`);
    expect(notes.filter((n) => !n.message.startsWith('GATE-'))).toEqual([{ ref: 'ids.date', message: '"15.01.2024" is not an xs:date (a real day, YYYY-MM-DD), which IDS requires; left out' }]);
    const [u, power, source, note] = state.doc.ids.specifications[0].requirements.map((r) => r.facet);
    // Only a name that ends in ThermalTransmittance is guessed to be one (CodeRabbit on #13369).
    expect((note as IDSPropertyFacet).dataType).toBeUndefined();
    // A datatype the author wrote wins over the name.
    expect(source).toMatchObject({ dataType: { value: 'IFCLABEL' } });
    expect(u).toMatchObject({ dataType: { value: 'IFCTHERMALTRANSMITTANCEMEASURE' }, value: { type: 'enumeration', base: 'xs:double' } });
    // One allowed value is a simple value.
    expect(power).toMatchObject({ dataType: { value: 'IFCPOWERMEASURE' }, value: { type: 'simpleValue', value: '100' } });
  });

  it('keeps allowed values as written, and puts no enumeration on a boolean', () => {
    const { state, notes } = imported(`ids:
  title: T
  ifcVersion: IFC4
  rules:
    - name: ''
      entity: IfcDoor
      requiredClassifications:
        - system: eBKP
          value: 021
      properties:
        - name: Pset_X.Code
          allowed_values: [007, 010, 1.50]
        - name: Pset_DoorCommon.IsExternal
          datatype: boolean
          allowed_values: [true]
        - name: Pset_DoorCommon.FireExit
          datatype: boolean
          allowed_values: [true, false]
        - name: Pset_X.Rating
          allowed_values: [30, 60]
        - name: Pset_X.Flag
          datatype: boolean
          allowed_values: [True, true]
        - name: Pset_X.Status
          datatype: string
          allowed_values: [True]
        - name: Pset_X.Open
          allowed_values: [True, false]
        - name: Pset_X.Lit
          datatype: boolean
          allowed_values: ['true', 1]
        - name: Pset_X.Codes
          allowed_values: ['0', '1', 'TRUE', True]
        - name: Pset_X.Bad
          datatype: boolean
          allowed_values: [True, maybe, yes]
`);
    const spec = state.doc.ids.specifications[0];
    expect(spec.name).toBe('IfcDoor');
    const [eBKP, code, external, exit, rating, flag, status, open, lit, codes, bad] = spec.requirements.map((r) => r.facet);
    // No datatype: the values give the base.
    expect(rating).toMatchObject({ value: { type: 'enumeration', values: ['30', '60'] } });
    expect((rating as IDSPropertyFacet).value).not.toMatchObject({ base: 'xs:string' });
    expect(flag).toMatchObject({ value: { type: 'simpleValue', value: 'true' } });
    // A text type keeps the boolean as written.
    expect(status).toMatchObject({ value: { type: 'simpleValue', value: 'True' } });
    // No datatype: both booleans still restrict the value. `1` is the boolean true.
    expect(open).toMatchObject({ value: { type: 'enumeration', values: ['true', 'false'] } });
    expect(lit).toMatchObject({ value: { type: 'simpleValue', value: 'true' } });
    // No datatype: quoted text stays text; only a YAML boolean becomes its word.
    expect(codes).toMatchObject({ value: { type: 'enumeration', values: ['0', '1', 'TRUE', 'true'] } });
    // A value that is not a boolean is dropped, as any literal its base cannot hold.
    expect(bad).toMatchObject({ value: { type: 'simpleValue', value: 'true' } });
    expect(eBKP).toMatchObject({ value: { type: 'simpleValue', value: '021' } });
    expect(code).toMatchObject({ value: { type: 'enumeration', values: ['007', '010', '1.50'] } });
    // No datatype: no data type demanded.
    expect(code).not.toHaveProperty('dataType');
    expect(external).toMatchObject({ value: { type: 'simpleValue', value: 'true' } });
    expect(exit).not.toHaveProperty('value');
    expect(notes.filter((n) => !n.message.startsWith('GATE-'))).toEqual([
      { ref: 'ids.rules[0].properties[2]', message: 'a boolean allows any of its values; allowed_values dropped' },
      { ref: 'ids.rules[0].properties[9]', message: '"maybe" is not a valid xs:boolean literal; dropped' },
      { ref: 'ids.rules[0].properties[9]', message: '"yes" is not a valid xs:boolean literal; dropped' },
    ]);
  });

  it('writes what it imports as IDS 1.0 the audit accepts, keeping cardinality, relations and requirement URIs', async () => {
    const { state, notes } = imported(`ids:
  title: T
  ifcVersion: IFC4
  rules:
    - entity: IfcDoor
      classifications: [{ system: Uniclass, uri: https://example.com/a }]
      materials: [{ value: Steel, uri: https://example.com/m }]
      requiredClassifications: [{ system: Uniclass, value: Pr_1, uri: https://example.com/c }]
      requiredMaterials: [{ value: Oak, uri: https://example.com/oak }]
      requiredPartOf: [{ entity: IfcBuildingStorey, relation: IFCRELAGGREGATES }]
      properties:
        - name: Pset_DoorCommon.FireRating
          presence: optional
        - name: Pset_DoorCommon.IsExternal
          datatype: boolean
          allowed_values: [true]
          pattern: "true"
        - name: Pset_DoorCommon.AcousticRating
          datatype: string
          presence: optional
        - name: Pset_DoorCommon.Reference
          datatype: string
          presence: prohibited
      quantities:
        - name: Qto_DoorBaseQuantities.Width
          presence: prohibited
`);
    expect(notes.filter((n) => !n.message.startsWith('GATE-'))).toEqual([
      { ref: 'ids.rules[0].classifications[0]', message: 'a uri on an applicability facet is not part of IDS 1.0; dropped' },
      { ref: 'ids.rules[0].materials[0]', message: 'a uri on an applicability facet is not part of IDS 1.0; dropped' },
      { ref: 'ids.rules[0].properties[1]', message: 'a boolean takes one allowed value or a pattern; pattern dropped' },
      { ref: 'ids.rules[0].properties[3]', message: 'a prohibited property has no datatype; dropped' },
      { ref: 'ids.rules[0].properties[0]', message: 'left out: optional <property> requirement requires @dataType to be specified' },
    ]);
    const xml = writeIdsXml(state.doc.ids);
    expect((await auditIDSDocument(xml)).issues.filter((i) => i.severity === 'error')).toEqual([]);
    const [spec] = parseIDS(xml).specifications;
    for (const applied of spec.applicability.facets) expect('uri' in applied ? applied.uri : undefined).toBeUndefined();
    expect(spec.requirements.map((r) => [r.facet.type, r.optionality])).toEqual([
      ['partOf', 'required'], ['classification', 'required'], ['material', 'required'],
      ['property', 'required'], ['property', 'optional'], ['property', 'prohibited'], ['property', 'prohibited'],
    ]);
    expect(spec.requirements[0].facet).toMatchObject({ relation: 'IfcRelAggregates' });
    expect(spec.requirements[1].facet).toMatchObject({ uri: 'https://example.com/c' });
    expect(spec.requirements[2].facet).toMatchObject({ uri: 'https://example.com/oak' });
    expect(spec.requirements[3].facet).toMatchObject({ dataType: { value: 'IFCBOOLEAN' }, value: { type: 'simpleValue', value: 'true' } });
    for (const prohibited of spec.requirements.slice(5)) expect((prohibited.facet as IDSPropertyFacet).dataType).toBeUndefined();
  });

  it('refuses a self-referencing alias without a crash (#13369)', () => {
    expect(importIdsLight('ids: &a\n  rules: [*a]\n')).toMatchObject({ ok: false });
  });

  it('bounds the work an input can cause before building ops', () => {
    // One anchored rule of 50 attributes, aliased 80 times: 4,050 facets from 1.9 KB.
    const attributes = Array.from({ length: 50 }, (_, i) => `        - { name: A${i} }`).join('\n');
    const fanned = `ids:\n  ifcVersion: IFC4\n  rules:\n    - &r\n      entity: IfcWall\n      attributes:\n${attributes}\n${Array(79).fill('    - *r').join('\n')}\n`;
    const started = performance.now();
    expect(importIdsLight(fanned)).toEqual({ ok: false, errors: [{ ref: 'input', message: '4080 facets; an import holds at most 2000' }] });
    // Refused before any op is built; without that check this input took 2.4 s here.
    expect(performance.now() - started).toBeLessThan(1500);
    const big = `ids:\n  ifcVersion: IFC4\n  description: "${'x'.repeat(MAX_IMPORT_BYTES)}"\n  rules:\n    - entity: IfcWall\n`;
    expect(importIdsLight(big)).toEqual({ ok: false, errors: [{ ref: 'input', message: 'larger than 1 MB; an import reads at most that' }] });
    // The limit is UTF-8 bytes: 600,000 é are 1.2 MB though only 600,000 characters (#13369).
    const accented = `ids:\n  ifcVersion: IFC4\n  description: "${'é'.repeat(600_000)}"\n  rules:\n    - entity: IfcWall\n`;
    expect(importIdsLight(accented)).toEqual({ ok: false, errors: [{ ref: 'input', message: 'larger than 1 MB; an import reads at most that' }] });
    // Just under the limit in bytes still reads; a surrogate pair is 4 bytes.
    const under = `ids:\n  ifcVersion: IFC4\n  description: "${'😀'.repeat(200_000)}"\n  rules:\n    - entity: IfcWall\n`;
    expect(importIdsLight(under).ok).toBe(true);
  });

  it('bounds rules, facets and values once aliases are expanded, before the plan (#13369)', () => {
    // One property of 1,000 written-out values and 99 aliases of it, within the YAML parser's own
    // alias limit: 100 facets and 100,000 values from about 7 KB.
    const values = Array.from({ length: 1000 }, (_, i) => `V${i}`).join(', ');
    const fanned = [
      'ids:', '  ifcVersion: IFC4', '  rules:', '    - entity: IfcWall', '      properties:',
      `        - &p { name: Pset_A.X, allowed_values: [${values}] }`,
      ...Array(99).fill('        - *p'),
    ].join('\n');
    expect(fanned.length).toBeLessThan(13_000);
    expect(importIdsLight(fanned)).toEqual({ ok: false, errors: [{ ref: 'input', message: 'more than 50000 rules, facets and values once aliases are expanded; an import reads at most that' }] });
  });

  it('refuses text XML cannot carry, and a date in year zero', () => {
    const json = JSON.stringify({ ids: { ifcVersion: 'IFC4', rules: [{ name: 'Wall\u0000', entity: 'IfcWall' }] } });
    expect(importIdsLight(json)).toEqual({ ok: false, errors: [{ ref: 'ids.rules[0].name', message: 'contains U+0000, which XML cannot carry' }] });
    const { state, notes } = imported('ids:\n  title: T\n  date: 0000-01-01\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcWall\n');
    expect(notes).toEqual([{ ref: 'ids.date', message: '"0000-01-01" is not an xs:date (a real day, YYYY-MM-DD), which IDS requires; left out' }]);
    expect(state.doc.ids.info.date).toBeUndefined();
  });

  it('keeps a boolean attribute\'s values, since an attribute keeps no data type (#13369)', () => {
    const { state, notes } = imported('ids:\n  title: T\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcWall\n      attributes:\n        - name: Name\n          datatype: boolean\n          allowed_values: [true, false]\n        - name: Tag\n          datatype: boolean\n          allowed_values: [1]\n        - name: LongName\n          datatype: boolean\n          allowed_values: [yes]\n        - name: Description\n          datatype: boolean\n          allowed_values: [true]\n          pattern: t.*\n      properties:\n        - name: Pset_X.Flag\n          datatype: boolean\n          presence: prohibited\n          allowed_values: [true, false]\n');
    expect(notes.filter((n) => !n.message.startsWith('GATE-'))).toEqual([
      { ref: 'ids.rules[0].properties[0]', message: 'a prohibited property has no datatype; dropped' },
      // No value is left of a written datatype: the attribute is left out.
      { ref: 'ids.rules[0].attributes[2]', message: 'left out: "yes" is not a valid xs:boolean literal' },
    ]);
    const [both, one, patterned, prohibited] = state.doc.ids.specifications[0].requirements.map((r) => r.facet);
    // No base: the pattern sits beside the value, as XSD allows for text.
    expect(patterned).toMatchObject({ value: { type: 'enumeration', values: ['true'], and: [{ type: 'pattern', pattern: 't.*' }] } });
    // A prohibited property keeps no data type either, so both values still restrict it.
    expect(prohibited).toMatchObject({ value: { type: 'enumeration', values: ['true', 'false'] } });
    expect(prohibited).not.toMatchObject({ value: { base: 'xs:boolean' } });
    expect((prohibited as IDSPropertyFacet).dataType).toBeUndefined();
    expect(both).toMatchObject({ value: { type: 'enumeration', values: ['true', 'false'] } });
    expect(both).not.toMatchObject({ value: { base: 'xs:boolean' } });
    expect(one).toMatchObject({ value: { type: 'simpleValue', value: 'true' } });
  });

  it('refuses an empty value, type, system or pattern, which would match any or none (#13369)', () => {
    for (const [facet, field] of [
      ['classifications: [{ system: Uniclass, value: "" }]', 'value'], ['requiredMaterials: [{ value: "" }]', 'value'],
      ['classifications: [{ system: "" }]', 'system'], ['predefinedType: ""', 'predefinedType'],
      ['partOf: [{ entity: IfcSpace, predefinedType: "" }]', 'predefinedType'], ['properties: [{ name: P.A, pattern: "" }]', 'pattern'],
    ]) {
      expect(importIdsLight(`ids:\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcWall\n      ${facet}\n`)).toMatchObject({ ok: false, errors: [{ ref: expect.stringMatching(new RegExp(`\\.${field}$`)) }] });
    }
  });

  it('names an untitled file after itself, with a note', () => {
    const out = importIdsLight('ids:\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcWall\n', { ref: 'specs/walls.yaml' });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(out.state.doc.ids.info.title).toBe('walls');
    expect(out.notes).toEqual([{ ref: 'title', message: 'no title; using "walls"' }]);
    const blank = importIdsLight("ids:\n  title: '  '\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcWall\n");
    expect(blank.ok && blank.state.doc.ids.info.title).toBe('Untitled');
  });

  it('refuses input that is not IDS-Light, naming the place', () => {
    expect(importIdsLight('ids:\n  rules: [\n')).toMatchObject({ ok: false, errors: [{ ref: expect.stringMatching(/^line \d+$/) }] });
    // An alias bomb is refused, not thrown.
    const bomb = ['a: &a [x, x, x, x, x, x, x, x, x, x]', ...Array.from({ length: 8 }, (_, i) => `${String.fromCharCode(98 + i)}: &${String.fromCharCode(98 + i)} [${Array(10).fill(`*${String.fromCharCode(97 + i)}`).join(', ')}]`)].join('\n');
    expect(importIdsLight(bomb)).toMatchObject({ ok: false, errors: [{ ref: 'input' }] });
    // An alias in allowed_values would share one rule's datatype with another: refused, with its line.
    const shared = 'ids:\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcWall\n      properties:\n        - name: P.A\n          datatype: string\n          allowed_values: &s [True]\n        - name: P.B\n          allowed_values: *s\n';
    expect(importIdsLight(shared)).toMatchObject({ ok: false, errors: [{ ref: 'line 8', message: 'anchor &s in allowed_values; write the values out' }] });
    expect(importIdsLight(shared.replace('&s [True]', '[True]').replace('allowed_values: *s', 'allowed_values: [[*x]]'))).toMatchObject({ ok: false, errors: [{ ref: 'line 10', message: 'alias *x in allowed_values; write the values out' }] });
    expect(importIdsLight(shared.replace('*s', '[*s]'))).toMatchObject({ ok: false, errors: [{ ref: 'line 8', message: 'anchor &s in allowed_values; write the values out' }] });
    // A datatype alias outside allowed_values is read as what it names.
    const typed = parseIdsLight('ids:\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcWall\n      properties:\n        - name: P.A\n          datatype: &d boolean\n          allowed_values: [True]\n        - name: P.B\n          datatype: *d\n          allowed_values: [True]\n');
    expect(typed.ok && typed.value.ids.rules[0].properties?.map((r) => r.allowed_values)).toEqual([[true], [true]]);
    const text = parseIdsLight('ids:\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcWall\n      properties:\n        - name: P.A\n          datatype: &d string\n          allowed_values: [True]\n        - name: P.B\n          datatype: *d\n          allowed_values: [True]\n');
    expect(text.ok && text.value.ids.rules[0].properties?.map((r) => r.allowed_values)).toEqual([['True'], ['True']]);
    const used = shared.replace('&s [True]', '[&v 30]').replace('allowed_values: *s', 'instructions: *v');
    expect(importIdsLight(used)).toMatchObject({ ok: false, errors: [{ ref: 'line 8', message: 'anchor &v in allowed_values; write the values out' }] });
    expect(importIdsLight('ids:\n  ifcVersion: IFC5\n  rules:\n    - entity: IfcWall\n      colour: red\n')).toEqual({
      ok: false,
      errors: [
        { ref: 'ids.ifcVersion', message: 'expected one of "IFC2X3", "IFC4", "IFC4X3", "IFC4X3_ADD2"' },
        { ref: 'ids.rules[0].colour', message: 'is not allowed' },
      ],
    });
    expect(importIdsLight('')).toMatchObject({ ok: false });
  });

});

describe('buildImport', () => {
  const spec = (ref: string, name: ImportSpec['applicability'][number]['draft']): ImportSpec => ({ ref, name: ref, ifcVersions: ['IFC4'], applicability: [{ draft: name }], requirements: [] });

  it('leaves out a specification whose ops the reducer refuses, keeping the rest', () => {
    const out = buildImport({
      info: { title: 'T' },
      specs: [spec('bad', { type: 'entity', name: { kind: 'any' } }), spec('good', { type: 'entity', name: { kind: 'equals', value: 'IfcWall' } })],
      notes: [],
    }, { format: 'csv', newId: counterIds(7) });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(out.specCount).toBe(1);
    expect(out.state.doc.ids.specifications.map((s) => s.name)).toEqual(['good']);
    expect(out.notes).toEqual([{ ref: 'bad', message: expect.stringMatching(/^left out: /) }]);
  });

  it('drops a literal its base does not hold, keeping the rest, before it is written (#13369)', async () => {
    const out = importIdsLight(`ids:
  title: T
  ifcVersion: IFC4
  rules:
    - entity: IfcDoor
      properties:
        - name: Pset_Warranty.WarrantyStartDate
          datatype: date
          allowed_values: [0000-01-01, 0000-01-01, 2024-01-01]
        - name: Pset_Warranty.WarrantyEndDate
          datatype: date
          presence: prohibited
          allowed_values: [2025-02-31, 2024-01-01]
        - name: X_Dates.Inspected
          datatype: date
          allowed_values: [2024-01-01, 2025-06-30]
        - name: X_Dates.Count
          datatype: integer
          allowed_values: [abc]
        - name: X_Flags.IsExternal
          datatype: boolean
          presence: prohibited
          allowed_values: [true, maybe]
`, { newId: counterIds(0xda7e) });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    // A value with no literal left is not dropped: that would change what the requirement asks.
    expect(out.notes).toEqual([
      { ref: 'ids.rules[0].properties[0]', message: '"0000-01-01" is not a valid xs:date literal; dropped' },
      { ref: 'ids.rules[0].properties[1]', message: 'a prohibited property has no datatype; dropped' },
      { ref: 'ids.rules[0].properties[4]', message: 'a prohibited property has no datatype; dropped' },
      { ref: 'ids.rules[0].properties[1]', message: 'left out: "2025-02-31" is not a valid xs:date literal' },
      { ref: 'ids.rules[0].properties[3]', message: 'left out: "abc" is not a valid xs:integer literal' },
      { ref: 'ids.rules[0].properties[4]', message: 'left out: "maybe" is not a valid xs:boolean literal' },
    ]);
    const xml = writeIdsXml(out.state.doc.ids);
    expect((await auditIDSDocument(xml)).issues.filter((i) => i.severity === 'error')).toEqual([]);
    const facets = parseIDS(xml).specifications[0].requirements.map((r) => r.facet as IDSPropertyFacet);
    expect(facets.map((f) => f.baseName)).toMatchObject([{ value: 'WarrantyStartDate' }, { value: 'Inspected' }]);
    expect(facets[0].value).toEqual({ type: 'simpleValue', value: '2024-01-01' });
    expect(facets[1].value).toMatchObject({ type: 'enumeration', values: ['2024-01-01', '2025-06-30'] });
  });

  it('drops values that miss a guessed datatype, keeping the check, and notes an attribute where it is (#13369)', () => {
    const out = importIdsLight(`ids:
  title: T
  ifcVersion: IFC4
  rules:
    - entity: IfcWall
      quantities:
        - name: Qto_WallBaseQuantities.NetSideArea
          allowed_values: [big]
        - name: Qto_WallBaseQuantities.GrossSideArea
          presence: prohibited
          allowed_values: [big, 5]
      attributes:
        - name: Name
        - name: Tag
          datatype: integer
          allowed_values: [abc]
`, { newId: counterIds(0xe1) });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(out.notes).toEqual([
      { ref: 'ids.rules[0].quantities[0]', message: '"big" is not a valid xs:double literal, the type guessed for it; dropped' },
      { ref: 'ids.rules[0].attributes[1]', message: 'left out: "abc" is not a valid xs:integer literal' },
      // Dropping a prohibited value would narrow the prohibition, or prohibit the quantity itself.
      { ref: 'ids.rules[0].quantities[1]', message: 'left out: "big" is not a valid xs:double literal' },
    ]);
    const facets = out.state.doc.ids.specifications[0].requirements.map((r) => r.facet);
    expect(facets.map((f) => f.type).sort()).toEqual(['attribute', 'property']);
    const area = facets.find((f) => f.type === 'property');
    expect(area).toMatchObject({ baseName: { value: 'NetSideArea' } });
    expect(area).not.toHaveProperty('value');
  });

  it('writes a typed literal trimmed, and only as the IDS audit reads its base (#13369)', async () => {
    const out = importIdsLight(`ids:
  title: T
  ifcVersion: IFC4
  rules:
    - entity: IfcWall
      properties:
        - name: X_Set.Inspected
          datatype: date
          allowed_values: [" 2024-01-01 ", "2025-01-01"]
        - name: X_Set.Count
          datatype: integer
          allowed_values: [" 1 ", "2"]
        - name: X_Set.Ratio
          datatype: number
          allowed_values: ["INF", "1.5", "2.5"]
        - name: X_Set.Flag
          datatype: boolean
          presence: prohibited
          allowed_values: [" true "]
        - name: X_Set.Limit
          datatype: number
          presence: prohibited
          allowed_values: [1, INF]
        - name: X_Set.Twice
          datatype: integer
          allowed_values: [1, " 1 "]
`, { newId: counterIds(0xe3) });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(out.notes).toEqual([
      { ref: 'ids.rules[0].properties[2]', message: '"INF" is not a valid xs:double literal; dropped' },
      { ref: 'ids.rules[0].properties[3]', message: 'a prohibited property has no datatype; dropped' },
      { ref: 'ids.rules[0].properties[4]', message: 'a prohibited property has no datatype; dropped' },
      { ref: 'ids.rules[0].properties[4]', message: 'left out: "INF" is not a valid xs:double literal' },
    ]);
    const xml = writeIdsXml(out.state.doc.ids);
    expect((await auditIDSDocument(xml)).issues.filter((i) => i.severity === 'error')).toEqual([]);
    const values = parseIDS(xml).specifications[0].requirements.map((r) => (r.facet as IDSPropertyFacet).value);
    expect(values).toMatchObject([
      { type: 'enumeration', values: ['2024-01-01', '2025-01-01'] },
      { type: 'enumeration', values: ['1', '2'] },
      { type: 'enumeration', values: ['1.5', '2.5'] },
      { type: 'simpleValue', value: 'true' },
      // A number and the same text are one value.
      { type: 'simpleValue', value: '1' },
    ]);
    // Under a written base `x` matches no attribute value, so dropping it narrows nothing.
    const tag = importIdsLight('ids:\n  title: T\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcWall\n      attributes:\n        - name: Tag\n          datatype: integer\n          allowed_values: [1, 2, x]\n');
    if (!tag.ok) throw new Error(JSON.stringify(tag.errors));
    expect(tag.notes).toEqual([{ ref: 'ids.rules[0].attributes[0]', message: '"x" is not a valid xs:integer literal; dropped' }]);
    expect(tag.state.doc.ids.specifications[0].requirements[0].facet).toMatchObject({ value: { type: 'enumeration', values: ['1', '2'] } });
  });

  it('reads untyped values by what they are, whatever the order or a bare INF (#13369)', () => {
    const out = importIdsLight(`ids:
  title: T
  ifcVersion: IFC4
  rules:
    - entity: IfcWall
      quantities:
        - name: Qto_X.Weight
          allowed_values: [1, INF]
        - name: Qto_X.Mass
          allowed_values: [INF]
      attributes:
        - name: Name
          allowed_values: ["1", 1, 2]
        - name: Tag
          allowed_values: [1, "1", 2]
`, { newId: counterIds(0xe4) });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(out.notes).toEqual([
      { ref: 'ids.rules[0].quantities[0]', message: '"INF" is not a valid xs:double literal, the type guessed for it; dropped' },
      { ref: 'ids.rules[0].quantities[1]', message: '"INF" is not a valid xs:double literal, the type guessed for it; dropped' },
    ]);
    const [name, tag, weight, mass] = out.state.doc.ids.specifications[0].requirements.map((r) => r.facet);
    expect(weight).toMatchObject({ value: { type: 'simpleValue', value: '1' } });
    // A lone INF misses the guessed type like any other value, as `NetSideArea: [big]` does.
    expect(mass).toMatchObject({ baseName: { value: 'Mass' } });
    expect(mass).not.toHaveProperty('value');
    // `"1"` and `1` are one value, read as a number however they are ordered.
    expect((name as IDSPropertyFacet).value).toEqual((tag as IDSPropertyFacet).value);
    expect(tag).toMatchObject({ value: { type: 'enumeration', values: ['1', '2'], base: 'xs:double' } });
  });

  it('treats a value that is not a boolean like any other bad literal (#13369)', () => {
    const out = importIdsLight(`ids:
  title: T
  ifcVersion: IFC4
  rules:
    - entity: IfcWall
      properties:
        - name: Pset_WallCommon.IsExternal
          datatype: boolean
          allowed_values: [maybe]
        - name: Pset_WallCommon.LoadBearing
          datatype: boolean
          allowed_values: [TRUE, maybe]
        - name: Pset_WallCommon.Combustible
          datatype: boolean
        - name: Pset_WallCommon.ExtendToStructure
          datatype: boolean
          allowed_values: [maybe]
          pattern: t.*
      attributes:
        - name: Description
          datatype: boolean
          allowed_values: [true, maybe]
`, { newId: counterIds(0xe2) });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(out.notes).toEqual([
      { ref: 'ids.rules[0].properties[1]', message: '"maybe" is not a valid xs:boolean literal; dropped' },
      // An attribute is written with no base, so `maybe` could match it: dropping it would narrow the check.
      { ref: 'ids.rules[0].attributes[0]', message: 'left out: "maybe" is not a valid xs:boolean literal' },
      { ref: 'ids.rules[0].properties[0]', message: 'left out: "maybe" is not a valid xs:boolean literal' },
      { ref: 'ids.rules[0].properties[3]', message: 'left out: "maybe" is not a valid xs:boolean literal' },
    ]);
    const facets = out.state.doc.ids.specifications[0].requirements.map((r) => r.facet);
    expect(facets).toMatchObject([
      { baseName: { value: 'LoadBearing' }, value: { type: 'simpleValue', value: 'true' } },
      { baseName: { value: 'Combustible' } },
    ]);
  });

  it('reads "constructor" and "__proto__" as words, not object keys, under a boolean (#13369)', () => {
    const out = importIdsLight(`ids:
  title: T
  ifcVersion: IFC4
  rules:
    - entity: IfcWall
      properties:
        - name: Pset_WallCommon.IsExternal
          datatype: boolean
          allowed_values: ["constructor", true]
        - name: Pset_WallCommon.LoadBearing
          datatype: boolean
          allowed_values: ["__proto__"]
`, { newId: counterIds(0xea) });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(out.notes).toEqual([
      { ref: 'ids.rules[0].properties[0]', message: '"constructor" is not a valid xs:boolean literal; dropped' },
      { ref: 'ids.rules[0].properties[1]', message: 'left out: "__proto__" is not a valid xs:boolean literal' },
    ]);
    const [external] = out.state.doc.ids.specifications[0].requirements.map((r) => r.facet);
    expect(external).toMatchObject({ value: { type: 'simpleValue', value: 'true' } });
  });

  it('notes an attribute datatype with no value to read (#13369)', () => {
    const out = importIdsLight(`ids:
  title: T
  ifcVersion: IFC4
  rules:
    - entity: IfcWall
      attributes:
        - name: Name
          datatype: boolean
        - name: Tag
          datatype: integer
          allowed_values: [5]
`, { newId: counterIds(0xe9) });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(out.notes).toEqual([{ ref: 'ids.rules[0].attributes[0]', message: 'an attribute has no data type in IDS, and no value uses it; datatype dropped' }]);
    expect(out.state.doc.ids.specifications[0].requirements).toHaveLength(2);
  });

  it('leaves out a specification with no requirement left (#13369)', () => {
    const out = importIdsLight(`ids:
  title: T
  ifcVersion: IFC4
  rules:
    - entity: IfcWall
      properties:
        - name: Pset_WallCommon.Reference
          pattern: "a{2,1}"
    - entity: IfcDoor
      properties:
        - name: FireRating
    - entity: IfcSlab
      attributes:
        - name: Name
`, { newId: counterIds(0xe0) });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(out.state.doc.ids.specifications.map((s) => s.name)).toEqual(['IfcSlab']);
    // A requirement the planner already dropped counts too: `FireRating` names no property set.
    expect(out.notes.filter((n) => n.message.startsWith('left out: none'))).toEqual([
      { ref: 'ids.rules[0]', message: 'left out: none of its requirements could be written' },
      { ref: 'ids.rules[1]', message: 'left out: none of its requirements could be written' },
    ]);
  });

  it('leaves out a requirement whose value cannot be written, and a specification whose applicability cannot (#13369)', () => {
    const bad: ValueInput = { kind: 'oneOf', values: ['0000-01-01', '0000-02-01'], base: 'xs:date' };
    const prop = (value?: ValueInput): FacetDraft => ({ type: 'property', propertySet: eq('Pset_W'), baseName: eq('D'), dataType: eq('IFCDATE'), ...(value ? { value } : {}) });
    const out = buildImport({
      info: { title: 'T' },
      specs: [
        { ...spec('walls', { type: 'entity', name: eq('IfcWall') }), requirements: [{ draft: prop(bad), optionality: 'prohibited', ref: 'row 2' }, { draft: prop() }] },
        { ...spec('slabs', { type: 'entity', name: eq('IfcSlab') }), applicability: [{ draft: { type: 'entity', name: eq('IfcSlab') } }, { draft: prop(bad), ref: 'row 3' }] },
      ],
      notes: [],
    }, { format: 'csv', newId: counterIds(0xbad) });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(out.notes).toEqual([
      { ref: 'row 2', message: 'left out: "0000-01-01" is not a valid xs:date literal' },
      { ref: 'row 3', message: 'left out: "0000-01-01" is not a valid xs:date literal' },
    ]);
    const specs = out.state.doc.ids.specifications;
    expect(specs.map((s) => s.name)).toEqual(['walls']);
    expect(specs[0].requirements).toHaveLength(1);
    expect(specs[0].requirements[0].facet).not.toHaveProperty('value');
  });

  it('refuses a plan with more values than an import holds (#13369)', () => {
    const values = Array.from({ length: 1000 }, (_, i) => `V${i}`);
    const many = { type: 'property', propertySet: eq('Pset_A'), baseName: eq('X'), value: { kind: 'oneOf', values } } as const;
    const out = buildImport({
      info: { title: 'T' },
      specs: [{ ...spec('walls', { type: 'entity', name: eq('IfcWall') }), requirements: Array.from({ length: 21 }, () => ({ draft: many })) }],
      notes: [],
    }, { format: 'csv' });
    expect(out).toEqual({ ok: false, errors: [{ ref: 'input', message: '21000 values; an import holds at most 20000' }] });
  });

  it('leaves out a requirement the cardinality audit refuses, keeping its specification', () => {
    const optional = { type: 'property', propertySet: eq('Pset_WallCommon'), baseName: eq('FireRating') } as const;
    const out = buildImport({
      info: { title: 'T' },
      specs: [{ ...spec('walls', { type: 'entity', name: eq('IfcWall') }), requirements: [{ draft: optional, optionality: 'optional', ref: 'row 3' }, { draft: optional }] }],
      notes: [],
    }, { format: 'csv', newId: counterIds(7) });
    if (!out.ok) throw new Error(JSON.stringify(out.errors));
    expect(out.notes).toEqual([{ ref: 'row 3', message: 'left out: optional <property> requirement requires @dataType to be specified' }]);
    expect(out.state.doc.ids.specifications[0].requirements.map((r) => r.optionality)).toEqual(['required']);
    // A specification left out whole reports only that.
    const refused = buildImport({
      info: { title: 'T' },
      specs: [{ ...spec('bad', { type: 'entity', name: { kind: 'any' } }), requirements: [{ draft: optional, optionality: 'optional', ref: 'row 3' }] }],
      notes: [],
    }, { format: 'csv' });
    if (refused.ok) throw new Error('imported');
    expect(refused.errors).toEqual([{ ref: 'bad', message: expect.stringMatching(/^left out: /) }]);
  });

  it('fails when no specification applies', () => {
    const out = buildImport({ info: { title: 'T' }, specs: [spec('bad', { type: 'entity', name: { kind: 'any' } })], notes: [] }, { format: 'csv' });
    expect(out).toMatchObject({ ok: false, errors: [{ ref: 'bad' }] });
  });
});
