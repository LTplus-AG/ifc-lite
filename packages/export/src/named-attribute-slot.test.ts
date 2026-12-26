/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An attribute set by name is written to the attribute of that name in the
 * schema of the file, in the form that schema gives it (#14967). IFC2X3 orders
 * the attributes of 19 classes differently from IFC4 and names more of them
 * differently, so the cases come from the bundled schemas, not from a list.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, getSchemaRegistryForVersion, type IfcAttributeValue } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { getEffectiveEntityIndex } from './effective-index.js';
import { MergedExporter } from './merged-exporter.js';
import { StepExporter } from './step-exporter.js';
import { effectiveCreatedRecord, effectiveSourceRecord } from './effective-source-record.js';
import { applySourceLineMutations } from './step-attribute-mutations.js';
import { getSelectMembers } from './select-qualification.js';
import { applyOverlayEntityOverrides } from './step-overlay-attribute-overrides.js';
import { splitTopLevelStepArguments } from './step-argument-parser.js';
import { resolveExpressBase } from './step-serialization.js';

const SCHEMAS = ['IFC2X3', 'IFC4', 'IFC4X3'] as const;
type Schema = (typeof SCHEMAS)[number];

interface Case { type: string; name: string; index: number; arity: number; value: string; token: string }

function isEntityRefOnlyType(typeName: string, registry: ReturnType<typeof getSchemaRegistryForVersion>, seen = new Set<string>()): boolean {
  if (registry.entities[typeName]) return true;
  if (seen.has(typeName)) return false;
  seen.add(typeName);
  const members = registry.selects[typeName];
  return Boolean(members && members.length > 0 && members.every((m) => isEntityRefOnlyType(m, registry, seen)));
}

/** One edit per attribute of every class of `schema`, with the token its declared type asks for. */
function casesOf(schema: Schema): Case[] {
  const registry = getSchemaRegistryForVersion(schema);
  return Object.entries(registry.entities).flatMap(([type, entity]) => {
    const attributes = entity.allAttributes ?? entity.attributes;
    return attributes.map((attribute, index) => {
      const base = resolveExpressBase(attribute.type, registry);
      const isAgg = Boolean(attribute.isList || attribute.isSet || attribute.isArray);
      const [value, token] = isAgg && isEntityRefOnlyType(attribute.type, registry) ? ['#7', '(#7)']
        : registry.enums[attribute.type] ? ['ABC', '.ABC.']
        : base === 'STRING' ? ['#7', "'#7'"]
        : base === 'INTEGER' && !isAgg ? ['7', '7']
        : ['#7', '#7'];
      return { type, name: attribute.name, index, arity: attributes.length, value, token };
    }).filter(({ name, index }) => attributes.findIndex((attribute) => attribute.name === name) === index)
      // A number is refused where it is no number; that has its own test (real-slot-non-numeric).
      .filter(({ index }) => !['REAL', 'NUMBER'].includes(resolveExpressBase(attributes[index].type.replace(/(\[\])+$/, ''), registry) ?? ''))
      // Nor can a reference stand in a SELECT of measures only.
      .filter(({ index }) => !registry.selects[attributes[index].type]
        || getSelectMembers(attributes[index].type, registry).some((member) => registry.entities[member]))
      // One reference is refused in place of the list of points; that has its own test below.
      .filter(({ type, name }) => `${type}.${name}` !== 'IfcOffsetCurveByDistances.OffsetValues');
  });
}

/** The cases of `schema` for which `write` does not give a record with only the attribute of that name set. */
function misplaced(schema: Schema, write: (edit: Case, empty: string[]) => string): string[] {
  return casesOf(schema).flatMap((edit) => {
    const empty = Array.from({ length: edit.arity }, () => '$');
    const written = splitTopLevelStepArguments(write(edit, empty));
    const expected = empty.map((slot, index) => (index === edit.index ? edit.token : slot));
    return written?.join() === expected.join() ? [] : [`${edit.type}.${edit.name}: ${written?.join()}`];
  });
}

