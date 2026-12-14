/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The IDS writer against buildingSMART's own conformance corpus (#6915):
 * every pass/fail case is parsed, written back through `writeIdsXml`, parsed
 * again and validated on the case's IFC. The rewritten document must give the
 * same verdict as the original, and the specifications must read back the
 * same. A case using a constraint part the writer has no XML for must be
 * refused by name, never written as a weaker check.
 *
 * The corpus is CC BY-ND 4.0 and is only READ here (see the corpus README).
 */

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IfcParser } from '@ifc-lite/parser';
import assert from 'node:assert/strict';
import type { IDSConstraint, IDSDocument } from '../types.js';
import { parseIDS } from '../parser/xml-parser.js';
import { validateIDS } from '../validation/validator.js';
import { auditIDSDocument } from '../audit/index.js';
import { matchConstraint } from '../constraints/index.js';
import { createDataAccessor } from '../bridge/index.js';
import { writeIdsXml } from './index.js';

const CORPUS = join(dirname(fileURLToPath(import.meta.url)), '../__corpus__/buildingsmart-ids');

function cases(): Array<{ id: string; ids: string; ifc: string }> {
  const out: Array<{ id: string; ids: string; ifc: string }> = [];
  for (const group of readdirSync(CORPUS).sort()) {
    const dir = join(CORPUS, group);
    if (!statSync(dir).isDirectory()) continue;
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith('.ids') || !(name.startsWith('pass-') || name.startsWith('fail-'))) continue;
      out.push({ id: `${group}/${name}`, ids: join(dir, name), ifc: join(dir, name.replace(/\.ids$/, '.ifc')) });
    }
  }
  return out;
}

/** What a reader observes of the checks: parser bookkeeping (raw attribute echoes) excluded. */
function checks(doc: IDSDocument): unknown {
  return doc.specifications.map(({ ifcVersionRaw: _raw, applicability: { cardinality: _c, ...applicability }, requirements, ...spec }) => ({
    ...spec, applicability,
    requirements: requirements.map(({ cardinalityRaw: _r, description: _d, ...requirement }) => requirement),
  }));
}

async function verdicts(doc: IDSDocument, ifcPath: string): Promise<string[]> {
  const bytes = readFileSync(ifcPath);
  const store = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, { disableWorkerScan: true });
  const report = await validateIDS(doc, createDataAccessor(store), { modelId: 'corpus', schemaVersion: store.schemaVersion || 'IFC4', entityCount: store.entityCount });
  // An error (a specification that could not be evaluated) is not a verdict to compare (#7482).
  expect(report.specificationResults.map((spec) => spec.error)).toEqual(report.specificationResults.map(() => undefined));
  return report.specificationResults.map((spec) => `${spec.status}:${spec.applicableCount}:${spec.passedCount}:${spec.failedCount}`);
}

