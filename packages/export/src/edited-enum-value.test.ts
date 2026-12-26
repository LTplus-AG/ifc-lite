/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Editing the value of an IfcPropertyEnumeratedValue must keep it an
 * IfcPropertyEnumeratedValue with its EnumerationReference
 * (github.com/LTplus-AG/ifc-lite/issues/12552).
 */

import { describe, expect, it } from 'vitest';
import { COMPLEX_PROPERTY_BUDGET_MARKER, IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType, QuantityType, type PropertySet } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter, type StepExportOptions } from './step-exporter.js';
import { generatePropertySetEntities } from './step-property-set-generators.js';
import type { PropertySetContext } from './step-property-set-readers.js';
import { createSourceRefReader } from './source-ref-bounds.js';
import { getEffectiveEntityIndex } from './effective-index.js';

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const FIXTURE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition[DesignTransferView]'),'2;1');
FILE_NAME('enum.ifc','2026-03-05T16:26:36+01:00',(''),(''),'ifc-lite','ifc-lite','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('3hDMyWaBD34QvUUlT4RWFp',$,'My Project',$,$,$,$,$,$);
#8=IFCWALL('2Z2BGIG3j5fRzbeoRb82Lt',$,'Wall',$,$,$,$,$,$);
#20=IFCPROPERTYENUMERATION('PEnum_Status',(IFCLABEL('NEW'),IFCLABEL('EXISTING'),IFCLABEL('DEMOLISH')),$);
#21=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#20);
#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);
#23=IFCPROPERTYSET('18KOgExr53LPlg5lwhO6kc',$,'Pset_WallCommon',$,(#21,#22));
#24=IFCRELDEFINESBYPROPERTIES('3RvuyBKU97PewBz7cjM$Si',$,$,$,(#8),#23);
ENDSEC;
END-ISO-10303-21;`;

async function setup(fixture = FIXTURE, viewAware = false) {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(fixture).buffer as ArrayBuffer);
  const view = new MutablePropertyView(null, 'test-model');
  // `viewAware` is the viewer's and headless SDK's wiring: the base reads member records with the session's edits applied.
  view.setOnDemandExtractor(viewAware
    ? (id, current = view, occurrenceId = id) => extractPropertiesOnDemand(store, id, current, occurrenceId)
    : (id: number) => extractPropertiesOnDemand(store, id));
  return { store, view };
}

const exportOf = (store: IfcDataStore, view: MutablePropertyView, extra?: Partial<StepExportOptions>) =>
  decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, ...extra }).content);

describe('an edited IfcPropertyEnumeratedValue stays enumerated', () => {
  it('parses the enum property', async () => {
    const { store } = await setup();
    const set = extractPropertiesOnDemand(store, 8).find(s => s.name === 'Pset_WallCommon');
    expect(set?.properties.find(p => p.name === 'Status')).toBeTruthy();
  });

  it('keeps the class and EnumerationReference when its value is edited', async () => {
    const { store, view } = await setup();
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    const out = exportOf(store, view);
    expect(out).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('EXISTING'\)\),#\d+\);/);
    expect(out).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Status'/);
    const ref = /IFCPROPERTYENUMERATEDVALUE\('Status',\$,\([^)]*\)\),#(\d+)\)/.exec(out)?.[1];
    expect(out).toMatch(new RegExp(`#${ref}=IFCPROPERTYENUMERATION\\('PEnum_Status'`));
  });

  it('preserves source bytes before an edit and writes the enumeration after it (#12931, #12552)', async () => {
    const { store, view } = await setup();
    const exporter = new StepExporter(store, view);
    const options = { schema: 'IFC4', applyMutations: true, preserveSource: 'prefer' } as const;
    expect(exporter.export(options).content).toEqual(new TextEncoder().encode(FIXTURE));

    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    const out = decode(exporter.export(options).content);
    const ref = /IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('EXISTING'\)\),#(\d+)\);/.exec(out)?.[1];
    expect(ref).toBeDefined();
    expect(out).toContain(`#${ref}=IFCPROPERTYENUMERATION('PEnum_Status',(IFCLABEL('NEW'),IFCLABEL('EXISTING'),IFCLABEL('DEMOLISH')),$);`);
  });

  it('keeps the enum intact when a sibling is edited', async () => {
    const { store, view } = await setup();
    view.setProperty(8, 'Pset_WallCommon', 'Note', 'edited', PropertyValueType.Text);
    const out = exportOf(store, view);
    expect(out).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('NEW'\)\),#\d+\);/);
    expect(out).toMatch(/IFCPROPERTYSINGLEVALUE\('Note',\$,IFCTEXT\('edited'\),\$\);|IFCPROPERTYSINGLEVALUE\('Note',\$,IFCLABEL\('edited'\),\$\);/);
  });

  it('writes a value outside the enumeration as a single value, never an out-of-set enumerated one', async () => {
    const { store, view } = await setup();
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'ABANDONED', PropertyValueType.String);
    const out = exportOf(store, view);
    expect(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
    expect(out).toMatch(/IFCPROPERTYSINGLEVALUE\('Status',\$,IFCLABEL\('ABANDONED'\),\$\);/);
  });

  it('writes a single value when the same session removed that value from the enumeration', async () => {
    const { store, view } = await setup();
    // #20 allows NEW, EXISTING and DEMOLISH in the source; the session narrows it to NEW and DEMOLISH, then picks EXISTING.
    view.setPositionalAttribute(20, 1, [{ typed: { type: 'IfcLabel', value: 'NEW' } }, { typed: { type: 'IfcLabel', value: 'DEMOLISH' } }] as never);
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    const out = exportOf(store, view);
    expect(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
    expect(out).toMatch(/IFCPROPERTYSINGLEVALUE\('Status',\$,IFCLABEL\('EXISTING'\),\$\);/);
  });

  it('writes the joined display form of several members as several members', async () => {
    const { store, view } = await setup();
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'NEW, DEMOLISH', PropertyValueType.String);
    const out = exportOf(store, view);
    expect(out).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('NEW'\),IFCLABEL\('DEMOLISH'\)\),#\d+\);/);
  });

  it('writes a single value when the same session pointed the member at another enumeration', async () => {
    const other = FIXTURE.replace('#22=', "#26=IFCPROPERTYENUMERATION('PEnum_Other',(IFCLABEL('EXISTING')),$);\n#22=");
    const { store, view } = await setup(other);
    view.setPositionalAttribute(21, 3, '#26');
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    const out = exportOf(store, view);
    expect(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
    expect(out).toMatch(/IFCPROPERTYSINGLEVALUE\('Status',\$,IFCLABEL\('EXISTING'\),\$\);/);
  });

  it('writes a single value when the session retyped the member itself to a single value', async () => {
    const { store, view } = await setup();
    view.setEntityType(21, 'IfcPropertySingleValue');
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    const out = exportOf(store, view);
    expect(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
    expect(out).toMatch(/IFCPROPERTYSINGLEVALUE\('Status',\$,IFCLABEL\('EXISTING'\),\$\);/);
  });

  it('keeps an allowed value of 65 short segments enumerated: the split has no segment cap', async () => {
    const names = Array.from({ length: 65 }, (_, i) => `m${i}`);
    const members = names.map((name) => `IFCLABEL('${name}')`).join(',');
    const value = names.join(', ');
    const { store, view } = await setup(FIXTURE.replace("(IFCLABEL('NEW'),IFCLABEL('EXISTING'),IFCLABEL('DEMOLISH'))", `(${members})`));
    view.setProperty(8, 'Pset_WallCommon', 'Status', value, PropertyValueType.String);
    const out = exportOf(store, view);
    expect(out).toContain(`IFCPROPERTYENUMERATEDVALUE('Status',$,(${members}),`);
  });

  describe('a value the enumeration cannot name unambiguously is a single value', () => {
    const withMembers = (members: string) => FIXTURE.replace("(IFCLABEL('NEW'),IFCLABEL('EXISTING'),IFCLABEL('DEMOLISH'))", `(${members})`);
    const edited = async (members: string, value: string) => {
      const { store, view } = await setup(withMembers(members));
      view.setProperty(8, 'Pset_WallCommon', 'Status', value, PropertyValueType.String);
      return exportOf(store, view);
    };

    it('when two members of the enumeration spell the value with different wrappers', async () => {
      const out = await edited("IFCLABEL('ON'),IFCTEXT('ON')", 'ON');
      expect(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
      expect(out).toMatch(/IFCPROPERTYSINGLEVALUE\('Status',\$,IFCLABEL\('ON'\),\$\);/);
    });

    it('when the value is one member or two (A, B over A, B and A, B)', async () => {
      const out = await edited("IFCLABEL('A'),IFCLABEL('B'),IFCLABEL('A, B')", 'A, B');
      expect(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
      expect(out).toMatch(/IFCPROPERTYSINGLEVALUE\('Status',\$,IFCLABEL\('A, B'\),\$\);/);
    });

    it('but a member containing the separator still splits the one way it can', async () => {
      expect(await edited("IFCLABEL('A'),IFCLABEL('B, C')", 'A, B, C')).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('A'\),IFCLABEL\('B, C'\)\),#\d+\);/);
      expect(await edited("IFCLABEL('A, B'),IFCLABEL('C')", 'A, B')).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('A, B'\)\),#\d+\);/);
    });
  });

  it('snapshots the retype map once per set, not once per edited enumerated property', async () => {
    const two = FIXTURE
      .replace("#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);",
        "#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);\n#25=IFCPROPERTYENUMERATEDVALUE('Phase',$,(IFCLABEL('NEW')),#20);")
      .replace('(#21,#22)', '(#21,#22,#25)');
    const calls = async (fixture: string, edits: string[]) => {
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(fixture).buffer as ArrayBuffer);
      const view = new MutablePropertyView(null, 'test-model');
      view.setOnDemandExtractor((id: number) => extractPropertiesOnDemand(store, id));
      for (const name of edits) view.setProperty(8, 'Pset_WallCommon', name, 'EXISTING', PropertyValueType.String);
      let n = 0;
      const original = view.getTypeMutations.bind(view);
      view.getTypeMutations = () => { n++; return original(); };
      exportOf(store, view);
      return n;
    };
    const withoutEnum = await calls(two, ['Note']);
    const oneEnum = await calls(two, ['Status']);
    const twoEnums = await calls(two, ['Status', 'Phase']);
    expect(oneEnum).toBe(withoutEnum + 1);
    expect(twoEnums).toBe(oneEnum);
  });
});

