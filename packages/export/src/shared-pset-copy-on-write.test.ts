/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #5794: an `IfcPropertySet` shared by several elements through ONE
 * `IfcRelDefinesByProperties`, edited on one element.
 *
 * The viewer edits one element's properties, so the export copies on write:
 * the edited element gets its own `IfcPropertySet` plus its own relation, it
 * leaves the shared relation's `RelatedObjects`, and every other element keeps
 * the original set untouched. It used to withhold the shared relation and set
 * wholesale, so every other element silently lost the set; and the regenerated
 * copy flattened list/enumerated/bounded/table/complex/reference members to
 * `IFCPROPERTYSINGLEVALUE` text.
 *
 * Every assertion reads the export back through the real parser.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';
import { MergedExporter } from './merged-exporter.js';

const SHARED_GUID = '3wkd_mjInDCfOthy7w_A60';
const WALL_A = 20;
const WALL_B = 21;
const WALL_C = 22;

const SHARED_PSET_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('shared-pset.ifc','2026-09-25T00:00:00',(''),(''),'test','test','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,#9);
#9=IFCUNITASSIGNMENT((#10));
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCWALL('2Z2BGIG3j5fRzbeoRb82L1',$,'Wall A',$,$,$,$,$,$);
#21=IFCWALL('2Z2BGIG3j5fRzbeoRb82L2',$,'Wall B',$,$,$,$,$,$);
#22=IFCWALL('2Z2BGIG3j5fRzbeoRb82L3',$,'Wall C',$,$,$,$,$,$);
#30=IFCPROPERTYSINGLEVALUE('B1',$,IFCLABEL('b1'),$);
#31=IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('p'),IFCLABEL('q')),$);
#32=IFCPROPERTYENUMERATION('FireClassEnum',(IFCLABEL('A'),IFCLABEL('B')),$);
#33=IFCPROPERTYENUMERATEDVALUE('FireClass',$,(IFCLABEL('A')),#32);
#34=IFCPROPERTYBOUNDEDVALUE('Range',$,IFCREAL(2.),IFCREAL(1.),$,$);
#35=IFCPROPERTYTABLEVALUE('Curve',$,(IFCREAL(1.),IFCREAL(2.)),(IFCREAL(10.),IFCREAL(20.)),$,$,$,$);
#36=IFCPROPERTYSINGLEVALUE('C1',$,IFCLABEL('c1'),$);
#37=IFCCOMPLEXPROPERTY('Nested',$,'Usage',(#36));
#38=IFCPROPERTYREFERENCEVALUE('Doc',$,$,#39);
#39=IFCDOCUMENTREFERENCE('http://example.org/spec',$,'Spec',$,$);
#40=IFCPROPERTYSET('${SHARED_GUID}',$,'Custom_B',$,(#30,#31,#33,#34,#35,#37,#38));
#41=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M1',$,$,$,(#20,#21,#22),#40);
ENDSEC;
END-ISO-10303-21;`;

/** Member name → IFC class the source file declares it as. */
const SOURCE_KINDS: Record<string, string> = {
  B1: 'IFCPROPERTYSINGLEVALUE',
  Layers: 'IFCPROPERTYLISTVALUE',
  FireClass: 'IFCPROPERTYENUMERATEDVALUE',
  Range: 'IFCPROPERTYBOUNDEDVALUE',
  Curve: 'IFCPROPERTYTABLEVALUE',
  Nested: 'IFCCOMPLEXPROPERTY',
  Doc: 'IFCPROPERTYREFERENCEVALUE',
};

async function parse(text: string): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer);
}

function liveView(store: IfcDataStore): MutablePropertyView {
  const view = new MutablePropertyView(null, 'test-model');
  view.setOnDemandExtractor((id: number) => extractPropertiesOnDemand(store, id));
  return view;
}

async function exportEdited(
  edit: (view: MutablePropertyView) => void,
  source = SHARED_PSET_IFC,
  hiddenEntityIds?: Set<number>,
): Promise<{ text: string; store: IfcDataStore }> {
  const store = await parse(source);
  const view = liveView(store);
  edit(view);
  const visibility = hiddenEntityIds ? { visibleOnly: true, hiddenEntityIds } : {};
  const result = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, ...visibility });
  const text = new TextDecoder().decode(result.content);
  return { text, store: await parse(text) };
}

/** `#id` → `{ type, args }` for every DATA line of an exported file. */
function records(text: string): Map<number, { type: string; args: string }> {
  const out = new Map<number, { type: string; args: string }>();
  for (const m of text.matchAll(/^#(\d+)=([A-Z0-9]+)\((.*)\);$/gm)) {
    out.set(Number(m[1]), { type: m[2], args: m[3] });
  }
  return out;
}

const refs = (s: string): number[] => [...s.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));

/**
 * The `Custom_B` sets an element is related to in the exported file, each with
 * its GlobalId and member name → member IFC class, resolved through the
 * re-parsed file's `IfcRelDefinesByProperties`.
 */
function customBSets(text: string, elementId: number): Array<{ guid: string; kinds: Record<string, string> }> {
  const recs = records(text);
  const sets: Array<{ guid: string; kinds: Record<string, string> }> = [];
  for (const rec of recs.values()) {
    if (rec.type !== 'IFCRELDEFINESBYPROPERTIES') continue;
    const related = rec.args.match(/\(([^()]*)\)\s*,\s*#(\d+)\s*$/);
    if (!related || !refs(related[1]).includes(elementId)) continue;
    const pset = recs.get(Number(related[2]));
    if (!pset || pset.type !== 'IFCPROPERTYSET') continue;
    const head = pset.args.match(/^'([^']*)',[^,]*,'([^']*)'/);
    if (!head || head[2] !== 'Custom_B') continue;
    const members = refs(pset.args.slice(pset.args.lastIndexOf('(')));
    const kinds: Record<string, string> = {};
    for (const id of members) {
      const member = recs.get(id);
      expect(member, `member #${id} of the set has a defining line`).toBeDefined();
      const name = member!.args.match(/^'([^']*)'/)?.[1] ?? '';
      kinds[name] = member!.type;
    }
    sets.push({ guid: head[1], kinds });
  }
  return sets;
}

/** Property values as the real parser reads them back. */
function customBValues(store: IfcDataStore, elementId: number): Record<string, unknown> {
  const psets = extractPropertiesOnDemand(store, elementId).filter((p) => p.name === 'Custom_B');
  expect(psets).toHaveLength(1);
  return Object.fromEntries(psets[0].properties.map((p) => [p.name, p.value]));
}

describe('shared IfcPropertySet copy-on-write export (#5794)', () => {
  it('adding a property on one element keeps the shared set on the others', async () => {
    const { text, store } = await exportEdited((view) => {
      view.setProperty(WALL_A, 'Custom_B', 'B5', 'b5', PropertyValueType.Label);
    });

    // The untouched elements keep the ORIGINAL set: same GlobalId, same
    // members, same member classes, and no B5.
    for (const other of [WALL_B, WALL_C]) {
      expect(customBSets(text, other)).toEqual([{ guid: SHARED_GUID, kinds: SOURCE_KINDS }]);
      expect(customBValues(store, other)).not.toHaveProperty('B5');
    }

    // The edited element has exactly one Custom_B: its own copy, with every
    // source member at its source class, plus the added single value.
    const [copy, ...extra] = customBSets(text, WALL_A);
    expect(extra).toEqual([]);
    expect(copy.guid).not.toBe(SHARED_GUID);
    expect(copy.kinds).toEqual({ ...SOURCE_KINDS, B5: 'IFCPROPERTYSINGLEVALUE' });
    expect(customBValues(store, WALL_A)).toMatchObject({ B1: 'b1', B5: 'b5' });

    // The shared relation now names only the elements that still share it.
    const shared = records(text).get(41);
    expect(shared?.type).toBe('IFCRELDEFINESBYPROPERTIES');
    expect(refs(shared!.args.match(/\(([^()]*)\)\s*,\s*#40\s*$/)![1])).toEqual([WALL_B, WALL_C]);
  });

  it('editing an existing member changes it for the edited element only', async () => {
    const { text, store } = await exportEdited((view) => {
      view.setProperty(WALL_B, 'Custom_B', 'B1', 'edited', PropertyValueType.Label);
    });

    expect(customBValues(store, WALL_B)).toMatchObject({ B1: 'edited' });
    for (const other of [WALL_A, WALL_C]) {
      expect(customBValues(store, other)).toMatchObject({ B1: 'b1' });
      expect(customBSets(text, other)).toEqual([{ guid: SHARED_GUID, kinds: SOURCE_KINDS }]);
    }
    const [copy, ...extra] = customBSets(text, WALL_B);
    expect(extra).toEqual([]);
    expect(copy.kinds).toEqual(SOURCE_KINDS);
  });

  it('list values read back as lists, not joined text', async () => {
    const { store } = await exportEdited((view) => {
      view.setProperty(WALL_A, 'Custom_B', 'B5', 'b5', PropertyValueType.Label);
    });
    const layers = extractPropertiesOnDemand(store, WALL_A)
      .find((p) => p.name === 'Custom_B')!
      .properties.find((p) => p.name === 'Layers');
    expect(layers?.structure).toBe('list');
    expect(layers?.values).toEqual(['p', 'q']);
  });

  it('deleting the set on one element keeps it on the others', async () => {
    const { text } = await exportEdited((view) => {
      view.deletePropertySet(WALL_C, 'Custom_B');
    });
    expect(customBSets(text, WALL_C)).toEqual([]);
    for (const other of [WALL_A, WALL_B]) {
      expect(customBSets(text, other)).toEqual([{ guid: SHARED_GUID, kinds: SOURCE_KINDS }]);
    }
  });

  it('editing every sharer gives each its own copy and drops the emptied relation', async () => {
    const { text, store } = await exportEdited((view) => {
      for (const id of [WALL_A, WALL_B, WALL_C]) {
        view.setProperty(id, 'Custom_B', 'B1', `own-${id}`, PropertyValueType.Label);
      }
    });
    const recs = records(text);
    // Nothing names the original set any more, so neither it nor its relation
    // is written; no relation is left with an empty RelatedObjects.
    expect(recs.has(41)).toBe(false);
    expect(recs.has(40)).toBe(false);
    const guids = new Set<string>();
    for (const id of [WALL_A, WALL_B, WALL_C]) {
      const [copy, ...extra] = customBSets(text, id);
      expect(extra).toEqual([]);
      expect(copy.kinds).toEqual(SOURCE_KINDS);
      guids.add(copy.guid);
      expect(customBValues(store, id)).toMatchObject({ B1: `own-${id}` });
    }
    expect(guids.size).toBe(3);
  });

  it('an unshared set keeps its member classes when regenerated', async () => {
    const unshared = SHARED_PSET_IFC.replace('(#20,#21,#22),#40', '(#20),#40');
    const { text } = await exportEdited((view) => {
      view.setProperty(WALL_A, 'Custom_B', 'B1', 'edited', PropertyValueType.Label);
    }, unshared);
    const [copy, ...extra] = customBSets(text, WALL_A);
    expect(extra).toEqual([]);
    expect(copy.kinds).toEqual(SOURCE_KINDS);
    expect(customBSets(text, WALL_B)).toEqual([]);
  });

  it('a shared IfcElementQuantity edited on one element stays on the others', async () => {
    const withQset = SHARED_PSET_IFC.replace('ENDSEC;\nEND-ISO', [
      "#50=IFCQUANTITYLENGTH('Length',$,$,5.,$);",
      "#51=IFCELEMENTQUANTITY('1yqM3I0Wn6ah7BCQg6Cf_U',$,'Qto_Test',$,$,(#50));",
      "#52=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#20,#21),#51);",
      'ENDSEC;\nEND-ISO',
    ].join('\n'));
    const { text } = await exportEdited((view) => {
      view.setQuantity(WALL_A, 'Qto_Test', 'Length', 7, QuantityType.Length);
    }, withQset);
    const recs = records(text);
    expect(recs.get(51)?.type).toBe('IFCELEMENTQUANTITY');
    expect(recs.get(52)?.args).toMatch(/\(#21\),#51$/);
    const own = [...recs.values()].filter((r) => r.type === 'IFCRELDEFINESBYPROPERTIES' && /\(#20\),#\d+$/.test(r.args));
    const ownSets = own.map((r) => recs.get(refs(r.args).at(-1)!)).filter((r) => r?.type === 'IFCELEMENTQUANTITY');
    expect(ownSets).toHaveLength(1);
  });

  it('a set two type objects own is kept for the type that was not edited', async () => {
    const typeOwned = SHARED_PSET_IFC
      .replace("#41=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M1',$,$,$,(#20,#21,#22),#40);\n", '')
      .replace('ENDSEC;\nEND-ISO', [
        "#60=IFCWALLTYPE('02noD_fgv7DRHMvfv0SV01',$,'T1',$,$,(#40),$,$,$,.SOLIDWALL.);",
        "#61=IFCWALLTYPE('02noD_fgv7DRHMvfv0SV02',$,'T2',$,$,(#40),$,$,$,.SOLIDWALL.);",
        'ENDSEC;\nEND-ISO',
      ].join('\n'));
    const { text } = await exportEdited((view) => {
      view.setProperty(60, 'Custom_B', 'B1', 'edited', PropertyValueType.Label);
    }, typeOwned);
    const recs = records(text);
    // T2 still names #40, so #40 and every member it lists must be written.
    expect(recs.get(61)?.args).toContain('(#40)');
    expect(recs.get(40)?.type).toBe('IFCPROPERTYSET');
    for (const id of refs(recs.get(40)!.args.slice(recs.get(40)!.args.lastIndexOf('(')))) {
      expect(recs.has(id), `member #${id}`).toBe(true);
    }
    // T1 got its own set in place of #40.
    const t1Sets = refs(recs.get(60)!.args.match(/\(([^()]*)\),\$,\$,\$/)![1]);
    expect(t1Sets).toHaveLength(1);
    expect(t1Sets[0]).not.toBe(40);
    expect(recs.get(t1Sets[0])?.type).toBe('IFCPROPERTYSET');
  });

  it('two same-named sets on one element never borrow each other\'s members', async () => {
    // Review finding on #6012: reuse is keyed by set name, so a second,
    // distinct `Custom_B` must not resolve its `B1` to the first set's atom.
    const twoSets = SHARED_PSET_IFC.replace('ENDSEC;\nEND-ISO', [
      "#70=IFCPROPERTYSINGLEVALUE('B1',$,IFCLABEL('second'),$);",
      "#71=IFCPROPERTYSET('1yqM3I0Wn6ah7BCQg6Cf_V',$,'Custom_B',$,(#70));",
      "#72=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M3',$,$,$,(#20),#71);",
      'ENDSEC;\nEND-ISO',
    ].join('\n'));
    const { text, store } = await exportEdited((view) => {
      view.setProperty(WALL_A, 'Custom_B', 'B5', 'b5', PropertyValueType.Label);
    }, twoSets);
    const b1 = extractPropertiesOnDemand(store, WALL_A)
      .filter((p) => p.name === 'Custom_B')
      .flatMap((p) => p.properties.filter((q) => q.name === 'B1').map((q) => q.value))
      .sort();
    expect(b1).toEqual(['b1', 'second']);
    expect(customBSets(text, WALL_B)).toEqual([{ guid: SHARED_GUID, kinds: SOURCE_KINDS }]);
  });

  it('with every other sharer hidden, visibleOnly writes no orphan of the shared set', async () => {
    // Review finding on #6012: hidden sharers are not deleted, but the export
    // does not write them, so they must not keep the shared set alive — the
    // relation would be filtered to nobody and #40 shipped as an orphan
    // carrying the hidden elements' data.
    const { text } = await exportEdited((view) => {
      view.setProperty(WALL_A, 'Custom_B', 'B1', 'edited', PropertyValueType.Label);
    }, SHARED_PSET_IFC, new Set([WALL_B, WALL_C]));
    const recs = records(text);
    expect(recs.has(WALL_B) || recs.has(WALL_C)).toBe(false);
    expect(recs.has(41)).toBe(false);
    expect(recs.has(40)).toBe(false);
    const [copy, ...extra] = customBSets(text, WALL_A);
    expect(extra).toEqual([]);
    expect(copy.kinds).toEqual(SOURCE_KINDS);
    // Every IfcPropertySet in the file is related to something.
    const relatedSets = new Set(
      [...recs.values()].filter((r) => r.type === 'IFCRELDEFINESBYPROPERTIES').map((r) => refs(r.args).at(-1)),
    );
    for (const [id, rec] of recs) {
      if (rec.type === 'IFCPROPERTYSET') expect(relatedSets.has(id), `#${id} is related`).toBe(true);
    }
  });

  it('with one other sharer still visible, visibleOnly keeps the shared set for it', async () => {
    const { text } = await exportEdited((view) => {
      view.setProperty(WALL_A, 'Custom_B', 'B1', 'edited', PropertyValueType.Label);
    }, SHARED_PSET_IFC, new Set([WALL_C]));
    expect(refs(records(text).get(41)!.args.match(/\(([^()]*)\)\s*,\s*#40\s*$/)![1])).toEqual([WALL_B]);
    expect(customBSets(text, WALL_B)).toEqual([{ guid: SHARED_GUID, kinds: SOURCE_KINDS }]);
  });

  it('federated (merged) export gets the same copy-on-write', async () => {
    // Review finding on #6012: `MergedExporter` bakes each model's edits
    // through `StepExporter` (`bakeMutatedModels`), so it must inherit the fix.
    const store = await parse(SHARED_PSET_IFC);
    const view = liveView(store);
    view.setProperty(WALL_A, 'Custom_B', 'B1', 'edited', PropertyValueType.Label);
    const result = await new MergedExporter([{ id: 'm', name: 'M', dataStore: store, mutationView: view }])
      .exportAsync({ schema: 'IFC4' });
    const text = new TextDecoder().decode(result.content);
    const idOf = (guid: string): number =>
      [...records(text)].find(([, r]) => r.type === 'IFCWALL' && r.args.startsWith(`'${guid}'`))![0];
    const [a, b, c] = ['2Z2BGIG3j5fRzbeoRb82L1', '2Z2BGIG3j5fRzbeoRb82L2', '2Z2BGIG3j5fRzbeoRb82L3'].map(idOf);
    for (const other of [b, c]) {
      expect(customBSets(text, other)).toEqual([{ guid: SHARED_GUID, kinds: SOURCE_KINDS }]);
    }
    const [copy, ...extra] = customBSets(text, a);
    expect(extra).toEqual([]);
    expect(copy.guid).not.toBe(SHARED_GUID);
    expect(copy.kinds).toEqual(SOURCE_KINDS);
  });

  it('an unshared set whose relation names an OwnerHistory is withheld, not orphaned', async () => {
    // The relation reader once read a set OwnerHistory (`#5`) as a related
    // object, so the relation looked shared, the set was kept, and narrowing
    // then dropped the relation: an IfcPropertySet nothing related (#5794).
    const withOwner = SHARED_PSET_IFC
      .replace('#9=IFCUNITASSIGNMENT', [
        "#2=IFCPERSON($,'Doe','Jane',$,$,$,$,$);",
        "#3=IFCORGANIZATION($,'Org',$,$,$);",
        '#4=IFCPERSONANDORGANIZATION(#2,#3,$);',
        "#6=IFCAPPLICATION(#3,'1','App','App');",
        '#5=IFCOWNERHISTORY(#4,#6,$,.ADDED.,$,$,$,0);',
        '#9=IFCUNITASSIGNMENT',
      ].join('\n'))
      .replace("#41=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M1',$,$,$,(#20,#21,#22),#40);",
        "#41=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M1',#5,$,$,(#20),#40);");
    const { text } = await exportEdited((view) => {
      view.setProperty(WALL_A, 'Custom_B', 'B1', 'edited', PropertyValueType.Label);
    }, withOwner);
    const recs = records(text);
    expect(recs.has(40)).toBe(false);
    expect(recs.has(41)).toBe(false);
    const [copy, ...extra] = customBSets(text, WALL_A);
    expect(extra).toEqual([]);
    expect(copy.kinds).toEqual(SOURCE_KINDS);
  });

  it('an authored list value is written as IfcPropertyListValue, not a single value', async () => {
    // `NominalValue` holds ONE IfcValue; a `(…)` aggregate there is invalid
    // IFC, which IfcOpenShell rejects (#5794, found by the parity fixture).
    const { text, store } = await exportEdited((view) => {
      view.setProperty(WALL_A, 'Custom_B', 'Picked', ['x', 'y'], PropertyValueType.List);
    });
    expect(customBSets(text, WALL_A)[0].kinds).toMatchObject({ Picked: 'IFCPROPERTYLISTVALUE' });
    const picked = extractPropertiesOnDemand(store, WALL_A)
      .find((p) => p.name === 'Custom_B')!
      .properties.find((p) => p.name === 'Picked');
    expect(picked?.structure).toBe('list');
    expect(picked?.values).toEqual(['x', 'y']);
  });

  it('round-trips list members as numbers, explicitly declared integers, labels and booleans', async () => {
    const { store } = await exportEdited((view) => {
      view.setProperty(WALL_A, 'Custom_B', 'Numbers', [1, 2], PropertyValueType.List);
      view.setProperty(WALL_A, 'Custom_B', 'Counts', [3, 4], PropertyValueType.List, undefined, false, 'IFCINTEGER');
      view.setProperty(WALL_A, 'Custom_B', 'Ratios', [1, 2.5], PropertyValueType.List);
      view.setProperty(WALL_A, 'Custom_B', 'Labels', ['1', '2'], PropertyValueType.List);
      view.setProperty(WALL_A, 'Custom_B', 'Flags', [true, false], PropertyValueType.List);
    });
    const props = extractPropertiesOnDemand(store, WALL_A).find((p) => p.name === 'Custom_B')!.properties;
    const list = (name: string) => props.find((prop) => prop.name === name);
    expect(list('Numbers')).toMatchObject({ structure: 'list', dataType: 'IFCREAL', values: ['1', '2'] });
    expect(list('Counts')).toMatchObject({ structure: 'list', dataType: 'IFCINTEGER', values: ['3', '4'] });
    expect(list('Ratios')).toMatchObject({ dataType: 'IFCREAL', values: ['1', '2.5'] });
    expect(list('Labels')).toMatchObject({ dataType: 'IFCLABEL', values: ['1', '2'] });
    expect(list('Flags')).toMatchObject({ dataType: 'IFCBOOLEAN' });
  });

  it.each([undefined, 'IFCLENGTHMEASURE'])('keeps the shared list’s measure and exact unit with edit type %s', async (type) => {
    const source = SHARED_PSET_IFC.replace("(IFCLABEL('p'),IFCLABEL('q')),$",
      '(IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(20.)),#10');
    const { store, text } = await exportEdited((view) => {
      view.setProperty(WALL_A, 'Custom_B', 'Layers', [3, 4.5], PropertyValueType.List, undefined, false, type);
    }, source);
    const lengths = (id: number) => extractPropertiesOnDemand(store, id)
      .find((p) => p.name === 'Custom_B')!.properties.find((p) => p.name === 'Layers');
    expect(lengths(WALL_A)).toMatchObject({ dataType: 'IFCLENGTHMEASURE', values: ['3', '4.5'] });
    expect(lengths(WALL_B)).toMatchObject({ dataType: 'IFCLENGTHMEASURE', values: ['10', '20'] });
    expect(text).toContain("IFCPROPERTYLISTVALUE('Layers',$,(IFCLENGTHMEASURE(3.),IFCLENGTHMEASURE(4.5)),#10)");
  });

  it.each([
    ['renamed in place', 'Custom_B'],
    ['moved to another set', 'Other_Set'],
  ] as const)('falls back to strings with a warning instead of dropping a millimetre unit when a list is %s', async (_label, destSet) => {
    const source = SHARED_PSET_IFC
      .replace('#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
        '#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);')
      .replace("(IFCLABEL('p'),IFCLABEL('q')),$",
        '(IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(20.)),#11');
    const store = await parse(source);
    const view = liveView(store);
    view.renameProperty([WALL_A], { psetName: 'Custom_B', propName: 'Layers' }, { psetName: destSet, propName: 'Depths' });
    view.setProperty(WALL_A, destSet, 'Depths', [3, 4.5], PropertyValueType.List);
    const result = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const text = new TextDecoder().decode(result.content);
    const saved = await parse(text);
    const moved = extractPropertiesOnDemand(saved, WALL_A).find((p) => p.name === destSet)
      ?.properties.find((p) => p.name === 'Depths');
    expect(moved).toMatchObject({ structure: 'list', dataType: 'IFCLABEL', values: ['3', '4.5'] });
    expect(text).toContain("IFCPROPERTYLISTVALUE('Depths',$,(IFCLABEL('3'),IFCLABEL('4.5')),$)");
    expect(text).not.toContain("IFCPROPERTYLISTVALUE('Depths',$,(IFCLENGTHMEASURE");
    expect(result.stats.warnings).toContainEqual(expect.stringContaining(`${destSet}.Depths`));
    expect(extractPropertiesOnDemand(saved, WALL_B).find((p) => p.name === 'Custom_B')
      ?.properties.find((p) => p.name === 'Layers')).toMatchObject({ dataType: 'IFCLENGTHMEASURE', values: ['10', '20'] });
  });

  it.each([undefined, 'IFCLENGTHMEASURE'])('does not read millimetres as metres when the list unit is deleted, with edit type %s', async (type) => {
    const store = await parse(SHARED_PSET_IFC
      .replace('#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
        '#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);')
      .replace("(IFCLABEL('p'),IFCLABEL('q')),$", '(IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(20.)),#11'));
    const view = liveView(store);
    view.deleteEntity(11);
    view.setProperty(WALL_A, 'Custom_B', 'Layers', [3, 4.5], PropertyValueType.List, undefined, false, type);
    const result = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const text = new TextDecoder().decode(result.content);
    expect(text).toContain("IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('3'),IFCLABEL('4.5')),$)");
    expect(result.stats.warnings).toContainEqual(expect.stringContaining('Custom_B.Layers'));
  });

  it.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('uses the IfcValue members of %s and keeps mixed lists writable', async (schema) => {
    const store = await parse(SHARED_PSET_IFC.replace("FILE_SCHEMA(('IFC4'))", `FILE_SCHEMA(('${schema}'))`));
    const view = liveView(store);
    const list = (name: string, values: (string | number | boolean)[], member?: string) =>
      view.setProperty(WALL_A, 'Custom_B', name, values, PropertyValueType.List, undefined, false, member);
    list('Dates', ['2027-01-01'], 'IFCDATE');
    list('Links', ['urn:x'], 'IFCURIREFERENCE');
    list('Mixed', [1, '2']);
    list('Numbers', [1, 2.5]);
    list('Flags', [false, true]);
    list('Counts', [3, 4], 'IFCINTEGER');
    list('Fraction', [1, 1.5], 'IFCINTEGER');
    const result = new StepExporter(store, view).export({ schema, applyMutations: true });
    const saved = await parse(new TextDecoder().decode(result.content));
    const props = extractPropertiesOnDemand(saved, WALL_A).find((p) => p.name === 'Custom_B')!.properties;
    const member = (name: string) => props.find((p) => p.name === name);
    expect(member('Dates')).toMatchObject({ dataType: schema === 'IFC2X3' ? 'IFCLABEL' : 'IFCDATE', values: ['2027-01-01'] });
    expect(member('Links')).toMatchObject({ dataType: schema === 'IFC4X3' ? 'IFCURIREFERENCE' : 'IFCLABEL', values: ['urn:x'] });
    expect(member('Mixed')).toMatchObject({ dataType: 'IFCLABEL', values: ['1', '2'] });
    expect(member('Fraction')).toMatchObject({ dataType: 'IFCLABEL', values: ['1', '1.5'] });
    expect(member('Numbers')).toMatchObject({ dataType: 'IFCREAL', values: ['1', '2.5'] });
    expect(member('Flags')?.dataType).toBe('IFCBOOLEAN');
    expect(member('Counts')).toMatchObject({ dataType: 'IFCINTEGER', values: ['3', '4'] });
    expect(result.stats.warnings).toContainEqual(expect.stringContaining('Custom_B.Mixed'));
  });

  it('uses one unbounded text type for long labels, mixed lists and undeclared strings', async () => {
    const long = 'x'.repeat(256);
    const { store } = await exportEdited(view => {
      view.setProperty(WALL_A, 'Custom_B', 'Declared', [long], PropertyValueType.List, undefined, false, 'IFCLABEL');
      view.setProperty(WALL_A, 'Custom_B', 'Mixed', [1, long], PropertyValueType.List);
      view.setProperty(WALL_A, 'Custom_B', 'Strings', ['short', long], PropertyValueType.List);
    });
    const props = extractPropertiesOnDemand(store, WALL_A).find(p => p.name === 'Custom_B')!.properties;
    expect(props.find(p => p.name === 'Declared')).toMatchObject({ dataType: 'IFCTEXT', values: [long] });
    expect(props.find(p => p.name === 'Mixed')).toMatchObject({ dataType: 'IFCTEXT', values: ['1', long] });
    expect(props.find(p => p.name === 'Strings')).toMatchObject({ dataType: 'IFCTEXT', values: ['short', long] });
  });

  it('counts supplementary Unicode characters once against the 255-character IfcLabel limit', async () => {
    const fits = '😀'.repeat(255);
    const over = '😀'.repeat(256);
    const { store } = await exportEdited(view => {
      view.setProperty(WALL_A, 'Custom_B', 'DeclaredFits', [fits], PropertyValueType.List, undefined, false, 'IFCLABEL');
      view.setProperty(WALL_A, 'Custom_B', 'DeclaredOver', [over], PropertyValueType.List, undefined, false, 'IFCLABEL');
      view.setProperty(WALL_A, 'Custom_B', 'StringsFits', [fits], PropertyValueType.List);
      view.setProperty(WALL_A, 'Custom_B', 'StringsOver', [over], PropertyValueType.List);
    });
    const props = extractPropertiesOnDemand(store, WALL_A).find(p => p.name === 'Custom_B')!.properties;
    expect(props.find(p => p.name === 'DeclaredFits')).toMatchObject({ dataType: 'IFCLABEL', values: [fits] });
    expect(props.find(p => p.name === 'DeclaredOver')).toMatchObject({ dataType: 'IFCTEXT', values: [over] });
    expect(props.find(p => p.name === 'StringsFits')).toMatchObject({ dataType: 'IFCLABEL', values: [fits] });
    expect(props.find(p => p.name === 'StringsOver')).toMatchObject({ dataType: 'IFCTEXT', values: [over] });
  });

  it('groups repeated list warnings while linking every generated property', async () => {
    const store = await parse(SHARED_PSET_IFC);
    const view = liveView(store);
    for (const id of [WALL_A, WALL_B, WALL_C]) {
      view.setProperty(id, 'Custom_B', 'Flags', [id, true], PropertyValueType.List);
    }
    const result = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const warnings = result.stats.warnings.filter(line => line.includes('Custom_B.Flags'));
    expect(warnings).toHaveLength(1);
    const ids = result.stats.recordWarnings?.filter(entry => entry.message === warnings[0]).map(entry => entry.recordId);
    const text = new TextDecoder().decode(result.content);
    const records = [...text.matchAll(/#(\d+)\s*=\s*IFCPROPERTYLISTVALUE\('Flags'/g)].map(match => Number(match[1]));
    expect(records).toHaveLength(3);
    expect(ids?.sort()).toEqual(records.sort());
  });

  it('uses the destination schema when converting an edited file', async () => {
    const store = await parse(SHARED_PSET_IFC);
    const view = liveView(store);
    view.setProperty(WALL_A, 'Custom_B', 'Dates', ['2027-01-01'], PropertyValueType.List, undefined, false, 'IFCDATE');
    view.setProperty(WALL_A, 'Custom_B', 'Counts', [3, 4], PropertyValueType.List, undefined, false, 'IFCINTEGER');
    const result = new StepExporter(store, view).export({ schema: 'IFC2X3', applyMutations: true });
    const saved = await parse(new TextDecoder().decode(result.content));
    const props = extractPropertiesOnDemand(saved, WALL_A).find(p => p.name === 'Custom_B')!.properties;
    expect(props.find(p => p.name === 'Dates')).toMatchObject({ dataType: 'IFCLABEL', values: ['2027-01-01'] });
    expect(result.stats.warnings).toContainEqual(expect.stringContaining('Custom_B.Dates'));
    expect(props.find(p => p.name === 'Counts')).toMatchObject({ dataType: 'IFCINTEGER', values: ['3', '4'] });
  });

  it('drops the length unit when a numeric list is replaced with labels', async () => {
    const source = SHARED_PSET_IFC.replace("(IFCLABEL('p'),IFCLABEL('q')),$",
      '(IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(20.)),#10');
    const { text } = await exportEdited((view) => {
      view.setProperty(WALL_A, 'Custom_B', 'Layers', ['a', 'b'], PropertyValueType.List);
    }, source);
    expect(text).toContain("IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('a'),IFCLABEL('b')),$)");
  });

  const psetMembersOf = (text: string, elementId: number, setName: string) => {
    const recs = records(text);
    const found: Array<{ id: number; guid: string; members: Map<string, { id: number; type: string; args: string }> }> = [];
    for (const rec of recs.values()) {
      if (rec.type !== 'IFCRELDEFINESBYPROPERTIES') continue;
      const m = rec.args.match(/\(([^()]*)\)\s*,\s*#(\d+)\s*$/);
      if (!m || !refs(m[1]).includes(elementId)) continue;
      const id = Number(m[2]), pset = recs.get(id);
      const head = pset?.type === 'IFCPROPERTYSET' ? pset.args.match(/^'([^']*)',[^,]*,'([^']*)'/) : null;
      if (!head || head[2] !== setName) continue;
      const members = new Map<string, { id: number; type: string; args: string }>();
      for (const memberId of refs(pset!.args.slice(pset!.args.lastIndexOf('(')))) {
        const member = recs.get(memberId)!;
        members.set(member.args.match(/^'([^']*)'/)?.[1] ?? '', { id: memberId, ...member });
      }
      found.push({ id, guid: head[1], members });
    }
    return found;
  };

  it('leaves out an empty IFC2X3 list edit with a warning while saving other edits and keeping the old value', async () => {
    const source = SHARED_PSET_IFC.replace("(IFCLABEL('p'),IFCLABEL('q')),$",
      '(IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(20.)),#10');
    const store = await parse(source);
    const view = liveView(store);
    view.setAttribute(WALL_A, 'Name', 'Renamed Wall');
    view.setProperty(WALL_A, 'Custom_B', 'Layers', [], PropertyValueType.List);
    const result = new StepExporter(store, view).export({ schema: 'IFC2X3', applyMutations: true });
    const text = new TextDecoder().decode(result.content);
    const saved = await parse(text);
    expect(records(text).get(WALL_A)?.args).toContain("'Renamed Wall'");
    const [keptSet] = psetMembersOf(text, WALL_A, 'Custom_B');
    expect(keptSet.id).toBe(40);
    expect(keptSet.members.get('Layers')).toMatchObject({
      id: 31, type: 'IFCPROPERTYLISTVALUE', args: "'Layers',$,(IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(20.)),#10",
    });
    expect(extractPropertiesOnDemand(saved, WALL_A).find((p) => p.name === 'Custom_B')
      ?.properties.find((p) => p.name === 'Layers')).toMatchObject({ dataType: 'IFCLENGTHMEASURE', values: ['10', '20'] });
    expect(result.stats.warnings).toContainEqual(expect.stringMatching(/#20.*Custom_B.*Layers.*empty list.*IFC2X3/));
    expect(view.getPropertyMutation(WALL_A, 'Custom_B', 'Layers')?.value).toEqual([]);

    // Sibling edit in the same set still saves while the bad list edit keeps its exact source record.
    view.setProperty(WALL_A, 'Custom_B', 'B1', 'kept sibling', PropertyValueType.Label);
    const sibling = new StepExporter(store, view).export({ schema: 'IFC2X3', applyMutations: true });
    const siblingText = new TextDecoder().decode(sibling.content);
    const siblingStore = await parse(siblingText);
    const [copiedSet] = psetMembersOf(siblingText, WALL_A, 'Custom_B');
    expect(copiedSet.members.get('B1')?.args).toContain("'kept sibling'");
    expect(copiedSet.members.get('Layers')).toMatchObject({
      id: 31, type: 'IFCPROPERTYLISTVALUE', args: "'Layers',$,(IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(20.)),#10",
    });
    const props = extractPropertiesOnDemand(siblingStore, WALL_A).find((p) => p.name === 'Custom_B')!.properties;
    expect(props.find((p) => p.name === 'B1')?.value).toBe('kept sibling');
    expect(props.find((p) => p.name === 'Layers')).toMatchObject({ dataType: 'IFCLENGTHMEASURE', values: ['10', '20'] });
    expect(sibling.stats.warnings).toContainEqual(expect.stringMatching(/#20.*Custom_B.*Layers.*empty list.*IFC2X3/));

    // IFC4 and IFC4X3 allow empty lists cleanly.
    for (const schema of ['IFC4', 'IFC4X3'] as const) {
      const targetStore = await parse(SHARED_PSET_IFC.replace("FILE_SCHEMA(('IFC4'))", `FILE_SCHEMA(('${schema}'))`));
      const targetView = liveView(targetStore);
      targetView.setProperty(WALL_A, 'Custom_B', 'Flags', [], PropertyValueType.List);
      const out = new StepExporter(targetStore, targetView).export({ schema, applyMutations: true });
      const outText = new TextDecoder().decode(out.content);
      expect(psetMembersOf(outText, WALL_A, 'Custom_B')[0].members.get('Flags')).toMatchObject({
        type: 'IFCPROPERTYLISTVALUE', args: "'Flags',$,$,$",
      });
      expect(out.stats.warnings.some((w) => w.includes('Flags'))).toBe(false);
    }
  });

  it('replaces an empty list that IFC2X3 does not allow, even by a bad edit', async () => {
    const store = await parse(SHARED_PSET_IFC.replace("(IFCLABEL('p'),IFCLABEL('q')),$", '$,$'));
    const view = liveView(store);
    view.setProperty(WALL_A, 'Custom_B', 'Layers', [['a']], PropertyValueType.List);
    const result = new StepExporter(store, view).export({ schema: 'IFC2X3', applyMutations: true });
    const text = new TextDecoder().decode(result.content);
    expect(psetMembersOf(text, WALL_A, 'Custom_B')[0].members.get('Layers')?.args).toBe("'Layers',$,(IFCLABEL('a')),$");
    expect(result.stats.warnings).toContainEqual(expect.stringMatching(/Custom_B.*Layers.*nested list.*fallback output/));
  });

  it.each([
    ['a list of one empty text', "IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('')),$)"],
    ['a single value without a value', "IFCPROPERTYSINGLEVALUE('Layers',$,$,$)"],
  ])('keeps %s when a bad IFC2X3 list edit is left out', async (_what, record) => {
    const store = await parse(SHARED_PSET_IFC.replace("IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('p'),IFCLABEL('q')),$)", record));
    const view = liveView(store);
    view.setProperty(WALL_A, 'Custom_B', 'Layers', [['a']], PropertyValueType.List);
    const result = new StepExporter(store, view).export({ schema: 'IFC2X3', applyMutations: true });
    const text = new TextDecoder().decode(result.content);
    const kept = psetMembersOf(text, WALL_A, 'Custom_B')[0].members.get('Layers');
    expect(`${kept?.type}(${kept?.args})`).toBe(record);
    expect(result.stats.warnings).toContainEqual(expect.stringMatching(/Custom_B.*Layers.*nested list.*edit left out/));
  });

  it('leaves out a bad IFC2X3 list edit during merge with model name while saving other edits', async () => {
    const storeA = await parse(SHARED_PSET_IFC.replace("(IFCLABEL('p'),IFCLABEL('q'))", "(IFCLABEL('a1'),IFCLABEL('a2'))"));
    const storeB = await parse(SHARED_PSET_IFC
      .replace(/2Z2BGIG3j5fRzbeoRb82L/g, '3Z2BGIG3j5fRzbeoRb82L')
      .replace("(IFCLABEL('p'),IFCLABEL('q'))", "(IFCLABEL('b1'),IFCLABEL('b2'))"));
    const viewA = liveView(storeA);
    viewA.setAttribute(WALL_A, 'Name', 'Merged Wall');
    viewA.setProperty(WALL_A, 'Custom_B', 'Layers', [], PropertyValueType.List);
    const merged = await new MergedExporter([
      { id: 'm1', name: 'ModelA', dataStore: storeA, mutationView: viewA },
      { id: 'm2', name: 'ModelB', dataStore: storeB },
    ]).exportAsync({ schema: 'IFC2X3' });
    const text = new TextDecoder().decode(merged.content);
    const mergedStore = await parse(text);
    const modelAWallA = [...records(text)].find(([, r]) => r.type === 'IFCWALL' && r.args.startsWith("'2Z2BGIG3j5fRzbeoRb82L1'"))![0];
    expect(records(text).get(modelAWallA)?.args).toContain("'Merged Wall'");
    expect(psetMembersOf(text, modelAWallA, 'Custom_B')[0].members.get('Layers')).toMatchObject({
      type: 'IFCPROPERTYLISTVALUE', args: "'Layers',$,(IFCLABEL('a1'),IFCLABEL('a2')),$",
    });
    expect(extractPropertiesOnDemand(mergedStore, modelAWallA).find((p) => p.name === 'Custom_B')
      ?.properties.find((p) => p.name === 'Layers')).toMatchObject({ dataType: 'IFCLABEL', values: ['a1', 'a2'] });
    expect(merged.stats.warnings).toContainEqual(expect.stringMatching(/ModelA:.*#20.*Custom_B.*Layers.*empty list.*IFC2X3/));
  });

  it('leaves out a scalar text given as List with a warning while keeping null clear working', async () => {
    const store = await parse(SHARED_PSET_IFC);
    const view = liveView(store);
    view.setProperty(WALL_A, 'Custom_B', 'Layers', 'a, b', PropertyValueType.List);
    const result = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const text = new TextDecoder().decode(result.content);
    expect(psetMembersOf(text, WALL_A, 'Custom_B')[0].members.get('Layers')).toMatchObject({
      id: 31, type: 'IFCPROPERTYLISTVALUE', args: "'Layers',$,(IFCLABEL('p'),IFCLABEL('q')),$",
    });
    expect(result.stats.warnings).toContainEqual(expect.stringMatching(/#20.*Custom_B.*Layers.*non-list string.*edit left out/));

    const clearView = liveView(store);
    clearView.setProperty(WALL_A, 'Custom_B', 'Layers', null, PropertyValueType.List);
    const cleared = new StepExporter(store, clearView).export({ schema: 'IFC4', applyMutations: true });
    const clearedText = new TextDecoder().decode(cleared.content);
    expect(psetMembersOf(clearedText, WALL_A, 'Custom_B')[0].members.get('Layers')).toMatchObject({
      type: 'IFCPROPERTYSINGLEVALUE', args: "'Layers',$,$,$",
    });
    expect(cleared.stats.warnings.some((w) => w.includes('Layers'))).toBe(false);
  });

  it('leaves out new bad list properties without emitting empty sets or dangling references', async () => {
    const sparse: string[] = [];
    sparse[1] = 'a';
    const badCases: Array<[string, string | Array<string | number | boolean | null | string[]>, RegExp]> = [
      ['NullItem', [1, null], /#20.*Pset_OnlyBad.*NullItem.*empty member \(null\)/],
      ['SparseGap', sparse, /#20.*Pset_OnlyBad.*SparseGap.*missing member \(sparse gap\)/],
      ['NestedItems', [['a,b'], ['a', 'b']], /#20.*Pset_OnlyBad.*NestedItems.*nested list/],
      ['NestedLong', [['😀'.repeat(256)]], /#20.*Pset_OnlyBad.*NestedLong.*nested list/],
      ['ScalarText', 'a, b', /#20.*Pset_OnlyBad.*ScalarText.*non-list string/],
    ];
    for (const [name, value, pattern] of badCases) {
      const store = await parse(SHARED_PSET_IFC);
      const view = liveView(store);
      view.setAttribute(WALL_A, 'Name', 'Valid Name');
      view.setProperty(WALL_A, 'Pset_OnlyBad', name, value, PropertyValueType.List);
      const result = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
      const text = new TextDecoder().decode(result.content);
      expect(records(text).get(WALL_A)?.args).toContain("'Valid Name'");
      expect(psetMembersOf(text, WALL_A, 'Pset_OnlyBad')).toHaveLength(0);
      expect(text).not.toContain('Pset_OnlyBad');
      expect(text).not.toContain(`'${name}'`);
      const recs = records(text);
      for (const rec of recs.values()) {
        if (rec.type === 'IFCRELDEFINESBYPROPERTIES') expect(recs.has(refs(rec.args).at(-1)!)).toBe(true);
      }
      expect(result.stats.warnings).toContainEqual(expect.stringMatching(pattern));
      expect(view.getPropertyMutation(WALL_A, 'Pset_OnlyBad', name)).toBeDefined();
    }
  });

  it.each([
    ['renamed in place', 'Custom_B'],
    ['moved to another set', 'Other_Set'],
  ] as const)('keeps existing fallback output with a warning when a bad list is %s', async (_label, destSet) => {
    const store = await parse(SHARED_PSET_IFC);
    const view = liveView(store);
    view.renameProperty([WALL_A], { psetName: 'Custom_B', propName: 'Layers' }, { psetName: destSet, propName: 'Depths' });
    view.setProperty(WALL_A, destSet, 'Depths', [1, null], PropertyValueType.List);
    const result = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const text = new TextDecoder().decode(result.content);
    expect(psetMembersOf(text, WALL_A, destSet)[0].members.get('Depths')).toMatchObject({
      type: 'IFCPROPERTYLISTVALUE', args: "'Depths',$,(IFCLABEL('1'),$),$",
    });
    expect(psetMembersOf(text, WALL_A, 'Custom_B')[0].members.get('B1')).toBeDefined();
    expect(result.stats.warnings).toContainEqual(
      expect.stringMatching(new RegExp(`#20.*${destSet}.*Depths.*empty member \\(null\\).*fallback output.*renamed or moved`)),
    );
  });

  it('keeps existing fallback output with a warning when an element has multiple sets with the same name', async () => {
    const secondGuid = '3wkd_mjInDCfOthy7w_A61';
    const source = SHARED_PSET_IFC
      .replace("(IFCLABEL('p'),IFCLABEL('q')),$", '(IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(20.)),#10')
      .replace('ENDSEC;\nEND-ISO-10303-21;', [
        "#42=IFCPROPERTYSINGLEVALUE('Extra',$,IFCLABEL('keep'),$);",
        `#43=IFCPROPERTYSET('${secondGuid}',$,'Custom_B',$,(#42));`,
        "#44=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#20),#43);",
        'ENDSEC;', 'END-ISO-10303-21;',
      ].join('\n'));
    const store = await parse(source);
    const view = liveView(store);
    view.setProperty(WALL_A, 'Custom_B', 'B1', 'edited', PropertyValueType.Label);
    view.setProperty(WALL_A, 'Custom_B', 'Layers', [null], PropertyValueType.List);
    const result = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const text = new TextDecoder().decode(result.content);
    const sets = psetMembersOf(text, WALL_A, 'Custom_B');
    expect(sets).toHaveLength(2);
    const first = sets.find((s) => s.members.has('B1'))!;
    const second = sets.find((s) => s.guid === secondGuid)!;
    expect(first.members.get('B1')?.args).toContain("'edited'");
    expect(first.members.get('Layers')).toMatchObject({ type: 'IFCPROPERTYLISTVALUE', args: "'Layers',$,($),$" });
    expect(second.members.get('Extra')).toMatchObject({
      id: 42, type: 'IFCPROPERTYSINGLEVALUE', args: "'Extra',$,IFCLABEL('keep'),$",
    });
    expect(result.stats.warnings).toContainEqual(
      expect.stringMatching(/#20.*Custom_B.*Layers.*empty member \(null\).*fallback output.*multiple sets named 'Custom_B'/),
    );
  });

  it('keeps literal "null" and "undefined" strings across save, reopen and a second edit', async () => {
    const first = await exportEdited((view) => {
      view.setProperty(WALL_A, 'Custom_B', 'Tags', ['東京', 'null', 'undefined'], PropertyValueType.List);
    });
    const extracted = extractPropertiesOnDemand(first.store, WALL_A)
      .find((p) => p.name === 'Custom_B')!.properties.find((p) => p.name === 'Tags');
    expect(extracted).toMatchObject({ dataType: 'IFCLABEL', values: ['東京', 'null', 'undefined'] });

    const view2 = liveView(first.store);
    view2.setProperty(WALL_A, 'Custom_B', 'Tags', [...extracted!.values!, 'Z'], PropertyValueType.List);
    const secondText = new TextDecoder().decode(new StepExporter(first.store, view2).export({ schema: 'IFC4', applyMutations: true }).content);
    const secondStore = await parse(secondText);
    const saved = extractPropertiesOnDemand(secondStore, WALL_A)
      .find((p) => p.name === 'Custom_B')!.properties.find((p) => p.name === 'Tags');
    expect(saved).toMatchObject({ dataType: 'IFCLABEL', values: ['東京', 'null', 'undefined', 'Z'] });
  });

  it('a deleted member is dropped from the copy and kept in the shared original', async () => {
    const { text } = await exportEdited((view) => {
      view.deleteProperty(WALL_A, 'Custom_B', 'Layers');
    });
    const { Layers: _removed, ...rest } = SOURCE_KINDS;
    expect(customBSets(text, WALL_A)).toEqual([{ guid: expect.any(String), kinds: rest }]);
    expect(customBSets(text, WALL_B)).toEqual([{ guid: SHARED_GUID, kinds: SOURCE_KINDS }]);
  });
});

it('#9296 editing a copied owner retains a definition named by separate surviving relationships', async () => {
  const source = SHARED_PSET_IFC.replace('(#20,#21,#22),#40', '(#20),#40')
    .replace('ENDSEC;\nEND-ISO', `#42=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#21),#40);
#43=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M3',$,$,$,(#22),#40);
ENDSEC;\nEND-ISO`);
  const { text, store } = await exportEdited(view => {
    view.setProperty(WALL_B, 'Custom_B', 'B1', 'copy override', PropertyValueType.Label);
  }, source);
  expect(customBValues(store, WALL_A)).toMatchObject({ B1: 'b1' });
  expect(customBValues(store, WALL_B)).toMatchObject({ B1: 'copy override' });
  expect(customBValues(store, WALL_C)).toMatchObject({ B1: 'b1' });
  for (const id of [WALL_A, WALL_C]) expect(customBSets(text, id)).toEqual([{ guid: SHARED_GUID, kinds: SOURCE_KINDS }]);
});

it('#9296 a quantity definition survives while another relationship still uses it', async () => {
  const source = SHARED_PSET_IFC.replace('ENDSEC;\nEND-ISO', `
#50=IFCQUANTITYLENGTH('Length',$,$,5.,$);
#51=IFCELEMENTQUANTITY('1yqM3I0Wn6ah7BCQg6Cf_U',$,'Qto_WallBaseQuantities',$,$,(#50));
#52=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#20),#51);
#53=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M3',$,$,$,(#21),#51);
#54=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M4',$,$,$,(#22),#51);
ENDSEC;\nEND-ISO`);
  const data = await parse(source), view = liveView(data);
  view.setQuantityExtractor(id => extractQuantitiesOnDemand(data, id));
  view.setQuantity(WALL_B, 'Qto_WallBaseQuantities', 'Length', 6, QuantityType.Length);
  const output = new StepExporter(data, view).export({ schema: 'IFC4', applyMutations: true }).content;
  const text = new TextDecoder().decode(output), recs = records(text), reopened = await parse(text);
  expect(recs.get(51)?.type, 'saved quantity definition remains available').toBe('IFCELEMENTQUANTITY');
  for (const [id, length] of [[WALL_A, 5], [WALL_B, 6], [WALL_C, 5]]) {
    expect(extractQuantitiesOnDemand(reopened, id).find(set => set.name === 'Qto_WallBaseQuantities')
      ?.quantities.find(quantity => quantity.name === 'Length')?.value).toBe(length);
  }
  for (const record of recs.values()) if (record.type === 'IFCRELDEFINESBYPROPERTIES') {
    expect(recs.has(refs(record.args).at(-1)!)).toBe(true);
  }
});

it('repeated source atoms stay aligned with effective rows when an earlier duplicate atom is tombstoned', async () => {
  const repeated = SHARED_PSET_IFC.replace('ENDSEC;\nEND-ISO', [
    "#70=IFCPROPERTYSINGLEVALUE('X',$,IFCREAL(1.),$);",
    "#71=IFCPROPERTYSINGLEVALUE('X',$,IFCREAL(2.),$);",
    "#72=IFCPROPERTYSINGLEVALUE('X',$,IFCREAL(3.),$);",
    "#73=IFCPROPERTYSINGLEVALUE('Y',$,IFCLABEL('old'),$);",
    "#74=IFCPROPERTYSET('1yqM3I0Wn6ah7BCQg6Cf_Z',$,'Pset_Dup',$,(#70,#71,#72,#73));",
    "#75=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M9',$,$,$,(#20),#74);",
    'ENDSEC;\nEND-ISO',
  ].join('\n'));
  const run = async (deleteFirst: boolean): Promise<unknown[]> => {
    const store = await parse(repeated);
    const view = new MutablePropertyView(null, 'test-model');
    view.setOnDemandExtractor((id, current = view, occurrenceId = id) => extractPropertiesOnDemand(store, id, current, occurrenceId));
    if (deleteFirst) view.deleteEntity(70);
    view.setProperty(WALL_A, 'Pset_Dup', 'Y', 'edited', PropertyValueType.Label);
    const output = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content;
    const reopened = await parse(new TextDecoder().decode(output));
    return extractPropertiesOnDemand(reopened, WALL_A)
      .find((s) => s.name === 'Pset_Dup')!
      .properties.filter((p) => p.name === 'X')
      .map((p) => p.value);
  };
  expect(await run(false)).toEqual([1, 2, 3]);
  expect(await run(true)).toEqual([2, 3]);
});

it('leaves no old property members when a hidden owner was also edited (#14891)', async () => {
  const source = SHARED_PSET_IFC
    .replace(/^(#2[0-2]=)IFCWALL\(([^\n]+),\$,\$\);$/gm, (_line, id: string, head: string) => id + 'IFCSPACE(' + head + ',$,.ELEMENT.,$,$);')
    .replace("'B1',$,IFCLABEL('b1')", "'Reference',$,IFCLABEL('old')");
  const { text, store } = await exportEdited(view => {
    view.deleteProperty(WALL_A, 'Custom_B', 'Range');
    view.setProperty(WALL_B, 'Custom_B', 'Reference', 'only-b', PropertyValueType.Label);
    view.deleteProperty(WALL_B, 'Custom_B', 'Layers');
  }, source, new Set([WALL_A, WALL_C]));
  const recs = records(text);
  expect(customBValues(store, WALL_B)).toMatchObject({ Reference: 'only-b' });
  expect(customBValues(store, WALL_B)).not.toHaveProperty('Layers');
  expect(recs.has(WALL_A) || recs.has(WALL_C)).toBe(false);
  expect([30, 31, 40, 41].filter(id => recs.has(id)), 'orphaned source property members').toEqual([]);
  expect(recs.get(34)?.type).toBe('IFCPROPERTYBOUNDEDVALUE');
});

it.each([false, true])('keeps a nested candidate only when a written record reaches it (%s) (#14891)', async reachable => {
  let source = SHARED_PSET_IFC
    .replace(/^(#2[0-2]=)IFCWALL\(([^\n]+),\$,\$\);$/gm, (_line, id: string, head: string) => id + 'IFCSPACE(' + head + ',$,.ELEMENT.,$,$);')
    .replace("'B1',$,IFCLABEL('b1')", "'Reference',$,IFCLABEL('old')")
    .replace("'Nested',$,'Usage',(#36)", "'Nested',$,'Usage',(#30)");
  if (reachable) {
    source = source.replace('ENDSEC;\nEND-ISO', `
#42=IFCCOMPLEXPROPERTY('Outer',$,'Usage',(#37));
#43=IFCPROPERTYSET('1yqM3I0Wn6ah7BCQg6Cf_U',$,'Kept',$,(#42));
#44=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#21),#43);
ENDSEC;
END-ISO`);
  }
  const { text, store } = await exportEdited(view => {
    view.deleteProperty(WALL_A, 'Custom_B', 'Range');
    view.setProperty(WALL_B, 'Custom_B', 'Reference', 'only-b', PropertyValueType.Label);
    view.deleteProperty(WALL_B, 'Custom_B', 'Layers');
    view.deleteProperty(WALL_B, 'Custom_B', 'Nested');
  }, source, new Set([WALL_A, WALL_C]));
  expect(customBValues(store, WALL_B)).toMatchObject({ Reference: 'only-b' });
  expect(customBValues(store, WALL_B)).not.toHaveProperty('Nested');
  const recs = records(text);
  if (reachable) expect(recs.get(42)?.args).toContain('(#37)');
  expect([37, 30].filter(id => recs.has(id))).toEqual(reachable ? [37, 30] : []);
});

it('leaves no old quantity members when a hidden owner was also edited (#14891)', async () => {
  const qset = 'Qto_WallBaseQuantities';
  const source = SHARED_PSET_IFC.replace('ENDSEC;\nEND-ISO', `
#50=IFCQUANTITYLENGTH('Length',$,$,5.,$);
#51=IFCQUANTITYLENGTH('Width',$,$,4.,$);
#52=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#55=IFCELEMENTQUANTITY('1yqM3I0Wn6ah7BCQg6Cf_U',$,'${qset}',$,$,(#50,#51,#52));
#56=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#20,#21,#22),#55);
ENDSEC;
END-ISO`);
  const data = await parse(source);
  const view = liveView(data);
  view.setQuantityExtractor(id => extractQuantitiesOnDemand(data, id));
  view.deleteQuantity(WALL_A, qset, 'Height');
  view.setQuantity(WALL_B, qset, 'Length', 6, QuantityType.Length);
  view.deleteQuantity(WALL_B, qset, 'Width');
  const result = new StepExporter(data, view).export({
    schema: 'IFC4',
    applyMutations: true,
    visibleOnly: true,
    hiddenEntityIds: new Set([WALL_A, WALL_C]),
  });
  const text = new TextDecoder().decode(result.content);
  const quantities = extractQuantitiesOnDemand(await parse(text), WALL_B).find(set => set.name === qset)?.quantities;
  expect(quantities).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'Length', value: 6 }),
    expect.objectContaining({ name: 'Height', value: 3 }),
  ]));
  expect(quantities?.map(quantity => quantity.name).sort()).toEqual(['Height', 'Length']);
  const recs = records(text);
  expect([50, 51, 55, 56].filter(id => recs.has(id)), 'orphaned source quantity members').toEqual([]);
  expect(recs.get(52)?.type).toBe('IFCQUANTITYLENGTH');
});

it('keeps a member that a written complex property still uses (#14891)', async () => {
  const source = SHARED_PSET_IFC.replace('ENDSEC;\nEND-ISO', `
#42=IFCCOMPLEXPROPERTY('NestedRef',$,'Usage',(#30));
#43=IFCPROPERTYSET('1yqM3I0Wn6ah7BCQg6Cf_U',$,'Nested',$,(#42));
#44=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#21),#43);
ENDSEC;
END-ISO`);
  const { text, store } = await exportEdited(view => {
    view.deleteProperty(WALL_A, 'Custom_B', 'Range');
    view.setProperty(WALL_B, 'Custom_B', 'B1', 'only-b', PropertyValueType.Label);
  }, source, new Set([WALL_A, WALL_C]));
  expect(customBValues(store, WALL_B)).toMatchObject({ B1: 'only-b' });
  const recs = records(text);
  expect(recs.get(42)?.args).toContain('(#30)');
  expect(recs.get(30)?.args).toContain("IFCLABEL('b1')");
});

it('preserves an already unreferenced property in a full edited export (#14891)', async () => {
  const source = SHARED_PSET_IFC.replace('ENDSEC;\nEND-ISO',
    "#45=IFCPROPERTYSINGLEVALUE('Unattached',$,IFCLABEL('existing'),$);\nENDSEC;\nEND-ISO");
  const { text } = await exportEdited(view => {
    view.setProperty(WALL_B, 'Custom_B', 'B1', 'only-b', PropertyValueType.Label);
  }, source);
  expect(records(text).get(45)?.args).toBe("'Unattached',$,IFCLABEL('existing'),$");
});

it.each([false, true])('keeps a nested complex property chain when omitted owners are unedited (%s) (#14891)', async reachable => {
  let source = SHARED_PSET_IFC
    .replace("'B1',$,IFCLABEL('b1')", "'Reference',$,IFCLABEL('old')")
    .replace("'Nested',$,'Usage',(#36)", "'Nested',$,'Usage',(#30)");
  if (reachable) {
    source = source.replace('ENDSEC;\nEND-ISO', `
#42=IFCCOMPLEXPROPERTY('Outer',$,'Usage',(#37));
#43=IFCPROPERTYSET('1yqM3I0Wn6ah7BCQg6Cf_U',$,'Kept',$,(#42));
#44=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#21),#43);
ENDSEC;
END-ISO`);
  }
  const { text, store } = await exportEdited(view => {
    view.setProperty(WALL_B, 'Custom_B', 'Reference', 'only-b', PropertyValueType.Label);
    view.deleteProperty(WALL_B, 'Custom_B', 'Layers');
    view.deleteProperty(WALL_B, 'Custom_B', 'Nested');
  }, source, new Set([WALL_A, WALL_C]));
  expect(customBValues(store, WALL_B)).toMatchObject({ Reference: 'only-b' });
  expect(customBValues(store, WALL_B)).not.toHaveProperty('Nested');
  const recs = records(text);
  if (reachable) expect(recs.get(42)?.args).toContain('(#37)');
  expect([37, 30].filter(id => recs.has(id))).toEqual(reachable ? [37, 30] : []);
});

it('keeps a source member referenced by a reused complex property in the same set (#14891)', async () => {
  const source = SHARED_PSET_IFC
    .replace("'B1',$,IFCLABEL('b1')", "'Reference',$,IFCLABEL('old')")
    .replace("'Nested',$,'Usage',(#36)", "'Nested',$,'Usage',(#30)");
  const { text, store } = await exportEdited(view => {
    view.setProperty(WALL_B, 'Custom_B', 'Reference', 'only-b', PropertyValueType.Label);
  }, source, new Set([WALL_A, WALL_C]));
  expect(customBValues(store, WALL_B)).toMatchObject({ Reference: 'only-b' });
  const recs = records(text);
  expect(recs.get(37)?.args).toContain('(#30)');
  expect(recs.get(30)?.args).toContain("IFCLABEL('old')");
});

it.each([false, true])('keeps a nested physical complex quantity chain only when a kept quantity set reaches it (%s) (#14891)', async reachable => {
  const qset = 'Qto_WallBaseQuantities';
  let extra = `
#50=IFCQUANTITYLENGTH('Length',$,$,5.,$);
#51=IFCQUANTITYLENGTH('Width',$,$,4.,$);
#52=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#57=IFCPHYSICALCOMPLEXQUANTITY('InnerQty',$,(#50),'Part',$,$);
#55=IFCELEMENTQUANTITY('1yqM3I0Wn6ah7BCQg6Cf_U',$,'${qset}',$,$,(#50,#51,#52,#57));
#56=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#20,#21,#22),#55);`;
  if (reachable) {
    extra += `
#58=IFCPHYSICALCOMPLEXQUANTITY('OuterQty',$,(#57),'Part',$,$);
#59=IFCELEMENTQUANTITY('1yqM3I0Wn6ah7BCQg6Cf_V',$,'Qto_Kept',$,$,(#58));
#60=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M3',$,$,$,(#21),#59);`;
  }
  const source = SHARED_PSET_IFC.replace('ENDSEC;\nEND-ISO', `${extra}\nENDSEC;\nEND-ISO`);
  const data = await parse(source);
  const view = liveView(data);
  view.setQuantityExtractor(id => extractQuantitiesOnDemand(data, id));
  view.deleteQuantitySet(WALL_B, qset);
  const result = new StepExporter(data, view).export({
    schema: 'IFC4',
    applyMutations: true,
    visibleOnly: true,
    hiddenEntityIds: new Set([WALL_A, WALL_C]),
  });
  const text = new TextDecoder().decode(result.content);
  const recs = records(text);
  expect([51, 52, 55, 56].filter(id => recs.has(id)), 'orphaned source quantity records').toEqual([]);
  if (reachable) expect(recs.get(58)?.args).toContain('(#57)');
  expect([57, 50].filter(id => recs.has(id))).toEqual(reachable ? [57, 50] : []);
});