describe('writeIdsXml round-trips the buildingSMART IDS corpus (#6915)', () => {
  const all = cases();

  it('finds the vendored corpus', () => {
    expect(all.length).toBe(307);
  });

  it('every written case reads back unchanged and gives the original verdict; the rest are refused by name', async () => {
    let written = 0;
    const refused: string[] = [];
    const disagreements: string[] = [];
    for (const item of all) {
      const original = parseIDS(readFileSync(item.ids, 'utf8'));
      let xml: string;
      try { xml = writeIdsXml(original); }
      catch (error) {
        expect(String(error)).toMatch(/not supported by this writer|needs its related entity|must be a simple value/);
        refused.push(item.id);
        continue;
      }
      written++;
      const reread = parseIDS(xml);
      if (JSON.stringify(checks(reread)) !== JSON.stringify(checks(original))) disagreements.push(`${item.id}: structure`);
      const [before, after] = [await verdicts(original, item.ifc), await verdicts(reread, item.ifc)];
      if (before.join() !== after.join()) disagreements.push(`${item.id}: ${before.join()} -> ${after.join()}`);
    }
    expect(disagreements).toEqual([]);
    // Pinned so a writer that starts refusing more (or silently accepting less) is visible:
    // since IDS-001 the six xs:length / xs:minLength / xs:maxLength cases are written too.
    expect(refused).toEqual([]);
    expect(written).toBe(307);
  }, 120_000);

  it('dataType, partOf and requirement instructions survive and pass the native audit', async () => {
    const doc: IDSDocument = { info: { title: 'Writer coverage' }, specifications: [{
      id: 's', name: 'Storey walls', ifcVersions: ['IFC4'], minOccurs: 1, maxOccurs: 'unbounded',
      applicability: { facets: [
        { type: 'entity', name: { type: 'simpleValue', value: 'IFCWALL' } },
        { type: 'partOf', relation: 'IfcRelContainedInSpatialStructure', entity: { type: 'entity', name: { type: 'simpleValue', value: 'IFCBUILDINGSTOREY' } } },
      ] },
      requirements: [{ id: 'r', optionality: 'required', instructions: 'Record the rating from the fire strategy.', facet: {
        type: 'property', propertySet: { type: 'simpleValue', value: 'Pset_WallCommon' }, baseName: { type: 'simpleValue', value: 'FireRating' },
        dataType: { type: 'simpleValue', value: 'IFCLABEL' }, value: { type: 'enumeration', values: ['EI60', 'EI90'], base: 'xs:string' } } }],
    }] };
    const xml = writeIdsXml(doc);
    const reread = parseIDS(xml);
    // The XSD's relation token is upper case; the parser recognises it, so no `rawRelation` echo is left behind.
    expect(reread.specifications[0].applicability.facets[1]).toEqual(doc.specifications[0].applicability.facets[1]);
    expect(reread.specifications[0].applicability.facets[1]).not.toHaveProperty('rawRelation');
    const voidsAlone = { ...doc, specifications: [{ ...doc.specifications[0], applicability: { facets: [
      { type: 'partOf' as const, relation: 'IfcRelVoidsElement' as const, entity: { type: 'entity' as const, name: { type: 'simpleValue' as const, value: 'IFCWALL' } } },
    ] } }] };
    expect(() => writeIdsXml(voidsAlone)).toThrow(/IfcRelVoidsElement on its own is not supported/);
    expect(reread.specifications[0].requirements[0].instructions).toBe('Record the rating from the fire strategy.');
    expect(reread.specifications[0].requirements[0].facet).toEqual(doc.specifications[0].requirements[0].facet);
    const audit = await auditIDSDocument(xml);
    expect(audit.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    expect(() => writeIdsXml({ ...doc, specifications: [{ ...doc.specifications[0], requirements: [{ id: 'r', optionality: 'required',
      facet: { type: 'attribute', name: { type: 'simpleValue', value: 'Name' }, value: { type: 'bounds', unparseableFacets: [{ facet: 'minInclusive', rawValue: '6,5' }] } } }] }] }))
      .toThrow(/unparseable bound facets are not supported/);
  });

  // IDS-001: string-length restrictions are written on every facet that carries a value.
  it('writes xs:length / xs:minLength / xs:maxLength on every value-carrying facet and reads them back', async () => {
    const lengths = { type: 'bounds', base: 'xs:string', minLength: 2, maxLength: 8 } as const;
    const exact = { type: 'bounds', base: 'xs:string', length: 4 } as const;
    const name = (value: string) => ({ type: 'simpleValue', value }) as const;
    const facets: IDSDocument['specifications'][number]['requirements'][number]['facet'][] = [
      { type: 'attribute', name: name('Name'), value: lengths },
      { type: 'property', propertySet: name('Pset_WallCommon'), baseName: name('Reference'), dataType: name('IFCIDENTIFIER'), value: exact },
      { type: 'classification', system: name('Uniclass'), value: lengths },
      { type: 'material', value: exact },
    ];
    const doc: IDSDocument = { info: { title: 'Lengths' }, specifications: [{
      id: 's', name: 'Walls', ifcVersions: ['IFC4'], minOccurs: 1, maxOccurs: 'unbounded',
      applicability: { facets: [{ type: 'entity', name: name('IFCWALL') }] },
      requirements: facets.map((facet, i) => ({ id: `r${i}`, optionality: 'required', facet })),
    }] };
    const xml = writeIdsXml(doc);
    expect(xml).toContain('<xs:minLength value="2"/>');
    expect(xml).toContain('<xs:length value="4"/>');
    const reread = parseIDS(xml);
    expect(reread.specifications[0].requirements.map((r) => r.facet)).toEqual(facets);
    const audit = await auditIDSDocument(xml);
    expect(audit.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    // A count that is not an xs:nonNegativeInteger is refused rather than written invalid.
    const bad = { ...doc, specifications: [{ ...doc.specifications[0], requirements: [{ id: 'r', optionality: 'required' as const,
      facet: { type: 'attribute' as const, name: name('Name'), value: { type: 'bounds' as const, maxLength: -1 } } }] }] };
    expect(() => writeIdsXml(bad)).toThrow(/xs:maxLength must be a non-negative integer/);
  });

  // IDS-002: digit counts and conjunctive (`and`) restrictions are written as one xs:restriction.
  it('writes xs:totalDigits / xs:fractionDigits and conjunctive restrictions, and reads them back', async () => {
    const name = (value: string) => ({ type: 'simpleValue', value }) as const;
    const values: IDSConstraint[] = [
      { type: 'bounds', base: 'xs:decimal', totalDigits: 5, fractionDigits: 2 },
      { type: 'bounds', base: 'xs:decimal', minInclusive: 0.0000001, maxExclusive: 1e21, fractionDigits: 9 },
      { type: 'pattern', base: 'xs:string', pattern: '[A-Z]{2}[0-9]+', and: [{ type: 'bounds', base: 'xs:string', minLength: 3, maxLength: 6 }] },
      { type: 'enumeration', base: 'xs:string', values: ['EI60', 'EI90', 'EI120'], and: [{ type: 'bounds', base: 'xs:string', maxLength: 4 }] },
      { type: 'pattern', base: 'xs:double', pattern: '[0-9.]+', and: [
        { type: 'enumeration', base: 'xs:double', values: ['1.5', '2.5'] },
        { type: 'bounds', base: 'xs:double', minInclusive: 1, maxInclusive: 2 },
      ] },
    ];
    const doc: IDSDocument = { info: { title: 'Digits and conjunctions' }, specifications: [{
      id: 's', name: 'Walls', ifcVersions: ['IFC4'], minOccurs: 1, maxOccurs: 'unbounded',
      applicability: { facets: [{ type: 'entity', name: name('IFCWALL') }] },
      requirements: values.map((value, i) => ({ id: `r${i}`, optionality: 'required', facet: { type: 'attribute', name: name('Name'), value } })),
    }] };
    const xml = writeIdsXml(doc);
    // xs:decimal has no exponent in its lexical space: the bound is written in plain digits.
    expect(xml).toContain('<xs:minInclusive value="0.0000001"/>');
    expect(xml).toContain('<xs:maxExclusive value="1000000000000000000000"/>');
    const reread = parseIDS(xml);
    expect(reread.specifications[0].requirements.map((r) => r.facet)).toEqual(doc.specifications[0].requirements.map((r) => r.facet));
    // The conjunction still means both: 'EI120' is an allowed value but longer than 4 characters.
    const constraint = reread.specifications[0].requirements[3].facet;
    assert.ok(constraint.type === 'attribute' && constraint.value);
    expect(matchConstraint(constraint.value, 'EI90')).toBe(true);
    expect(matchConstraint(constraint.value, 'EI120')).toBe(false);

    const refusal = (value: IDSConstraint) => () => writeIdsXml({ ...doc, specifications: [{ ...doc.specifications[0], requirements: [{ id: 'r',
      optionality: 'required', facet: { type: 'attribute', name: name('Name'), value } }] }] });
    // XSD ORs sibling patterns, so two pattern families cannot share one restriction.
    expect(refusal({ type: 'pattern', pattern: 'A.*', and: [{ type: 'pattern', pattern: '.*B' }] })).toThrow(/two pattern families/);
    expect(refusal({ type: 'pattern', base: 'xs:string', pattern: 'A', and: [{ type: 'bounds', base: 'xs:double', minInclusive: 1 }] }))
      .toThrow(/different bases/);
    expect(refusal({ type: 'bounds', base: 'xs:double' })).toThrow(/bounds restrictions without any facet/);
    expect(refusal({ type: 'bounds', fractionDigits: 1.5 })).toThrow(/xs:fractionDigits must be a non-negative integer/);
    expect(refusal({ type: 'bounds', maxInclusive: Number.POSITIVE_INFINITY })).toThrow(/xs:maxInclusive must be a finite number/);
  });

  // IDS Studio P-06: a bSDD reference on a requirement survives the default (IDS 1.0) round trip.
  it('writes and re-reads @uri on property, classification and material requirements, and the audit accepts it', async () => {
    const cls = 'https://identifier.buildingsmart.org/uri/example/demo/1.0/class/EW';
    const prop = 'https://identifier.buildingsmart.org/uri/example/demo/1.0/prop/LoadBearing';
    const doc: IDSDocument = { info: { title: 'uri' }, specifications: [{
      id: 's', name: 'Walls', ifcVersions: ['IFC4'], minOccurs: 0, maxOccurs: 'unbounded',
      applicability: { facets: [{ type: 'classification', system: { type: 'simpleValue', value: 'Demo' }, uri: cls }] },
      requirements: [
        { id: 'a', optionality: 'required', facet: { type: 'classification', system: { type: 'simpleValue', value: 'Demo' }, value: { type: 'simpleValue', value: 'EW' }, uri: cls } },
        { id: 'b', optionality: 'required', facet: { type: 'property', propertySet: { type: 'simpleValue', value: 'Demo_Wall' }, baseName: { type: 'simpleValue', value: 'LoadBearing' }, dataType: { type: 'simpleValue', value: 'IFCBOOLEAN' }, uri: prop } },
        { id: 'c', optionality: 'optional', facet: { type: 'material', value: { type: 'simpleValue', value: 'Concrete' }, uri: 'https://example.org/material/concrete' } },
      ],
    }] };
    // In applicability @uri is IDS 1.1: refused without the preview flag, never silently dropped.
    expect(() => writeIdsXml(doc)).toThrow(/IDS 1\.1|preview/i);
    doc.specifications[0].applicability.facets[0] = { type: 'classification', system: { type: 'simpleValue', value: 'Demo' } };
    const xml = writeIdsXml(doc);
    expect(xml.match(/ uri="/g)).toHaveLength(3);
    const reread = parseIDS(xml).specifications[0];
    expect(reread.requirements.map((r) => r.facet)).toEqual(doc.specifications[0].requirements.map((r) => r.facet));
    const audit = await auditIDSDocument(xml);
    expect(audit.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
  });

  // #7401: a partOf without a relation means any part-of relation; writing containment would narrow it.
  it('writes a partOf without a relation back without one', () => {
    const doc: IDSDocument = { info: { title: 'Any relation' }, specifications: [{
      id: 's', name: 'Curtain wall members', ifcVersions: ['IFC4'], minOccurs: 0, maxOccurs: 'unbounded',
      applicability: { facets: [{ type: 'entity', name: { type: 'simpleValue', value: 'IFCMEMBER' } }] },
      requirements: [{ id: 'r', optionality: 'required', facet: { type: 'partOf', relation: 'IfcRelContainedInSpatialStructure', anyRelation: true,
        entity: { type: 'entity', name: { type: 'simpleValue', value: 'IFCCURTAINWALL' } } } }],
    }] };
    const xml = writeIdsXml(doc);
    expect(xml).toContain('<partOf cardinality="required">');
    expect(parseIDS(xml).specifications[0].requirements[0].facet).toEqual(doc.specifications[0].requirements[0].facet);
  });

  it('writes an invalid partOf relation back as it was read, never dropping it', async () => {
    const xml = writeIdsXml(parseIDS(`<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema"><info><title>Empty relation</title></info><specifications>
<specification name="s" ifcVersion="IFC4"><applicability><entity><name><simpleValue>IFCMEMBER</simpleValue></name></entity></applicability>
<requirements><partOf relation=""><entity><name><simpleValue>IFCCURTAINWALL</simpleValue></name></entity></partOf></requirements></specification>
</specifications></ids>`));
    expect(xml).toContain('<partOf relation=""');
    const facet = parseIDS(xml).specifications[0].requirements[0].facet;
    expect(facet).toMatchObject({ type: 'partOf', rawRelation: '' });
    expect(facet).not.toHaveProperty('anyRelation');
    expect((await auditIDSDocument(xml)).issues.map((i) => i.code)).toContain('E_IFC_PARTOF_RELATION');
  });

  // #7399: date, time and duration bounds are kept as lexemes, not numbers, and must be written back as such.
  it('writes date bounds back as the dates they were, under their base', () => {
    const source = parseIDS(`<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>dates</title></info>
  <specifications><specification name="S" ifcVersion="IFC4">
    <applicability><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
    <requirements><property dataType="IFCDATE"><propertySet><simpleValue>Probe_Set</simpleValue></propertySet><baseName><simpleValue>Inspected</simpleValue></baseName>
      <value><xs:restriction base="xs:date"><xs:minInclusive value="2024-01-01"/><xs:maxExclusive value="2024-04-01"/></xs:restriction></value></property></requirements>
  </specification></specifications>
</ids>`);
    const xml = writeIdsXml(source);
    expect(xml).toContain('<xs:restriction base="xs:date">');
    expect(xml).toContain('<xs:minInclusive value="2024-01-01"/>');
    expect(xml).toContain('<xs:maxExclusive value="2024-04-01"/>');
    expect(parseIDS(xml).specifications[0].requirements[0].facet).toEqual(source.specifications[0].requirements[0].facet);
  });

  // #6915 review: attribute-value normalisation turns raw line breaks and tabs into spaces, and
  // XML 1.0 cannot carry other control characters at all.
  it('keeps line breaks and tabs in attributes, and refuses control characters by field', () => {
    const spec = (patch: Partial<IDSDocument['specifications'][number]>): IDSDocument => ({ info: { title: 'Whitespace' }, specifications: [{
      id: 's', name: 'Walls', ifcVersions: ['IFC4'], minOccurs: 1, maxOccurs: 'unbounded',
      applicability: { facets: [{ type: 'entity', name: { type: 'simpleValue', value: 'IFCWALL' } }] },
      requirements: [{ id: 'r', optionality: 'required', instructions: 'Line one\nLine two\r\n\tindented',
        facet: { type: 'attribute', name: { type: 'simpleValue', value: 'Name' } } }], ...patch }] });
    const reread = parseIDS(writeIdsXml(spec({ instructions: 'Check:\n1. names' })));
    expect(reread.specifications[0].instructions).toBe('Check:\n1. names');
    expect(reread.specifications[0].requirements[0].instructions).toBe('Line one\nLine two\r\n\tindented');
    expect(() => writeIdsXml(spec({ name: 'Walls\u0001' }))).toThrow(/specification "name" contains control character U\+0001/);
    expect(() => writeIdsXml({ ...spec({}), info: { title: 'T\u001b' } })).toThrow(/title contains control character U\+001B/);
    // A lone surrogate has no UTF-8 form; a pair is one character and passes.
    expect(() => writeIdsXml({ ...spec({}), info: { title: 'T\uD800' } })).toThrow(/title contains control character U\+D800/);
    expect(() => writeIdsXml({ ...spec({}), info: { title: 'T\uDC00x' } })).toThrow(/U\+DC00/);
    expect(writeIdsXml({ ...spec({}), info: { title: 'T\u{1F600}' } })).toContain('T\u{1F600}');
  });
});