describe('an attribute set by name goes to the attribute of that name in the schema of the file (#14967)', () => {
  it.each(SCHEMAS)('%s: in a created record, for every attribute of every class', (schema) => {
    expect(misplaced(schema, ({ type, name, value }, empty) =>
      applyOverlayEntityOverrides(empty.join(), type, new Map([[name, value]]), null, schema))).toEqual([]);
  });

  it.each(SCHEMAS)('%s: in a record of the source, for every attribute of every class', (schema) => {
    expect(misplaced(schema, ({ type, name, value }, empty) =>
      applySourceLineMutations(null, 5, `#5=${type.toUpperCase()}(${empty.join()});`, type, new Map([[name, value]]), schema, false)
        .text.replace(/^#5=\w+\(|\);$/g, ''))).toEqual([]);
  });

  it.each(SCHEMAS)('%s: pads a short created record to the attributes the class has there', (schema) => {
    const wrong = casesOf(schema).filter(({ index, arity }) => index === arity - 1).flatMap(({ type, name, value, arity }) => {
      const written = splitTopLevelStepArguments(applyOverlayEntityOverrides('$', type, new Map([[name, value]]), null, schema));
      return arity === 1 || written?.length === arity ? [] : [`${type}: ${written?.length} for ${arity}`];
    });
    expect(wrong).toEqual([]);
  });
});

const RECORDS: Record<number, string> = {
  1: "IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$)",
  20: "IFCTASK('0000000000000000000020',$,'Task',$,$,'T1',$,$,.F.,4)",
  21: 'IFCPIXELTEXTURE(.T.,.T.,.TEXTURE.,$,4,4,3,$)',
  22: "IFCRELCOVERSSPACES('0000000000000000000022',$,$,$,#23,(#24))",
  23: "IFCSPACE('0000000000000000000023',$,'Space',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$)",
  24: "IFCCOVERING('0000000000000000000024',$,'Covering',$,$,$,$,$,$)",
};

async function openIfc2x3() {
  const data = Object.entries(RECORDS).map(([id, record]) => `#${id}=${record};`).join('\n');
  const source = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('a.ifc','2026-01-01T00:00:00',(''),(''),'','','');\n`
    + `FILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
  const view = new MutablePropertyView(null, 'model');
  view.setExpressIdWatermark(100);
  return { store, view };
}

describe('attributes set by name in an exported IFC2X3 file (#14967)', () => {
  const task: IfcAttributeValue[] = ['1000000000000000000001', null, 'New', null, null, 'T2', null, null, false, 4];

  async function exportEdited(edit: (view: MutablePropertyView) => void) {
    const { store, view } = await openIfc2x3();
    edit(view);
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC2X3' });
    return { file: new TextDecoder().decode(content), warnings: stats.warnings.filter((warning) => warning.includes('not written')) };
  }

  it('writes them to the right attribute of a source record and of a created one', async () => {
    const { file, warnings } = await exportEdited((view) => {
      const created = view.createEntity('IfcTask', task).expressId;
      const texture = view.createEntity('IfcPixelTexture', [true, true, '.TEXTURE.', null, 4, 4, 3, null]).expressId;
      for (const id of [20, created]) {
        view.setAttribute(id, 'TaskId', 'T9');
        view.setAttribute(id, 'Status', 'Open');
        view.setAttribute(id, 'Priority', '8');
      }
      for (const id of [21, texture]) view.setAttribute(id, 'Width', '2.5');
    });

    expect(file).toContain("IFCTASK('0000000000000000000020',$,'Task',$,$,'T9','Open',$,.F.,8)");
    expect(file).toContain("IFCTASK('1000000000000000000001',$,'New',$,$,'T9','Open',$,.F.,8)");
    expect(file.match(/IFCPIXELTEXTURE\(\.T\.,\.T\.,\.TEXTURE\.,\$,3,4,3,\$\)/g)).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  it('says so when the class has no attribute of that name in that schema', async () => {
    const { file, warnings } = await exportEdited((view) => {
      const created = view.createEntity('IfcTask', task).expressId;
      for (const id of [20, created]) view.setAttribute(id, 'LongDescription', 'text');
    });

    expect(file).not.toContain("'text'");
    expect(file).toContain("IFCTASK('1000000000000000000001',$,'New',$,$,'T2',$,$,.F.,4)");
    expect(warnings).toEqual([
      expect.stringMatching(/^entity #20: attribute LongDescription not written - "text" has no place, because IfcTask has no such attribute in IFC2X3$/),
      expect.stringMatching(/^entity #\d+: attribute LongDescription not written - "text" has no place, because IfcTask has no such attribute in IFC2X3$/),
    ]);
  });

  it('says so in a merge too, with the name of the model (#15019)', async () => {
    const [first, second] = [await openIfc2x3(), await openIfc2x3()];
    const created = second.view.createEntity('IfcTask', task).expressId;
    for (const id of [20, created]) second.view.setAttribute(id, 'LongDescription', 'text');
    const { content, stats } = await new MergedExporter([
      { id: 'a', name: 'First', dataStore: first.store },
      { id: 'b', name: 'Second', dataStore: second.store, mutationView: second.view },
    ]).exportAsync({ schema: 'IFC2X3' });

    expect(new TextDecoder().decode(content)).not.toContain("'text'");
    expect(stats.warnings.filter((warning) => warning.includes('not written'))).toEqual([20, created].map((id) =>
      `Second: entity #${id}: attribute LongDescription not written - "text" has no place, because IfcTask has no such attribute in IFC2X3`));
  });

  it('says so to a reader of the record as well, for a source record and a created one', async () => {
    const { view } = await openIfc2x3();
    const created = view.createEntity('IfcTask', task).expressId;
    for (const id of [20, created]) view.setAttribute(id, 'LongDescription', 'text');
    const notWritten = ['LongDescription = "text" has no place, because IfcTask has no such attribute in IFC2X3'];

    expect(effectiveSourceRecord(view, 20, `#20=${RECORDS[20]};`, 'IFCTASK', 'IFC2X3'))
      .toEqual({ text: `#20=${RECORDS[20]};`, notWritten, unreadable: false });
    expect(effectiveCreatedRecord(view, created, 'IFC2X3')?.notWritten).toEqual(notWritten);
  });

  it('reads a created record as the file states it', async () => {
    const { view } = await openIfc2x3();
    const { expressId } = view.createEntity('IfcTask', task);
    view.setAttribute(expressId, 'Status', 'Open');

    expect(effectiveCreatedRecord(view, expressId, 'IFC2X3')?.text).toContain("'T2','Open',$,.F.,4)");
  });

  it('reads the references of an edited relationship from the same attribute', async () => {
    const { store, view } = await openIfc2x3();
    view.setAttribute(22, 'RelatedSpace', '#99');
    const sourceGroups = [undefined, undefined, undefined, undefined, 23, [24]];
    expect(getEffectiveEntityIndex(store, view, true).refGroupsOf?.(22, sourceGroups)).toEqual([99, [24]]);

    // With a created record in the model as well.
    const created = view.createEntity('IfcRelCoversSpaces', ['1000000000000000000002', null, null, null, '#23', ['#24']]).expressId;
    view.setAttribute(created, 'RelatedSpace', '#98');
    const index = getEffectiveEntityIndex(store, view, true);
    expect(index.refGroupsOf?.(22, sourceGroups)).toEqual([99, [24]]);
    expect(index.refGroupsOf?.(created)).toEqual([98, [24]]);
  });
});

describe('references set by name (#14967)', () => {
  it('finds and writes a reference with leading zeros as the record it names', async () => {
    const { store, view } = await openIfc2x3();
    const created = view.createEntity('IfcRelCoversSpaces', ['1000000000000000000002', null, null, null, '#23', ['#24']]).expressId;
    const index = getEffectiveEntityIndex(store, view, true);
    view.setAttribute(created, 'RelatedSpace', '#0021');
    view.setPositionalAttribute(created, 5, ['#0020']);

    expect(index.refGroupsOf?.(created)).toEqual([21, [20]]);
    expect(index.refsOf(created)).toEqual(expect.arrayContaining([21, 20]));
    expect(effectiveCreatedRecord(view, created, 'IFC2X3')?.text).toContain('$,$,$,#21,(#20));');
  });

  it('keeps a list of points when one reference is set in its place, and says so', () => {
    const line = '#5=IFCOFFSETCURVEBYDISTANCES(#1,(#2,#3),$);';
    const refused: string[] = [];
    const { text } = applySourceLineMutations(null, 5, line, 'IfcOffsetCurveByDistances', new Map([['OffsetValues', '#7']]), 'IFC4X3', false,
      (name, reason) => refused.push(`${name} ${reason}`));

    expect(text).toBe(line);
    expect(refused).toEqual([expect.stringContaining('OffsetValues "#7" is not a number')]);
  });

  it('wraps a single reference into a STEP list for list/set/array ref slots and refuses invalid values with a warning (#15337)', () => {
    const line = '#15=IFCSTYLEDITEM(#11,(#14),$);';
    const singleRef = applySourceLineMutations(null, 15, line, 'IfcStyledItem', new Map([['Styles', '#0018']]), 'IFC4', false);
    expect(singleRef.text).toBe('#15=IFCSTYLEDITEM(#11,(#18),$);');

    const explicitList = applySourceLineMutations(null, 15, line, 'IfcStyledItem', new Map([['Styles', '(#14, #0018)']]), 'IFC4', false);
    expect(explicitList.text).toBe('#15=IFCSTYLEDITEM(#11,(#14,#18),$);');

    for (const bad of ['not-a-list', '(#14, bad)']) {
      const refused: string[] = [];
      const kept = applySourceLineMutations(null, 15, line, 'IfcStyledItem', new Map([['Styles', bad]]), 'IFC4', false,
        (name, reason) => refused.push(`${name} ${reason}`));
      expect(kept.text).toBe(line);
      expect(refused).toEqual([expect.stringContaining('not a valid STEP reference list')]);
    }
  });
});
