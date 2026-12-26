/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15105: the journal keeps an undone edit. The sets it names are saved as the
 * file has them: same record, same GlobalId, same relation, an empty set of the
 * same name included. An edit that is in effect is still written.
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, replayPropertyMutation, replayQuantityMutation, type Mutation } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';

const SCHEMAS = ['IFC2X3', 'IFC4', 'IFC4X3'] as const;
type Schema = typeof SCHEMAS[number];

const file = (schema: Schema): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('${schema === 'IFC4X3' ? 'IFC4X3_ADD2' : schema}'));
ENDSEC;
DATA;
#1=IFCWALL('0WallGlobalId000000001',#5,'Wall',$,$,$,$,$${schema === 'IFC2X3' ? '' : ',$'});
#2=IFCPERSON($,'A',$,$,$,$,$,$);
#3=IFCORGANIZATION($,'O',$,$,$);
#4=IFCPERSONANDORGANIZATION(#2,#3,$);
#5=IFCOWNERHISTORY(#4,#6,$,.ADDED.,$,$,$,0);
#6=IFCAPPLICATION(#3,'1','App','app');
#11=IFCPROPERTYSET('0FilledSetGlobalId0011',#5,'P',$,(#13));
#12=IFCRELDEFINESBYPROPERTIES('0FilledRelGlobalId0012',#5,$,$,(#1),#11);
#13=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('A'),$);
#21=IFCPROPERTYSET('0OtherSetGlobalId00021',#5,'Other',$,(#23));
#22=IFCRELDEFINESBYPROPERTIES('0OtherRelGlobalId00022',#5,$,$,(#1),#21);
#23=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('new'),$);
#31=IFCPROPERTYSET('0EmptySetGlobalId00031',#5,'P',$,());
#32=IFCRELDEFINESBYPROPERTIES('0EmptyRelGlobalId00032',#5,$,$,(#1),#31);
#41=IFCELEMENTQUANTITY('0QuantSetGlobalId00041',#5,'Q',$,$,(#43));
#42=IFCRELDEFINESBYPROPERTIES('0QuantRelGlobalId00042',#5,$,$,(#1),#41);
#43=IFCQUANTITYLENGTH('Length',$,$,3.${schema === 'IFC2X3' ? '' : ',$'});
ENDSEC;
END-ISO-10303-21;
`;

async function open(schema: Schema, text = file(schema)) {
  const bytes = new TextEncoder().encode(text);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  view.setQuantityExtractor((id) => extractQuantitiesOnDemand(store, id));
  /** The data records of the saved file, without the header. */
  const save = (): string[] =>
    new TextDecoder()
      .decode(new StepExporter(store, view).export({ schema, applyMutations: true }).content)
      .split('\n').map((line) => line.trim()).filter((line) => line.startsWith('#'));
  const undo = (row: Mutation) => { view.replayRecord(row, 'undo', () => view.restoreSetOverlay(row.setOverlay!.before)); };
  const redo = (row: Mutation) => { view.replayRecord(row, 'redo', () => view.restoreSetOverlay(row.setOverlay!.after)); };
  return { store, view, save, undo, redo, untouched: save() };
}

/** The records of `lines` with these numbers. */
const records = (lines: string[], ...ids: number[]) => lines.filter((line) => ids.includes(Number(/^#(\d+)/.exec(line)![1])));
/** The property values that are reached from a set, as `name=value`. */
const values = (lines: string[]) => {
  const members = new Set(lines.filter((line) => line.includes('=IFCPROPERTYSET(')).flatMap((line) => /\(([^()]*)\)\);$/.exec(line)![1].split(',')));
  return lines.flatMap((line) => {
    const match = /^(#\d+)=IFCPROPERTYSINGLEVALUE\('([^']*)',\$,IFCLABEL\('([^']*)'\)/.exec(line);
    return match && members.has(match[1]) ? [`${match[2]}=${match[3]}`] : [];
  }).sort();
};
const P = [11, 12, 13, 31, 32];
const OTHER = [21, 22, 23];

describe.each(SCHEMAS)('saving after an undone edit in %s (#15105)', (schema) => {
  it('keeps both sets of a name, one of them empty, with their GlobalIds and relations', async () => {
    const { view, save, undo, redo, untouched } = await open(schema);
    expect(records(untouched, ...P)).toHaveLength(5);

    const deletion = view.deletePropertySet(1, 'P');
    expect(records(save(), 11, 12, 31, 32)).toEqual([]);
    undo(deletion);
    expect(save()).toEqual(untouched);

    redo(deletion);
    expect(records(save(), 11, 12, 31, 32)).toEqual([]);
    undo(deletion);
    expect(save()).toEqual(untouched);
  });

  it('writes a live edit of another set beside an undone deletion', async () => {
    const { view, save, undo, untouched } = await open(schema);
    undo(view.deletePropertySet(1, 'P'));
    view.setProperty(1, 'Other', 'Status', 'existing');
    const saved = save();
    expect(records(saved, ...P)).toEqual(records(untouched, ...P));
    expect(saved.join('\n')).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('existing'),$)");
    expect(saved.join('\n')).not.toContain("IFCLABEL('new')");
  });

  it('writes a real edit of the set whose deletion was undone', async () => {
    const { view, save, undo, untouched } = await open(schema);
    undo(view.deletePropertySet(1, 'P'));
    view.setProperty(1, 'P', 'Reference', 'B');
    const saved = save();
    expect(saved.join('\n')).toContain("IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('B'),$)");
    expect(saved.join('\n')).not.toContain("IFCLABEL('A')");
    expect(records(saved, ...OTHER)).toEqual(records(untouched, ...OTHER));
    expect(records(saved, 31, 32)).toEqual(records(untouched, 31, 32));
  });

  it('removes the empty source namesake when the set is renamed', async () => {
    const { view, save } = await open(schema);
    view.renameProperty([1], { psetName: 'P' }, { psetName: 'Renamed' });
    const saved = save();
    expect(records(saved, 11, 12, 31, 32)).toEqual([]);
    expect(saved.filter(line => line.includes('=IFCPROPERTYSET(') && line.includes("'Renamed'"))).toHaveLength(1);
    expect(values(saved)).toContain('Reference=A');
  });

  it('writes an edit made before the undone deletion', async () => {
    const { view, save, undo } = await open(schema);
    view.setProperty(1, 'P', 'Reference', 'B');
    undo(view.deletePropertySet(1, 'P'));
    expect(save().join('\n')).toContain("IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('B'),$)");
  });

  it('keeps a quantity set whose deletion was undone', async () => {
    const { view, save, undo, redo, untouched } = await open(schema);
    const deletion = view.deleteQuantitySet(1, 'Q');
    undo(deletion);
    expect(save()).toEqual(untouched);
    redo(deletion);
    expect(records(save(), 41, 42)).toEqual([]);
  });

  it('keeps the set after an undone property edit and an undone quantity edit', async () => {
    const { view, save, untouched } = await open(schema);
    const edit = view.setProperty(1, 'P', 'Reference', 'B')!;
    view.replayRecord(edit, 'undo', () => view.removePropertyMutation(1, 'P', 'Reference'));
    const quantity = view.setQuantity(1, 'Q', 'Length', 5, QuantityType.Length);
    replayQuantityMutation(view, quantity, 'undo', true);
    expect(save()).toEqual(untouched);
  });

  it('writes a value that is shown again although the journal still has its edits as undone', async () => {
    const { view, save } = await open(schema);
    const [first, second] = [view.setProperty(1, 'P', 'Reference', 'B')!, view.setProperty(1, 'P', 'Reference', 'C')!];
    const [short, long] = [4, 5].map((value) => view.setQuantity(1, 'Q', 'Length', value, QuantityType.Length));
    // Out of order, and the redo is an ordinary write that does not name the edit.
    replayPropertyMutation(view, first, 'undo', true);
    view.setProperty(1, 'P', 'Reference', second.newValue!, second.valueType, undefined, true);
    replayQuantityMutation(view, short, 'undo', true);
    view.setQuantity(1, 'Q', 'Length', Number(long.newValue), QuantityType.Length, undefined, true);
    expect(view.getMutations().every((row) => row.undone)).toBe(true);
    const saved = save();
    expect(values(saved)).toEqual(['Reference=C', 'Status=new']);
    expect(saved.join('\n')).toContain("IFCQUANTITYLENGTH('Length',$,$,5.");
  });

  it('writes a quantity that is shown again when the view was given no quantities of the file', async () => {
    const { store } = await open(schema);
    const view = new MutablePropertyView(null, 'm'); // Not saved before: the first save looks the quantities up itself.
    const edit = view.setQuantity(1, 'Q', 'Length', 4, QuantityType.Length);
    replayQuantityMutation(view, edit, 'undo', true);
    view.setQuantity(1, 'Q', 'Length', 5, QuantityType.Length, undefined, true);
    expect(view.getMutations().every((row) => row.undone)).toBe(true);
    const { content } = new StepExporter(store, view).export({ schema, applyMutations: true });
    expect(new TextDecoder().decode(content)).toContain("IFCQUANTITYLENGTH('Length',$,$,5.");
  });

  it('writes a change of only the type after an undone edit', async () => {
    const { view, save } = await open(schema);
    replayPropertyMutation(view, view.setProperty(1, 'P', 'Reference', 'B')!, 'undo', true);
    view.setProperty(1, 'P', 'Reference', 'A', PropertyValueType.Text, undefined, true);
    replayQuantityMutation(view, view.setQuantity(1, 'Q', 'Length', 4, QuantityType.Length), 'undo', true);
    view.setQuantity(1, 'Q', 'Length', 3, QuantityType.Area, undefined, true);
    expect(view.getMutations().every((row) => row.undone)).toBe(true);
    const saved = save().join('\n');
    expect(saved).toContain("IFCPROPERTYSINGLEVALUE('Reference',$,IFCTEXT('A'),$)");
    expect(saved).toContain("IFCQUANTITYAREA('Length',$,$,3.");
  });

  it('writes a change of only the type of one member after an undone edit of another', async () => {
    const two = file(schema).replace('(#13));', '(#13,#14));').replace('(#43));', '(#43,#45));').replace('ENDSEC;\nEND-ISO', `#14=IFCPROPERTYSINGLEVALUE('Second',$,IFCLABEL('S'),$);