describe('the limits of an enumerated edit (#12552 review)', () => {
  const edited = async (members: string, value: string, valueType = PropertyValueType.String) => {
    const { store, view } = await setup(FIXTURE.replace("(IFCLABEL('NEW'),IFCLABEL('EXISTING'),IFCLABEL('DEMOLISH'))", `(${members})`));
    view.setProperty(8, 'Pset_WallCommon', 'Status', value, valueType);
    return exportOf(store, view);
  };

  it('splits a value of exactly 4096 characters and writes a longer one as a single value', async () => {
    const at = 'x'.repeat(4096);
    const atOut = await edited(`IFCTEXT('${at}'),IFCTEXT('other')`, at, PropertyValueType.Text);
    expect(atOut).toContain(`IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCTEXT('${at}')),`);
    expect(atOut).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Status'/);
    const over = 'x'.repeat(4097);
    const overOut = await edited(`IFCTEXT('${over}'),IFCTEXT('other')`, over, PropertyValueType.Text);
    expect(overOut).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
    expect(overOut).toContain(`IFCPROPERTYSINGLEVALUE('Status',$,IFCTEXT('${over}'),$);`);
  });

  it('keeps a long allowed value of many short segments enumerated', async () => {
    const value = `${'x, '.repeat(1364)}x`; // 1365 segments, 4093 characters
    const out = await edited(`IFCTEXT('${value}'),IFCTEXT('other')`, value, PropertyValueType.Text);
    expect(out).toContain(`IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCTEXT('${value}')),`);
    expect(out).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Status'/);
  });

  it('keeps an edited date, time or duration enumerated: these wrappers hold strings too', async () => {
    const dateOut = await edited("IFCDATE('2026-12-04'),IFCDATE('2026-12-05')", '2026-12-05');
    expect(dateOut).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCDATE\('2026-12-05'\)\),#\d+\);/);
    expect(dateOut).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Status'/);

    const durationOut = await edited("IFCDURATION('P1D'),IFCDURATION('P2D')", 'P2D');
    expect(durationOut).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCDURATION\('P2D'\)\),#\d+\);/);
    expect(durationOut).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Status'/);

    const timeOut = await edited("IFCTIME('08:00:00'),IFCDATETIME('2026-12-04T08:00:00')", '08:00:00');
    expect(timeOut).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCTIME\('08:00:00'\)\),#\d+\);/);
    expect(timeOut).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Status'/);

    const dateTimeOut = await edited("IFCTIME('08:00:00'),IFCDATETIME('2026-12-04T08:00:00')", '2026-12-04T08:00:00');
    expect(dateTimeOut).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCDATETIME\('2026-12-04T08:00:00'\)\),#\d+\);/);
    expect(dateTimeOut).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Status'/);
  });

  it('keeps an edited descriptive measure enumerated: IfcDescriptiveMeasure is a STRING', async () => {
    const out = await edited("IFCDESCRIPTIVEMEASURE('NARROW'),IFCDESCRIPTIVEMEASURE('WIDE')", 'WIDE');
    expect(out).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCDESCRIPTIVEMEASURE\('WIDE'\)\),#\d+\);/);
  });

  describe('an ambiguous string makes only itself a single value', () => {
    const members = "IFCLABEL('NEW'),IFCLABEL('ON'),IFCTEXT('ON'),IFCLABEL('OFF')";
    it('a value naming an unambiguous member keeps the enumeration', async () => {
      const out = await edited(members, 'OFF');
      expect(out).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('OFF'\)\),#\d+\);/);
    });
    it('the ambiguous string itself, and a display form that contains it, stay single values', async () => {
      for (const value of ['ON', 'NEW, ON']) {
        const out = await edited(members, value);
        expect(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
        expect(out).toMatch(new RegExp(`IFCPROPERTYSINGLEVALUE\\('Status',\\$,IFCLABEL\\('${value}'\\),\\$\\);`));
      }
    });
  });

  function generatorContext(store: IfcDataStore, view: MutablePropertyView): PropertySetContext {
    let nextId = 100;
    return {
      dataStore: store,
      entityExtractor: null,
      mutationView: view,
      isReadableSourceRef: createSourceRefReader(store.source),
      allocateExpressId: () => nextId++,
      ownerHistory: { fallbackRef: null, byEntity: new Map() },
      applySourceLineMutations: (_id, text, type) => ({ text, type, attributed: false, retyped: false, positional: false, unreadable: false }),
    };
  }

  it('copies a renamed enumeration only when the source member is eligible for reuse', async () => {
    const { store, view } = await setup();
    const effective = getEffectiveEntityIndex(store, view, true);
    const sets = [{ name: 'Info', globalId: '', properties: [
      { name: 'State', value: 'NEW', type: PropertyValueType.String },
    ] }];
    const sources = new Map([['Info', new Map([['State', [{ id: 21, name: 'Status' }]]])]]);
    const generate = (allowed: boolean) => generatePropertySetEntities(
      generatorContext(store, view), 8, sets, () => true, effective, undefined,
      () => '0000000000000000000000', sources, id => allowed && id === 21,
    ).lines.join('\n');
    expect(generate(true)).toContain("IFCPROPERTYENUMERATEDVALUE('State',$,(IFCLABEL('NEW')),#20)");
    expect(generate(false)).toContain("IFCPROPERTYSINGLEVALUE('State',$,IFCLABEL('NEW'),$)");
  });

  it('keeps the positional parameter order of generatePropertySetEntities (sourceUnits, keptGlobalId, sourceText, then sourceEnums)', async () => {
    const { store, view } = await setup();
    const ctx = generatorContext(store, view);
    const effective = getEffectiveEntityIndex(store, view, true);
    const psets = [{
      name: 'Pset_WallCommon',
      globalId: '18KOgExr53LPlg5lwhO6kc',
      properties: [
        { name: 'Mass', value: 12.5, type: PropertyValueType.Real },
        { name: 'Status', value: 'EXISTING', type: PropertyValueType.String },
      ],
    }];
    const sourceUnits = new Map([['Pset_WallCommon', new Map([['Mass', [99]]])]]);
    const sourceText = new Map([['Pset_WallCommon', { description: "'Wall desc'" }]]);
    const sourceEnums = new Map([['Pset_WallCommon', new Map([['Status', { ref: 20, tokens: new Map([['EXISTING', "IFCLABEL('EXISTING')"]]) }]])]]);
    const canRef = (id: number) => id === 99 || id === 20;

    const fresh = () => '0000000000000000000000';
    // The 12-argument call main makes (sourceEnums omitted): sourceUnits (10th) and sourceText (12th) must stay in their slots.
    const withoutEnums = generatePropertySetEntities(
      ctx, 8, psets, () => true, effective, undefined, fresh, undefined, canRef, sourceUnits, undefined, sourceText,
    ).lines.join('\n');
    expect(withoutEnums).toContain("IFCPROPERTYSINGLEVALUE('Mass',$,IFCREAL(12.5),#99);");
    expect(withoutEnums).toMatch(/IFCPROPERTYSET\('[^']+',\$,'Pset_WallCommon','Wall desc',\(/);
    expect(withoutEnums).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('EXISTING'),$);");

    // With sourceEnums appended at the end: keeps unit, description, and enumeration together.
    const withEnums = generatePropertySetEntities(
      ctx, 8, psets, () => true, effective, undefined, fresh, undefined, canRef, sourceUnits, undefined, sourceText, sourceEnums,
    ).lines.join('\n');
    expect(withEnums).toContain("IFCPROPERTYSINGLEVALUE('Mass',$,IFCREAL(12.5),#99);");
    expect(withEnums).toMatch(/IFCPROPERTYSET\('[^']+',\$,'Pset_WallCommon','Wall desc',\(/);
    expect(withEnums).toContain("IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('EXISTING')),#20);");
  });

  it('preserves an explicitly supplied unit unless the source enumeration carries that same unit', async () => {
    const withUnits = (enumUnit: string) => FIXTURE
      .replace("#1=IFCPROJECT('3hDMyWaBD34QvUUlT4RWFp',$,'My Project',$,$,$,$,$,$);",
        "#1=IFCPROJECT('3hDMyWaBD34QvUUlT4RWFp',$,'My Project',$,$,$,$,$,#5);\n#5=IFCUNITASSIGNMENT((#6,#7));\n#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#7=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);")
      .replace("#20=IFCPROPERTYENUMERATION('PEnum_Status',(IFCLABEL('NEW'),IFCLABEL('EXISTING'),IFCLABEL('DEMOLISH')),$);",
        `#20=IFCPROPERTYENUMERATION('PEnum_Status',(IFCLABEL('100'),IFCLABEL('200')),${enumUnit});`);

    // Source enumeration has Unit=$: explicit METRE must route to single value so #6 is written.
    const noEnumUnit = await setup(withUnits('$'));
    noEnumUnit.view.setProperty(8, 'Pset_WallCommon', 'Status', '100', PropertyValueType.String, 'METRE');
    const outNoUnit = exportOf(noEnumUnit.store, noEnumUnit.view);
    expect(outNoUnit).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
    expect(outNoUnit).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('100'),#6);");

    // Source enumeration carries a different unit (#7 mm): explicit METRE must write #6 via single value.
    const otherEnumUnit = await setup(withUnits('#7'));
    otherEnumUnit.view.setProperty(8, 'Pset_WallCommon', 'Status', '100', PropertyValueType.String, 'METRE');
    const outOtherUnit = exportOf(otherEnumUnit.store, otherEnumUnit.view);
    expect(outOtherUnit).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
    expect(outOtherUnit).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('100'),#6);");

    // Source enumeration already carries the requested unit (#6): stays enumerated.
    const sameEnumUnit = await setup(withUnits('#6'));
    sameEnumUnit.view.setProperty(8, 'Pset_WallCommon', 'Status', '100', PropertyValueType.String, 'METRE');
    const outSameUnit = exportOf(sameEnumUnit.store, sameEnumUnit.view);
    expect(outSameUnit).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('100'\)\),#20\);/);
    expect(outSameUnit).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Status'/);

    // Value-only edit (no explicit unit) stays enumerated even when the enumeration has Unit=$.
    const valueOnly = await setup(withUnits('$'));
    valueOnly.view.setProperty(8, 'Pset_WallCommon', 'Status', '100', PropertyValueType.String);
    expect(exportOf(valueOnly.store, valueOnly.view)).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('100'\)\),#20\);/);
  });

  it('honours explicitly declared valueType and dataType instead of silently forcing the enumeration wrapper', async () => {
    // Incompatible named valueType (Text / Identifier) on an IFCLABEL enumeration routes to single value.
    const textEdit = await setup();
    textEdit.view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.Text);
    const outText = exportOf(textEdit.store, textEdit.view);
    expect(outText).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
    expect(outText).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCTEXT('EXISTING'),$);");

    const idEdit = await setup();
    idEdit.view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.Identifier);
    expect(exportOf(idEdit.store, idEdit.view)).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCIDENTIFIER('EXISTING'),$);");

    // Non-string valueType (Real) on a string enumeration routes to single value.
    const realEdit = await setup(FIXTURE.replace("(IFCLABEL('NEW'),IFCLABEL('EXISTING'),IFCLABEL('DEMOLISH'))", "(IFCLABEL('100'),IFCLABEL('200'))"));
    realEdit.view.setProperty(8, 'Pset_WallCommon', 'Status', '100', PropertyValueType.Real);
    expect(exportOf(realEdit.store, realEdit.view)).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCREAL(100.),$);");

    // Explicit incompatible dataType (IfcText) on an IFCLABEL enumeration routes to single value.
    const dtEdit = await setup();
    dtEdit.view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String, undefined, false, 'IfcText');
    const outDt = exportOf(dtEdit.store, dtEdit.view);
    expect(outDt).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
    expect(outDt).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCTEXT('EXISTING'),$);");

    // Conflicting named valueType (Label) + explicit dataType (IfcText) falls through to single IFCTEXT, while matching Label + IfcLabel stays enumerated.
    const conflictEdit = await setup();
    conflictEdit.view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.Label, undefined, false, 'IfcText');
    const outConflict = exportOf(conflictEdit.store, conflictEdit.view);
    expect(outConflict).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
    expect(outConflict).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCTEXT('EXISTING'),$);");

    const labelDtMatch = await setup();
    labelDtMatch.view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.Label, undefined, false, 'IfcLabel');
    expect(exportOf(labelDtMatch.store, labelDtMatch.view)).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('EXISTING'\)\),#20\);/);

    // Matching named valueType (Label on IFCLABEL, Text on IFCTEXT) and matching dataType stay enumerated.
    const labelMatch = await setup();
    labelMatch.view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.Label);
    expect(exportOf(labelMatch.store, labelMatch.view)).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('EXISTING'\)\),#20\);/);

    const textMatch = await setup(FIXTURE.replace("(IFCLABEL('NEW'),IFCLABEL('EXISTING'),IFCLABEL('DEMOLISH'))", "(IFCTEXT('NEW'),IFCTEXT('EXISTING'))"));
    textMatch.view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.Text);
    expect(exportOf(textMatch.store, textMatch.view)).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCTEXT\('EXISTING'\)\),#20\);/);
  });
});

