/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Editing the value of an IfcPropertyEnumeratedValue must keep it an
 * IfcPropertyEnumeratedValue with its EnumerationReference
 * (github.com/LTplus-AG/ifc-lite/issues/12552).
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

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

async function setup(fixture = FIXTURE) {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(fixture).buffer as ArrayBuffer);
  const view = new MutablePropertyView(null, 'test-model');
  view.setOnDemandExtractor((id: number) => extractPropertiesOnDemand(store, id));
  return { store, view };
}

const exportOf = (store: IfcDataStore, view: MutablePropertyView) =>
  decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);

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
    const value = Array.from({ length: 65 }, (_, i) => `m${i}`).join(', ');
    const { store, view } = await setup(FIXTURE.replace("(IFCLABEL('NEW'),IFCLABEL('EXISTING'),IFCLABEL('DEMOLISH'))", `(IFCLABEL('${value}'),IFCLABEL('other'))`));
    view.setProperty(8, 'Pset_WallCommon', 'Status', value, PropertyValueType.String);
    const out = exportOf(store, view);
    expect(out).toContain(`IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('${value}')),`);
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
    expect(await calls(two, ['Status', 'Phase'])).toBe(await calls(two, ['Status']));
  });
});

describe('the limits of an enumerated edit (#12552 review)', () => {
  const edited = async (members: string, value: string) => {
    const { store, view } = await setup(FIXTURE.replace("(IFCLABEL('NEW'),IFCLABEL('EXISTING'),IFCLABEL('DEMOLISH'))", `(${members})`));
    view.setProperty(8, 'Pset_WallCommon', 'Status', value, PropertyValueType.String);
    return exportOf(store, view);
  };
  const keepsEnumeration = (out: string) => /IFCPROPERTYENUMERATEDVALUE\('Status'/.test(out) && !/IFCPROPERTYSINGLEVALUE\('Status'/.test(out);

  it('splits a value of exactly 4096 characters and writes a longer one as a single value', async () => {
    const at = 'x'.repeat(4096);
    expect(keepsEnumeration(await edited(`IFCLABEL('${at}'),IFCLABEL('other')`, at))).toBe(true);
    const over = 'x'.repeat(4097);
    expect(keepsEnumeration(await edited(`IFCLABEL('${over}'),IFCLABEL('other')`, over))).toBe(false);
  });

  it('keeps a long allowed value of many short segments enumerated without trying every span', async () => {
    const value = `${'x, '.repeat(1364)}x`; // 1365 segments, 4093 characters
    const started = performance.now();
    const out = await edited(`IFCLABEL('${value}'),IFCLABEL('other')`, value);
    expect(keepsEnumeration(out)).toBe(true);
    // Joining every span of 1365 segments is ~930k joins of thousands of characters; only the one span of a member's width and length is joined.
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it('keeps an edited date, time or duration enumerated: these wrappers hold strings too', async () => {
    const out = await edited("IFCDATE('2026-12-04'),IFCDATE('2026-12-05')", '2026-12-05');
    expect(out).toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status',\$,\(IFCDATE\('2026-12-05'\)\),#\d+\);/);
    expect(keepsEnumeration(await edited("IFCDURATION('P1D'),IFCDURATION('P2D')", 'P2D'))).toBe(true);
    expect(keepsEnumeration(await edited("IFCTIME('08:00:00'),IFCDATETIME('2026-12-04T08:00:00')", '08:00:00'))).toBe(true);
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
});