#45=IFCQUANTITYLENGTH('Height',$,$,7.${schema === 'IFC2X3' ? '' : ',$'});
ENDSEC;
END-ISO`);
    const { view, save, untouched } = await open(schema, two);
    replayPropertyMutation(view, view.setProperty(1, 'P', 'Reference', 'B')!, 'undo', true);
    replayQuantityMutation(view, view.setQuantity(1, 'Q', 'Length', 4, QuantityType.Length), 'undo', true);
    expect(save()).toEqual(untouched);
    view.setProperty(1, 'P', 'Second', 'S', PropertyValueType.Text, undefined, true);
    view.setQuantity(1, 'Q', 'Height', 7, QuantityType.Area, undefined, true);
    expect(view.getMutations().every((row) => row.undone)).toBe(true);
    const saved = save().join('\n');
    expect(saved).toContain("IFCPROPERTYSINGLEVALUE('Second',$,IFCTEXT('S'),$)");
    expect(saved).toContain("IFCQUANTITYAREA('Height',$,$,7.");
  });

  it('writes a change of only the type after an undone deletion of the whole set', async () => {
    const { view, save, undo } = await open(schema);
    view.setProperty(1, 'P', 'Reference', 'A', PropertyValueType.Text, undefined, true);
    undo(view.deletePropertySet(1, 'P')!);
    view.setQuantity(1, 'Q', 'Length', 3, QuantityType.Area, undefined, true);
    undo(view.deleteQuantitySet(1, 'Q')!);
    expect(view.getMutations().every((row) => row.undone)).toBe(true);
    const saved = save().join('\n');
    expect(saved).toContain("IFCPROPERTYSINGLEVALUE('Reference',$,IFCTEXT('A'),$)");
    expect(saved).toContain("IFCQUANTITYAREA('Length',$,$,3.");
  });

  it('writes that only the unit of a quantity was taken away after an undone edit', async () => {
    const stated = file(schema).replace("IFCQUANTITYLENGTH('Length',$,$", "IFCQUANTITYLENGTH('Length',$,#44").replace('ENDSEC;\nEND-ISO', '#44=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);\nENDSEC;\nEND-ISO');
    const { view, save, untouched } = await open(schema, stated);
    replayQuantityMutation(view, view.setQuantity(1, 'Q', 'Length', 4, QuantityType.Length), 'undo', true);
    expect(save()).toEqual(untouched);
    view.setQuantity(1, 'Q', 'Length', 3, QuantityType.Length, null, true);
    expect(view.getMutations().every((row) => row.undone)).toBe(true);
    expect(save().join('\n')).toContain("IFCQUANTITYLENGTH('Length',$,$,3.");
  });

  it('keeps a set beside a detached one of the same name after an undone edit', async () => {
    const twin = file(schema).replace("'P',$,()", "'P',$,(#33)").replace('ENDSEC;\nEND-ISO', "#33=IFCPROPERTYSINGLEVALUE('Twin',$,IFCLABEL('T'),$);\nENDSEC;\nEND-ISO");
    const { view, save, untouched } = await open(schema, twin);
    view.deletePropertySet(1, 'P', { globalId: '0EmptySetGlobalId00031' });
    const detached = save();
    expect(records(detached, ...P)).toEqual(records(untouched, 11, 12, 13));
    replayPropertyMutation(view, view.setProperty(1, 'P', 'Reference', 'B')!, 'undo', true);
    expect(save()).toEqual(detached);
  });

  it('leaves the file as it was after an undone creation of a set', async () => {
    const { view, save, undo, redo, untouched } = await open(schema);
    const creation = view.createPropertySet(1, 'Added', [{ name: 'X', value: 'x', type: PropertyValueType.Label }]);
    expect(save().join('\n')).toContain("'Added'");
    undo(creation);
    expect(save()).toEqual(untouched);
    redo(creation);
    expect(save().join('\n')).toContain("'Added'");
  });

  it.each(['P', 'Other'])('leaves the file as it was after an undone rename of a property into %s', async (target) => {
    const { view, save, untouched } = await open(schema);
    view.renameProperty([1], { psetName: 'P', propName: 'Reference' }, { psetName: target, propName: 'Moved' });
    const renamed = values(save());
    expect(renamed).toContain('Moved=A');
    expect(renamed).not.toContain('Reference=A');

    const rows = [...view.getMutations()];
    expect(rows).toHaveLength(2);
    for (const row of [...rows].reverse()) replayPropertyMutation(view, row, 'undo', true);
    expect(save()).toEqual(untouched);

    for (const row of rows) replayPropertyMutation(view, row, 'redo', true);
    expect(values(save())).toEqual(renamed);
  });

  it.each([['P', 'removal'], ['P', 'write'], ['Other', 'removal'], ['Other', 'write']] as const)('writes a rename into %s of which only the %s was undone', async (target, half) => {
    const { view, save } = await open(schema);
    view.renameProperty([1], { psetName: 'P', propName: 'Reference' }, { psetName: target, propName: 'Moved' });
    const row = view.getMutations().find(({ renameRemoval }) => Boolean(renameRemoval) === (half === 'removal'))!;
    replayPropertyMutation(view, row, 'undo', true);
    const shown = view.getForEntity(1).flatMap((set) => set.properties.map(({ name, value }) => `${name}=${value}`)).sort();
    expect(values(save())).toEqual(shown);
  });
});