describe('which source member an edited name reuses the enumeration of (#12585 review)', () => {
  it('reuses no enumeration for a name two source members share', async () => {
    // Two `Status` members on distinct enumerations: one name-based edit reaches both rows, and neither may carry the other's reference.
    const repeated = FIXTURE
      .replace('#22=', "#26=IFCPROPERTYENUMERATION('PEnum_Other',(IFCLABEL('EXISTING'),IFCLABEL('GONE')),$);\n#27=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('GONE')),#26);\n#22=")
      .replace('(#21,#22)', '(#21,#22,#27)');
    const { store, view } = await setup(repeated);
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    const out = exportOf(store, view);
    expect(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('EXISTING'\)\),#20\);/);
    expect(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('EXISTING'\)\),#26\);/);
    expect(out).toMatch(/IFCPROPERTYSINGLEVALUE\('Status',\$,IFCLABEL\('EXISTING'\),\$\);/);
  });

  const renames = [
    ['by attribute name', (view: MutablePropertyView) => view.setAttribute(21, 'Name', 'Phase')],
    ['by position', (view: MutablePropertyView) => view.setPositionalAttribute(21, 0, 'Phase')],
  ] as const;
  const renameCases = renames.flatMap(([how, rename]) => [false, true].map((viewAware) => [how, viewAware, rename] as const));

  it.each(renameCases)('gives a property added under a renamed member\'s old name no enumeration, and keeps the member (%s, view-aware base: %s)', async (_how, viewAware, rename) => {
    const { store, view } = await setup(FIXTURE, viewAware);
    rename(view);
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    const out = exportOf(store, view);
    expect(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
    const status = /#(\d+)=IFCPROPERTYSINGLEVALUE\('Status',\$,IFCLABEL\('EXISTING'\),\$\);/.exec(out)?.[1];
    expect(status).toBeDefined();
    // The renamed member keeps its value and enumeration under its new name (#12585 review).
    expect(out).toContain("#21=IFCPROPERTYENUMERATEDVALUE('Phase',$,(IFCLABEL('NEW')),#20);");
    expect(out).toMatch(new RegExp(`IFCPROPERTYSET\\('[^']+',\\$,'Pset_WallCommon',\\$,\\(#21,#22,#${status}\\)\\);`));
  });

  it.each(renameCases)('keeps the enumeration of a renamed member edited under its new name (%s, view-aware base: %s)', async (_how, viewAware, rename) => {
    const { store, view } = await setup(FIXTURE, viewAware);
    rename(view);
    view.setProperty(8, 'Pset_WallCommon', 'Phase', 'EXISTING', PropertyValueType.String);
    const out = exportOf(store, view);
    const phase = /#(\d+)=IFCPROPERTYENUMERATEDVALUE\('Phase',\$,\(IFCLABEL\('EXISTING'\)\),#20\);/.exec(out)?.[1];
    expect(phase).toBeDefined();
    expect(out).not.toMatch(/IFCPROPERTY\w+\('Status'/);
    // The edit replaces the member, so its source line is not left behind unreferenced.
    expect(out).not.toMatch(/^#21=/m);
    expect(out).toMatch(new RegExp(`IFCPROPERTYSET\\('[^']+',\\$,'Pset_WallCommon',\\$,\\(#${phase},#22\\)\\);`));
  });

  it.each([false, true])('renames a member whose sibling the session deleted (view-aware base: %s)', async (viewAware) => {
    const { store, view } = await setup(FIXTURE, viewAware);
    view.deleteEntity(22);
    view.setAttribute(21, 'Name', 'Phase');
    view.setProperty(8, 'Pset_WallCommon', 'Phase', 'EXISTING', PropertyValueType.String);
    const out = exportOf(store, view);
    expect(out).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Phase',\$,\(IFCLABEL\('EXISTING'\)\),#20\);/);
    expect(out).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Phase'/);
  });

  it.each([false, true])('keeps an unnamed member renamed onto a deleted sibling\'s name (view-aware base: %s)', async (viewAware) => {
    const unnamed = FIXTURE.replace("#22=IFCPROPERTYSINGLEVALUE('Note'", "#25=IFCPROPERTYSINGLEVALUE('',$,IFCLABEL('kept'),$);\n#22=IFCPROPERTYSINGLEVALUE('Note'")
      .replace('(#21,#22)', '(#21,#25,#22)');
    const { store, view } = await setup(unnamed, viewAware);
    view.setAttribute(25, 'Name', 'Note');
    view.deleteEntity(22);
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    const out = exportOf(store, view);
    // The rows follow the members by id: #25 stays, under its new name, and only the deleted #22 leaves.
    expect(out).toMatch(/IFCPROPERTYSET\('[^']+',\$,'Pset_WallCommon',\$,\(#\d+,#25\)\);/);
    expect(out).toMatch(/^#25=IFCPROPERTYSINGLEVALUE\('Note',\$,IFCLABEL\('kept'\),\$\);/m);
    expect(out).not.toMatch(/^#22=/m);
  });

  // A rebuilt set reads each member and its membership as the export writes them, as the viewer's own base does.
  const measured = FIXTURE.replace("#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);",
    "#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);\n#25=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(1.),$);\n#26=IFCPROPERTYSINGLEVALUE('Loose',$,IFCLABEL('attached'),$);")
    .replace('(#21,#22)', '(#21,#22,#25)');

  it.each([false, true])('keeps a member\'s edited data type once a sibling rename rebuilds the set (view-aware base: %s)', async (viewAware) => {
    const { store, view } = await setup(measured, viewAware);
    view.setPositionalAttribute(25, 2, { typed: { type: 'IFCAREAMEASURE', value: 1 } });
    view.setAttribute(22, 'Name', 'Remark');
    view.setProperty(8, 'Pset_WallCommon', 'Width', 2, PropertyValueType.Real);
    expect(exportOf(store, view)).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCAREAMEASURE\(2\.\),\$\);/);
  });

  it.each([false, true])('keeps a member the session attached to the set: the attachment alone rebuilds it (view-aware base: %s)', async (viewAware) => {
    const { store, view } = await setup(measured, viewAware);
    view.setPositionalAttribute(23, 4, ['#21', '#22', '#25', '#26']);
    // An edit is what regenerates the set; it leaves every member's record alone, so only the HasProperties edit rebuilds the rows.
    view.setProperty(8, 'Pset_WallCommon', 'Note', 'changed', PropertyValueType.String);
    const out = exportOf(store, view);
    const match = out.match(/IFCPROPERTYSET\('[^']+',\$,'Pset_WallCommon',\$,\(#21,#(\d+),#25,#26\)\);/);
    expect(match).not.toBeNull();
    expect(out).toContain(`#${match![1]}=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('changed'),$);`);
    expect(out).toContain(`#26=IFCPROPERTYSINGLEVALUE('Loose',$,IFCLABEL('attached'),$);`);
  });

  it.each([false, true])('keeps a member the session attached to the set alongside a sibling rename (view-aware base: %s)', async (viewAware) => {
    const { store, view } = await setup(measured, viewAware);
    view.setPositionalAttribute(23, 4, ['#21', '#22', '#25', '#26']);
    view.setAttribute(22, 'Name', 'Remark');
    view.setProperty(8, 'Pset_WallCommon', 'Width', 2, PropertyValueType.Real);
    const out = exportOf(store, view);
    const match = out.match(/IFCPROPERTYSET\('[^']+',\$,'Pset_WallCommon',\$,\(#21,#22,#(\d+),#26\)\);/);
    expect(match).not.toBeNull();
    expect(out).toContain(`#${match![1]}=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(2.),$);`);
    expect(out).toContain(`#26=IFCPROPERTYSINGLEVALUE('Loose',$,IFCLABEL('attached'),$);`);
  });

  it.each([false, true])('exports a hidden host whose renamed member carries an unwritable edit, writing none of it (view-aware base: %s)', async (viewAware) => {
    const { store, view } = await setup(FIXTURE, viewAware);
    view.setAttribute(21, 'Name', 'Phase');
    view.setPositionalAttribute(21, 2, { typed: { type: 'IFC;BAD', value: 1 } });
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    const out = decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, visibleOnly: true, hiddenEntityIds: new Set([8]) }).content);
    expect(out).not.toMatch(/Pset_WallCommon|^#21=/m);
  });

  const unwritable = (view: MutablePropertyView, rename = true) => {
    if (rename) view.setAttribute(21, 'Name', 'Phase');
    view.setPositionalAttribute(21, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  };

  it.each([false, true])('writes a properties-only export of a set whose renamed member carries an unwritable edit (view-aware base: %s)', async (viewAware) => {
    const { store, view } = await setup(FIXTURE, viewAware);
    unwritable(view);
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    // The member is not written here, so its edit has nowhere to fail; the set keeps it under its new name.
    const out = decode(new StepExporter(store, view).exportPropertiesOnly({ schema: 'IFC4', applyMutations: true }).content);
    expect(out).toMatch(/IFCPROPERTYSET\('[^']+',\$,'Pset_WallCommon',\$,\(#21,#22,#\d+\)\);/);
  });

  it.each([false, true])('deletes a set, or a member, that carries an unwritable edit (view-aware base: %s)', async (viewAware) => {
    const { store, view } = await setup(FIXTURE, viewAware);
    unwritable(view, false);
    view.deletePropertySet(8, 'Pset_WallCommon');
    expect(() => exportOf(store, view)).not.toThrow();
    const again = await setup(FIXTURE, viewAware);
    unwritable(again.view, false);
    again.view.deleteProperty(8, 'Pset_WallCommon', 'Status');
    expect(exportOf(again.store, again.view)).not.toMatch(/IFCPROPERTYENUMERATEDVALUE/);
  });

  it.each([false, true])('deletes or hides a property set whose HasProperties carries a refused edit, and preserves data with a warning when regenerated (#12585, #15350, view-aware base: %s)', async (viewAware) => {
    const deleted = await setup(FIXTURE, viewAware);
    deleted.view.setPositionalAttribute(23, 4, { typed: { type: 'IFC;BAD', value: 1 } });
    deleted.view.deletePropertySet(8, 'Pset_WallCommon');
    const deletedRes = new StepExporter(deleted.store, deleted.view).export({ schema: 'IFC4', applyMutations: true });
    const deletedOut = decode(deletedRes.content);
    expect(deletedOut).not.toMatch(/Pset_WallCommon|^#(?:21|22|23)=/m);
    expect(deletedRes.stats.warnings).toEqual([]);

    const hidden = await setup(FIXTURE, viewAware);
    hidden.view.setPositionalAttribute(23, 4, { typed: { type: 'IFC;BAD', value: 1 } });
    hidden.view.setProperty(8, 'Pset_WallCommon', 'Note', 'changed', PropertyValueType.String);
    const hiddenRes = new StepExporter(hidden.store, hidden.view).export({ schema: 'IFC4', applyMutations: true, visibleOnly: true, hiddenEntityIds: new Set([8]) });
    const hiddenOut = decode(hiddenRes.content);
    expect(hiddenOut).not.toMatch(/Pset_WallCommon|^#(?:21|23)=/m);
    expect(hiddenRes.stats.warnings).toEqual([]);

    const regenerated = await setup(FIXTURE, viewAware);
    regenerated.view.setPositionalAttribute(23, 4, { typed: { type: 'IFC;BAD', value: 1 } });
    regenerated.view.setProperty(8, 'Pset_WallCommon', 'Note', 'changed', PropertyValueType.String);
    const fullRes = new StepExporter(regenerated.store, regenerated.view).export({ schema: 'IFC4', applyMutations: true });
    const fullOut = decode(fullRes.content);
    expect(fullOut).toContain("IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('changed'),$)");
    expect(fullOut).toContain('#21=IFCPROPERTYENUMERATEDVALUE');
    expect(fullRes.stats.warnings).toContain('entity #23: attribute HasProperties not written - expected a STEP reference list');
    const deltaRes = new StepExporter(regenerated.store, regenerated.view).exportPropertiesOnly({ schema: 'IFC4', applyMutations: true });
    const deltaOut = decode(deltaRes.content);
    expect(deltaOut).toContain("IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('changed'),$)");
    expect(deltaRes.stats.warnings).toContain('entity #23: attribute HasProperties not written - expected a STEP reference list');
  });

  it.each([false, true])('fails when a renamed member with an unwritable edit is replaced under its new name (#12585, view-aware base: %s)', async (viewAware) => {
    const { store, view } = await setup(FIXTURE, viewAware);
    unwritable(view);
    view.setProperty(8, 'Pset_WallCommon', 'Phase', 'EXISTING', PropertyValueType.String);
    expect(() => exportOf(store, view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');
    expect(() => new StepExporter(store, view).exportPropertiesOnly({ schema: 'IFC4', applyMutations: true }))
      .toThrow('Cannot write "IFC;BAD" as a STEP type name');

    const hidden = await setup(FIXTURE, viewAware);
    unwritable(hidden.view);
    hidden.view.setProperty(8, 'Pset_WallCommon', 'Phase', 'EXISTING', PropertyValueType.String);
    const hiddenOut = decode(new StepExporter(hidden.store, hidden.view).export({ schema: 'IFC4', applyMutations: true, visibleOnly: true, hiddenEntityIds: new Set([8]) }).content);
    expect(hiddenOut).not.toMatch(/Pset_WallCommon|^#21=/m);

    const deleted = await setup(FIXTURE, viewAware);
    unwritable(deleted.view);
    if (viewAware) {
      deleted.view.deleteProperty(8, 'Pset_WallCommon', 'Phase');
    } else {
      deleted.view.deleteEntity(21);
      deleted.view.setProperty(8, 'Pset_WallCommon', 'Note', 'changed', PropertyValueType.String);
    }
    expect(exportOf(deleted.store, deleted.view)).not.toMatch(/IFCPROPERTYENUMERATEDVALUE/);
  });

  it.each([false, true])('fails when an unrenamed member or unwritable Name slot is withheld during regeneration (#12585, view-aware base: %s)', async (viewAware) => {
    const unrenamed = await setup(FIXTURE, viewAware);
    unwritable(unrenamed.view, false);
    unrenamed.view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    expect(() => exportOf(unrenamed.store, unrenamed.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

    const badName = await setup(FIXTURE, viewAware);
    badName.view.setPositionalAttribute(21, 0, { typed: { type: 'IFC;BAD', value: 'Phase' } });
    badName.view.setProperty(8, 'Pset_WallCommon', 'Note', 'changed', PropertyValueType.String);
    const badNameRes = new StepExporter(badName.store, badName.view).export({ schema: 'IFC4', applyMutations: true });
    const badNameOut = decode(badNameRes.content);
    expect(badNameOut).toContain("IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('changed'),$)");
    expect(badNameOut).toContain("#21=IFCPROPERTYENUMERATEDVALUE('Status'");
    expect(badNameRes.stats.warnings).toContain('entity #21: attribute Name not written - expected a STEP text value');
  });

  it.each([false, true])('fails on a renamed member\'s unwritable edit rather than leaving the member out (view-aware base: %s)', async (viewAware) => {
    const { store, view } = await setup(FIXTURE, viewAware);
    view.setAttribute(21, 'Name', 'Phase');
    view.setPositionalAttribute(21, 2, { typed: { type: 'IFC;BAD', value: 1 } });
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    expect(() => exportOf(store, view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  });

  it.each(['created-first', 'source-first'] as const)('keeps row-aligned source member identity when a created set shares names (%s)', async (order) => {
    const { store, view } = await setup();
    new StoreEditor(store, view);
    const createdProp = view.createEntity('IfcPropertySingleValue', ['X', null, { typed: { type: 'IFCLABEL', value: 'created' } }, null]).expressId;
    // Rename source enumerated member #21 to 'X' while leaving it unedited as a property, so both #21 and createdProp share name 'X'.
    view.setAttribute(21, 'Name', 'X');
    const refs = order === 'created-first' ? [`#${createdProp}`, '#21', '#22'] : ['#21', `#${createdProp}`, '#22'];
    const createdSet = view.createEntity('IfcPropertySet', ['0newSetGlobalId000001', null, 'Pset_New', null, refs]).expressId;
    view.createEntity('IfcRelDefinesByProperties', ['0newRelGlobalId000001', null, null, null, ['#8'], `#${createdSet}`]);
    view.setOnDemandExtractor((id: number) => id === 8
      ? [...extractPropertiesOnDemand(store, id), { name: 'Pset_New', globalId: '0newSetGlobalId000001', properties: [] }]
      : extractPropertiesOnDemand(store, id));
    view.setProperty(8, 'Pset_New', 'Added', 'extra', PropertyValueType.String);

    const out = exportOf(store, view);
    const psetMatch = /IFCPROPERTYSET\('[^']+',\$,'Pset_New',\$,\(([^)]+)\)\);/.exec(out);
    expect(psetMatch).not.toBeNull();
    const memberIds = psetMatch![1].match(/#(\d+)/g) ?? [];
    const memberLines = memberIds.map((ref) => new RegExp(`^${ref}=.*$`, 'm').exec(out)?.[0] ?? '');
    const createdAt = memberLines.findIndex((line) => /IFCPROPERTYSINGLEVALUE\('X',\$,IFCLABEL\('created'\),\$\)/.test(line));
    const enumAt = memberLines.indexOf("#21=IFCPROPERTYENUMERATEDVALUE('X',$,(IFCLABEL('NEW')),#20);");
    expect(createdAt).toBeGreaterThanOrEqual(0);
    expect(enumAt).toBeGreaterThanOrEqual(0);
    if (order === 'created-first') expect(createdAt).toBeLessThan(enumAt);
    else expect(enumAt).toBeLessThan(createdAt);
    expect(memberLines).toContain("#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);");
  });

  it('rebuilds reordered and newly attached complex members with first-index lookup and -1 fallback payloads', async () => {
    const complexFixture = FIXTURE
      .replace("#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);",
        "#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);\n#25=IFCPROPERTYSINGLEVALUE('Inner',$,IFCLABEL('nested'),$);\n#26=IFCCOMPLEXPROPERTY('GroupA',$,'Usage',(#25));\n#28=IFCCOMPLEXPROPERTY('GroupB',$,'UsageB',(#29));\n#29=IFCPROPERTYSINGLEVALUE('Late',$,IFCLABEL('late'),$);")
      .replace('(#21,#22)', '(#21,#26,#22,#26)');
    const { store, view } = await setup(complexFixture);
    let rebuiltBase: PropertySet[] | undefined;
    const origGetForEntity = view.getForEntity.bind(view);
    view.getForEntity = (id, getBase) => {
      const supplied = getBase?.(id);
      if (id === 8 && supplied) rebuiltBase = supplied;
      return origGetForEntity(id, getBase);
    };
    view.setPositionalAttribute(23, 4, ['#26', '#21', '#22', '#26', '#28']);
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    const out = exportOf(store, view);

    expect(out).toMatch(/IFCPROPERTYSET\('[^']+',\$,'Pset_WallCommon',\$,\(#26,#\d+,#22,#26,#28\)\);/);
    expect(out).toContain("#26=IFCCOMPLEXPROPERTY('GroupA',$,'Usage',(#25));");
    expect(out).toContain("#28=IFCCOMPLEXPROPERTY('GroupB',$,'UsageB',(#29));");

    const rebuiltProps = rebuiltBase?.find((set) => set.name === 'Pset_WallCommon')?.properties ?? [];
    const groupA = rebuiltProps.find((prop) => prop.name === 'GroupA');
    const groupB = rebuiltProps.find((prop) => prop.name === 'GroupB');
    expect(groupA?.structure).toBe('complex');
    expect(groupA && 'members' in groupA ? groupA.members : undefined).toEqual([
      expect.objectContaining({ name: 'Inner', value: 'nested' }),
    ]);
    expect(groupB?.structure).toBe('complex');
    expect(groupB?.value).toBe(COMPLEX_PROPERTY_BUDGET_MARKER);
    expect(groupB?.values).toEqual([COMPLEX_PROPERTY_BUDGET_MARKER]);
    expect(groupB && 'members' in groupB ? groupB.members : undefined).toEqual([
      expect.objectContaining({ name: COMPLEX_PROPERTY_BUDGET_MARKER, value: COMPLEX_PROPERTY_BUDGET_MARKER }),
    ]);
  });

  const onlyEmptySource = FIXTURE
    .replace("#21=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#20);\n#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);",
      "#21=IFCPROPERTYENUMERATEDVALUE('',$,(IFCLABEL('NEW')),#20);")
    .replace('(#21,#22)', '(#21)');

  const emptyEnumRenames = ([
    ['by attribute name', (view: MutablePropertyView) => view.setAttribute(21, 'Name', 'Status')],
    ['by position', (view: MutablePropertyView) => view.setPositionalAttribute(21, 0, 'Status')],
  ] as const).flatMap(([how, rename]) => [false, true].map((viewAware) => [how, viewAware, rename] as const));

  it.each(emptyEnumRenames)('keeps the enumeration when the source set held only empty-named members before renaming to Status (%s, view-aware base: %s)', async (_how, viewAware, rename) => {
    const { store, view } = await setup(onlyEmptySource, viewAware);
    rename(view);
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    const out = exportOf(store, view);
    expect(out).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Status'/);
    expect(out).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('EXISTING'\)\),#20\);/);
  });

  it.each([false, true])('keeps Status enumerated without leaking an unedited empty-named sibling renamed alongside it (view-aware base: %s)', async (viewAware) => {
    const twoEmpty = FIXTURE
      .replace("#21=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#20);",
        "#21=IFCPROPERTYENUMERATEDVALUE('',$,(IFCLABEL('NEW')),#20);")
      .replace("#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);",
        "#22=IFCPROPERTYSINGLEVALUE('',$,IFCLABEL('hello'),$);");
    const { store, view } = await setup(twoEmpty, viewAware);
    view.setAttribute(21, 'Name', 'Status');
    view.setAttribute(22, 'Name', 'Note');
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    const out = exportOf(store, view);
    expect(out).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Status'/);
    const status = /#(\d+)=IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('EXISTING'\)\),#20\);/.exec(out)?.[1];
    expect(status).toBeDefined();
    expect(out).toContain("#22=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('hello'),$);");
    expect(out).toMatch(new RegExp(`IFCPROPERTYSET\\('[^']+',\\$,'Pset_WallCommon',\\$,\\(#${status},#22\\)\\);`));
  });

  it.each([false, true])('removes a set whose only empty-named member was renamed and then deleted via deletePropertySet (view-aware base: %s)', async (viewAware) => {
    const { store, view } = await setup(onlyEmptySource, viewAware);
    view.setAttribute(21, 'Name', 'Status');
    view.deletePropertySet(8, 'Pset_WallCommon');
    const out = exportOf(store, view);
    expect(out).not.toContain('Pset_WallCommon');
    expect(out).not.toMatch(/^#(?:21|23|24)=/m);
  });

  it.each([false, true])('preserves deleted-set removal even when Status was edited after rename before deletePropertySet (view-aware base: %s)', async (viewAware) => {
    const { store, view } = await setup(onlyEmptySource, viewAware);
    view.setAttribute(21, 'Name', 'Status');
    view.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String);
    view.deletePropertySet(8, 'Pset_WallCommon');
    const out = exportOf(store, view);
    expect(out).not.toContain('Pset_WallCommon');
    expect(out).not.toMatch(/^#(?:21|23|24)=/m);
  });

  it('preserves resolved child values of a created IfcComplexProperty when rebuilding a created set under a view-aware base', async () => {
    const { store, view } = await setup(FIXTURE, true);
    new StoreEditor(store, view);
    const child = view.createEntity('IfcPropertySingleValue', ['V', null, { typed: { type: 'IFCLABEL', value: 'hello' } }, null]).expressId;
    const complex = view.createEntity('IfcComplexProperty', ['Complex', null, 'Usage', [`#${child}`]]).expressId;
    const added = view.createEntity('IfcPropertySingleValue', ['Added', null, { typed: { type: 'IFCLABEL', value: 'old' } }, null]).expressId;
    const createdSet = view.createEntity('IfcPropertySet', ['0createdComplexSet001', null, 'New', null, [`#${complex}`, `#${added}`]]).expressId;
    view.createEntity('IfcRelDefinesByProperties', ['0createdComplexRel001', null, null, null, ['#8'], `#${createdSet}`]);

    view.setProperty(8, 'New', 'Added', 'new', PropertyValueType.String);
    const out = exportOf(store, view);
    expect(out).not.toContain(COMPLEX_PROPERTY_BUDGET_MARKER);
    expect(out).toMatch(/IFCPROPERTYSINGLEVALUE\('Complex',\$,IFCLABEL\('V: hello'\),\$\);/);
    expect(out).toMatch(/IFCPROPERTYSINGLEVALUE\('Added',\$,IFCLABEL\('new'\),\$\);/);
  });

  it('shares one complex-property budget across all edited host rebuilds while keeping overlay resolution', async () => {
    const extraWalls = Array.from({ length: 9 }, (_, i) => {
      const id = 101 + i;
      return `#${id}=IFCWALL('2Z2BGIG3j5fRzbeoRb8${String(id)}',$,'Wall ${id}',$,$,$,$,$,$);`;
    }).join('\n');
    const multiWallSource = FIXTURE.replace(
      "#8=IFCWALL('2Z2BGIG3j5fRzbeoRb82Lt',$,'Wall',$,$,$,$,$,$);",
      `#8=IFCWALL('2Z2BGIG3j5fRzbeoRb82Lt',$,'Wall',$,$,$,$,$,$);\n${extraWalls}`,
    );
    const buildSharedCreatedComplex = async (hostIds: readonly number[]) => {
      const { store, view } = await setup(multiWallSource, true);
      new StoreEditor(store, view);
      const payload = 'a'.repeat(1000);
      const childIds = Array.from({ length: 50 }, (_, i) =>
        `#${view.createEntity('IfcPropertySingleValue', [`C${i}`, null, { typed: { type: 'IFCLABEL', value: payload } }, null]).expressId}`);
      const complex = view.createEntity('IfcComplexProperty', ['Complex', null, 'Usage', childIds]).expressId;
      const added = view.createEntity('IfcPropertySingleValue', ['Added', null, { typed: { type: 'IFCLABEL', value: 'old' } }, null]).expressId;
      const createdSet = view.createEntity('IfcPropertySet', ['0createdComplexBudget1', null, 'New', null, [`#${complex}`, `#${added}`]]).expressId;
      view.createEntity('IfcRelDefinesByProperties', ['0createdComplexRel002', null, null, null, hostIds.map((id) => `#${id}`), `#${createdSet}`]);
      for (const hostId of hostIds) {
        view.setProperty(hostId, 'New', 'Added', 'new', PropertyValueType.String);
      }
      return exportOf(store, view);
    };

    const singleOut = await buildSharedCreatedComplex([8]);
    expect(singleOut).not.toContain(COMPLEX_PROPERTY_BUDGET_MARKER);
    expect(singleOut).toContain(`IFCPROPERTYSINGLEVALUE('Complex',$,IFCLABEL('C0: ${'a'.repeat(1000)}`);

    const sharedOut = await buildSharedCreatedComplex([8, 101, 102, 103, 104, 105, 106, 107, 108, 109]);
    expect(sharedOut).toContain(`IFCPROPERTYSINGLEVALUE('Complex',$,IFCLABEL('C0: ${'a'.repeat(1000)}`);
    expect(sharedOut).toContain(COMPLEX_PROPERTY_BUDGET_MARKER);
  });

  it('retains deferred unwritable errors when conflicting source sets share a name, while keeping deleted and hidden-host exemptions', async () => {
    const duplicateNamed = FIXTURE
      .replace("#24=IFCRELDEFINESBYPROPERTIES('3RvuyBKU97PewBz7cjM$Si',$,$,$,(#8),#23);",
        "#24=IFCRELDEFINESBYPROPERTIES('3RvuyBKU97PewBz7cjM$Si',$,$,$,(#8),#23);\n#25=IFCPROPERTYSINGLEVALUE('Extra',$,IFCLABEL('other'),$);\n#26=IFCPROPERTYSET('28KOgExr53LPlg5lwhO6kd',$,'Pset_WallCommon',$,(#25));\n#27=IFCRELDEFINESBYPROPERTIES('4RvuyBKU97PewBz7cjM$Sj',$,$,$,(#8),#26);");

    const emittedEdit = await setup(duplicateNamed);
    emittedEdit.view.setPositionalAttribute(23, 4, { typed: { type: 'IFC;BAD', value: 1 } } as never);
    emittedEdit.view.setProperty(8, 'Pset_WallCommon', 'Note', 'changed', PropertyValueType.String);
    const emittedRes = new StepExporter(emittedEdit.store, emittedEdit.view).export({ schema: 'IFC4', applyMutations: true });
    const emittedOut = decode(emittedRes.content);
    expect(emittedOut).toContain("IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('changed'),$)");
    expect(emittedRes.stats.warnings).toContain('entity #23: attribute HasProperties not written - expected a STEP reference list');

    const deletedSet = await setup(duplicateNamed);
    deletedSet.view.setPositionalAttribute(23, 4, { typed: { type: 'IFC;BAD', value: 1 } } as never);
    deletedSet.view.deletePropertySet(8, 'Pset_WallCommon');
    const deletedSetRes = new StepExporter(deletedSet.store, deletedSet.view).export({ schema: 'IFC4', applyMutations: true });
    const deletedOut = decode(deletedSetRes.content);
    expect(deletedOut).not.toContain('Pset_WallCommon');
    expect(deletedOut).not.toMatch(/^#(?:23|24|26|27)=/m);
    expect(deletedSetRes.stats.warnings).toEqual([]);

    const hiddenHost = await setup(duplicateNamed);
    hiddenHost.view.setPositionalAttribute(23, 4, { typed: { type: 'IFC;BAD', value: 1 } } as never);
    hiddenHost.view.setProperty(8, 'Pset_WallCommon', 'Note', 'changed', PropertyValueType.String);
    const hiddenHostRes = new StepExporter(hiddenHost.store, hiddenHost.view).export({ schema: 'IFC4', applyMutations: true, visibleOnly: true, hiddenEntityIds: new Set([8]) });
    const hiddenOut = decode(hiddenHostRes.content);
    expect(hiddenOut).not.toContain('#8=IFCWALL');
    expect(hiddenHostRes.stats.warnings).toEqual([]);
  });

  it('refuses an unwritable IfcElementQuantity edit on an emitted host while preserving hidden-host omission', async () => {
    const quantSource = FIXTURE.replace(
      "#24=IFCRELDEFINESBYPROPERTIES('3RvuyBKU97PewBz7cjM$Si',$,$,$,(#8),#23);",
      "#24=IFCRELDEFINESBYPROPERTIES('3RvuyBKU97PewBz7cjM$Si',$,$,$,(#8),#23);\n#30=IFCQUANTITYLENGTH('Length',$,$,2.5,$);\n#31=IFCELEMENTQUANTITY('0qto000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#30));\n#32=IFCRELDEFINESBYPROPERTIES('0qtoRel000000000000001',$,$,$,(#8),#31);",
    );
    const wire = async () => {
      const { store, view } = await setup(quantSource);
      view.setQuantityExtractor((id) => extractQuantitiesOnDemand(store, id));
      view.setPositionalAttribute(31, 5, { typed: { type: 'IFC;BAD', value: 1 } } as never);
      view.setQuantity(8, 'Qto_WallBaseQuantities', 'Length', 4.5, QuantityType.Length);
      return { store, view };
    };

    const emitted = await wire();
    const emittedOut = exportOf(emitted.store, emitted.view);
    expect(emittedOut).toContain("IFCQUANTITYLENGTH('Length',$,$,4.5,$)");

    const hidden = await wire();
    const hiddenOut = exportOf(hidden.store, hidden.view, { visibleOnly: true, hiddenEntityIds: new Set([8]) });
    expect(hiddenOut).not.toContain('#8=IFCWALL');
  });
});
