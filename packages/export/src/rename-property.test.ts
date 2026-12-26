/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { PropertyValueType, type PropertySet } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor, restoreOverlay, snapshotOverlay, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { EntityExtractor, IfcParser, extractPropertiesOnDemand, extractTypeEntityOwnProperties, type IfcDataStore } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';
import { refuseUnwritableMembers, type LiveMember } from './step-pset-live-members.js';
import { editedSourceMemberUnits } from './step-pset-copy-on-write.js';
import { editedSourceEnumerations } from './step-property-set-enumerations.js';
import { generatePropertySetEntities } from './step-property-set-generators.js';
import type { PropertySetContext } from './step-property-set-readers.js';
import { createSourceRefReader } from './source-ref-bounds.js';
import { getEffectiveEntityIndex } from './effective-index.js';

const fixture = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('wall.ifc','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0aaaaaaaaaaaaaaaaaaaaa',$,'Wall',$,$,$,$,$,.NOTDEFINED.);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);
#5=IFCPROPERTYENUMERATION('States',(IFCLABEL('NEW'),IFCLABEL('EXISTING')),$);
#6=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);
#7=IFCPROPERTYSET('0bbbbbbbbbbbbbbbbbbbbb',$,'A','Original description',(#4,#6));
#8=IFCRELDEFINESBYPROPERTIES('0ccccccccccccccccccccc',$,$,$,(#1),#7);
ENDSEC;
END-ISO-10303-21;`;

const path = (psetName: string, propName?: string) => ({ psetName, propName });

async function setup(extra = '', source = fixture) {
  const bytes = new TextEncoder().encode(source.replace('ENDSEC;\nEND-ISO', extra + '\nENDSEC;\nEND-ISO'));
  const store = await new IfcParser().parseColumnar(bytes.buffer);
  const fresh = () => {
    const view = new MutablePropertyView(null, 'wall');
    view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));
    return view;
  };
  const view = fresh();
  const writeView = (current: MutablePropertyView) => new TextDecoder().decode(new StepExporter(store, current)
    .export({ schema: 'IFC4', applyMutations: true, timeStamp: '2026-01-01T00:00:00' }).content);
  return { store, view, write: () => writeView(view), fresh, writeView };
}

describe('renamed STEP property records', () => {
  // #13362: a deleted namesake cannot supply the replacement's source records.
  it('keeps source records and edited metadata when replacing a deleted set', async () => {
    const { view, write } = await setup(`#9=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(99.),#2);
#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B','Deleted',(#9));
#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);`);
    view.deletePropertySet(1, 'B');
    view.renameProperty([1], path('A'), path('B'));
    const first = write();
    expect.soft(first).toContain("IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3)");
    expect.soft(first).toContain("IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5)");
    expect.soft(first).toContain("IFCPROPERTYSET('0bbbbbbbbbbbbbbbbbbbbb',$,'B','Original description'");
    expect(first).not.toContain("'Deleted'");
    view.setProperty(1, 'B', 'Width', 40, PropertyValueType.Real);
    view.setProperty(1, 'B', 'Status', 'EXISTING');
    const edited = write();
    expect.soft(edited).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(40\.?0*\),#3\)/);
    expect(edited).toContain("IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('EXISTING')),#5)");
  });

  // #13362: an attribute edit changes the live Name but not the originating id.
  it('recovers a measure by source identity after a native Name edit', async () => {
    const { view, write } = await setup();
    view.setAttribute(4, 'Name', 'Breadth');
    view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
    const out = write();
    expect(out).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
    expect(out).not.toContain("'Breadth'");
  });

  // #13362 review 4904616893. The same path denotes different records in the two extractors.
  it.each(['file', 'live'])('keeps both records when a native edit reuses a name (%s extractor)', async mode => {
    const { store, view, write } = await setup();
    if (mode === 'live') view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
    view.setAttribute(4, 'Name', 'Breadth');
    view.setAttribute(6, 'Name', 'Width');
    view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
    const out = write();
    const measure = mode === 'file' ? 'Size' : 'Breadth';
    const enumeration = mode === 'file' ? 'Width' : 'Size';
    expect(out).toContain(`IFCPROPERTYSINGLEVALUE('${measure}','Nominal',IFCLENGTHMEASURE(35.),#3)`);
    expect(out).toContain(`IFCPROPERTYENUMERATEDVALUE('${enumeration}',$,(IFCLABEL('NEW')),#5)`);
  });

  it('recovers a structured member by source identity after a native Name edit', async () => {
    const { view, write } = await setup();
    view.setAttribute(6, 'Name', 'State');
    view.renameProperty([1], path('A', 'Status'), path('B', 'Phase'));
    const out = write();
    expect(out).toContain("IFCPROPERTYENUMERATEDVALUE('Phase',$,(IFCLABEL('NEW')),#5)");
    expect(out).not.toContain("'State'");
  });

  it('keeps the exact source Unit when an edited measure changes name', async () => {
    const { view, write } = await setup();
    view.setProperty(1, 'A', 'Width', 40, PropertyValueType.Real);
    view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
    // Two millimetre units make a fresh symbol lookup distinguishable from retaining #3.
    expect.soft(write()).toMatch(/IFCPROPERTYSINGLEVALUE\('Size',\$,IFCLENGTHMEASURE\(40\.?0*\),#3\)/);
    expect(view.getForEntity(1)[0].properties.find(p => p.name === 'Size'))
      .toMatchObject({ value: 40, unitSiScale: 0.001 });
  });

  it('preserves an edited enumeration across both a move and a set rename', async () => {
    const { view, write } = await setup();
    view.setProperty(1, 'A', 'Status', 'EXISTING');
    view.renameProperty([1], path('A', 'Status'), path('B', 'Phase'));
    view.renameProperty([1], path('B'), path('C'));
    expect(write()).toContain("IFCPROPERTYENUMERATEDVALUE('Phase',$,(IFCLABEL('EXISTING')),#5)");
  });

  it('refuses an unwritable member even when its whole set changes name', async () => {
    const { view, write } = await setup();
    view.setPositionalAttribute(6, 2, { typed: { type: 'IFC;BAD', value: 1 } });
    view.setProperty(1, 'A', 'Status', 'EXISTING');
    view.renameProperty([1], path('A'), path('B'));
    expect(write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  });

  it('does not transfer a masked set identity or description to its replacement', async () => {
    const { view, write } = await setup();
    view.deletePropertySet(1, 'A');
    view.createPropertySet(1, 'A', [{ name: 'Code', value: 'replacement' }]);
    view.renameProperty([1], path('A'), path('B'));
    const step = write();
    expect(step).toMatch(/IFCPROPERTYSET\('[^']+',\$,'B',\$,/);
    expect(step).not.toContain('0bbbbbbbbbbbbbbbbbbbbb');
    expect(step).not.toContain('Original description');
  });

  it('omits an orphaned old atom while preserving the renamed record verbatim', async () => {
    const { view, write } = await setup();
    view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
    const step = write();
    expect(step).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
    expect(step).not.toMatch(/^#4=/m);
  });

  it('retains the original atom for another set still referencing it', async () => {
    const { view, write } = await setup(`#9=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'Other',$,(#4));
#10=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#9);`);
    view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
    expect(write()).toContain("#4=IFCPROPERTYSINGLEVALUE('Width'");
  });

  // #13362
  it('writes the effective subtype of a member that was only retyped', async () => {
    const { view, write } = await setup();
    view.setEntityType(6, 'IfcPropertyListValue', null);
    view.renameProperty([1], path('A', 'Status'), path('A', 'Phase'));
    const out = write();
    expect(out).toMatch(/IFCPROPERTYLISTVALUE\('Phase'/);
    expect(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Phase'/);
  });

  // #13362
  it('writes the same renamed records after the history is exported and replayed', async () => {
    const { view, write, fresh, writeView } = await setup();
    view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
    view.renameProperty([1], path('A'), path('B'));
    const original = write();
    expect(original).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
    const replayed = fresh();
    replayed.importMutations(view.exportMutations());
    const normalize = (text: string) => text.replace(/^FILE_NAME.*$/m, '').replace(/'[0-9A-Za-z_$]{22}'/g, "'guid'");
    expect(normalize(writeView(replayed))).toBe(normalize(original));
  });

  // #13362 code review D. An unrelated rename enables source tracking for this owner.
  it('retains the native measure when another property reuses its old name', async () => {
    const { store, view, write } = await setup();
    view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
    view.setAttribute(4, 'Name', 'Breadth');
    view.setProperty(1, 'A', 'Width', 'new');
    view.renameProperty([1], path('A', 'Status'), path('A', 'Phase'));
    const out = write();
    expect(out).toContain("IFCPROPERTYSINGLEVALUE('Breadth','Nominal',IFCLENGTHMEASURE(35.),#3)");
    expect(out).toContain("IFCPROPERTYSINGLEVALUE('Width',$,IFCLABEL('new'),$)");
  });

  it('retains the native measure when a different member at its old name is deleted', async () => {
    const { store, view, write } = await setup(`#9=IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('ABC'),$);
#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B',$,(#9));
#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);`);
    view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
    view.setAttribute(4, 'Name', 'Breadth');
    view.setAttribute(6, 'Name', 'Width');
    view.deleteProperty(1, 'A', 'Width');
    view.renameProperty([1], path('B', 'Code'), path('B', 'Label'));
    const out = write();
    expect(out).toContain("IFCPROPERTYSINGLEVALUE('Breadth','Nominal',IFCLENGTHMEASURE(35.),#3)");
    expect(out).not.toContain('IFCPROPERTYENUMERATEDVALUE(');
  });

  // #13362 code review E. The extractor can already see the native Name.
  it('recovers an enumeration renamed from its current native name', async () => {
    const { store, view, write } = await setup();
    view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
    view.setAttribute(6, 'Name', 'State');
    view.renameProperty([1], path('A', 'State'), path('B', 'Phase'));
    const out = write();
    expect(out).toContain("IFCPROPERTYENUMERATEDVALUE('Phase',$,(IFCLABEL('NEW')),#5)");
    expect(out).not.toContain("'State'");
  });
});

it('detaches a shared type destination only from the renamed owner (#13362 N)', async () => {
  const { view, store, write } = await setup(`#9=IFCPROPERTYSINGLEVALUE('Old',$,IFCLABEL('shared'),$);
#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B','Deleted',(#9));
#11=IFCWALLTYPE('0eeeeeeeeeeeeeeeeeeeee',$,'Edited',$,$,(#7,#10),$,$,$,.STANDARD.);
#12=IFCWALLTYPE('0fffffffffffffffffffff',$,'Untouched',$,$,(#10),$,$,$,.STANDARD.);`);
  view.setOnDemandExtractor(id => extractTypeEntityOwnProperties(store, id));
  view.deletePropertySet(11, 'B');
  view.renameProperty([11], path('A'), path('B'));
  const result = await new IfcParser().parseColumnar(new TextEncoder().encode(write()).buffer);
  expect(extractTypeEntityOwnProperties(result, 11)).toMatchObject([
    { name: 'B', properties: [{ name: 'Width' }, { name: 'Status' }] },
  ]);
  expect(extractTypeEntityOwnProperties(result, 12)).toMatchObject([
    { name: 'B', properties: [{ name: 'Old', value: 'shared' }] },
  ]);
});

// #13362 adversarial review
it.each([false, true])('moves a colliding member in STEP (other deleted=%s)', async deleted => {
  const { view, write } = await setup(`#9=IFCPROPERTYSINGLEVALUE('C',$,IFCLABEL('second'),$);
#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'A:B',$,(#9));
#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);`, fixture.replace("'Width'", "'B:C'"));
  if (deleted) view.deleteProperty(1, 'A', 'B:C');
  view.renameProperty([1], path('A:B', 'C'), path('A', 'Result'));
  const step = write();
  expect(step.includes("IFCPROPERTYSINGLEVALUE('B:C','Nominal'")).toBe(!deleted);
  expect(step).toContain("IFCPROPERTYSINGLEVALUE('Result',$,IFCLABEL('second')");
  expect(step).not.toContain("'A:B'");
});

it('exports a new member written under a renamed-away set name (#13362)', async () => {
  const { view, write } = await setup();
  view.renameProperty([1], path('A'), path('C'));
  view.setProperty(1, 'A', 'After', 'kept');
  const step = write();
  expect(step).toContain("IFCPROPERTYSINGLEVALUE('After',$,IFCLABEL('kept')");
  expect(step).toContain("'C','Original description'");
});

it('replays explicit metre units after a millimetre member move (#13362)', async () => {
  const { view, write, fresh, writeView } = await setup(`#9=IFCUNITASSIGNMENT((#2));
#10=IFCPROJECT('0fffffffffffffffffffff',$,'Project',$,$,$,$,$,#9);`, fixture.replace('.MILLI.', '$'));
  view.renameProperty([1], path('A', 'Width'), path('B', 'Size'));
  view.setProperty(1, 'B', 'Size', 40, PropertyValueType.Real, 'METRE');
  const replay = fresh();
  replay.importMutations(view.exportMutations());
  for (const step of [write(), writeView(replay)]) {
    expect(step).toMatch(/IFCPROPERTYSINGLEVALUE\('Size',\$,IFCLENGTHMEASURE\(40\.?0*\),#2\)/);
  }
});

it('undoes a value edit without flattening a moved list (#13362)', async () => {
  const { view, write } = await setup('', fixture.replace(/#4=.+;/, "#4=IFCPROPERTYLISTVALUE('List','Title',(IFCLABEL('A'),IFCLABEL('B')),$);"));
  view.renameProperty([1], path('A', 'List'), path('B', 'List'));
  view.setProperty(1, 'B', 'List', 'changed');
  undoRecordedMutationOperations(view, 1, (draft, m) => {
    draft.setProperty(1, 'B', 'List', m.oldValue!, m.valueType, undefined, true, m.oldDataType);
  });
  expect(write()).toContain("IFCPROPERTYLISTVALUE('List','Title',(IFCLABEL('A'),IFCLABEL('B')),$)");
});

it('refuses an unwritable edited member moved between sets (#13362)', async () => {
  const { view, write } = await setup();
  view.setPositionalAttribute(6, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  view.setProperty(1, 'A', 'Status', 'EXISTING');
  view.renameProperty([1], path('A', 'Status'), path('B', 'State'));
  expect(write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
});

it('undoes a deletion without flattening a moved list (#13362)', async () => {
  const { view, write } = await setup('', fixture.replace(/#4=.+;/, "#4=IFCPROPERTYLISTVALUE('List','Title',(IFCLABEL('A'),IFCLABEL('B')),$);"));
  view.renameProperty([1], path('A', 'List'), path('B', 'List'));
  view.deleteProperty(1, 'B', 'List');
  undoRecordedMutationOperations(view, 1, (draft, m) => {
    draft.setProperty(1, 'B', 'List', m.oldValue!, m.valueType, undefined, true, m.oldDataType);
  });
  expect(write()).toContain("IFCPROPERTYLISTVALUE('List','Title',(IFCLABEL('A'),IFCLABEL('B')),$)");
});

// #13362 round 7. Reusing a source name must not redirect a move to another record.
it.each(['move first', 'edits first', 'move first, live', 'edits first, live'])('moves the original native member (%s)', async order => {
  const { store, view, write } = await setup();
  const live = order.includes('live');
  if (live) view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  const move = () => view.renameProperty([1], path('A', 'Width'), path('B', 'Size'));
  if (order.startsWith('move')) move();
  view.setAttribute(4, 'Name', 'Breadth');
  view.setAttribute(6, 'Name', 'Width');
  if (order.startsWith('edits')) move();
  const out = write();
  const { view: parsed } = await setup('', out);
  if (live && order.startsWith('edits')) {
    expect(parsed.getPropertyValue(1, 'B', 'Size')).toBe('NEW');
    expect(parsed.getPropertyValue(1, 'A', 'Breadth')).toBe(35);
  } else {
    expect(parsed.getPropertyValue(1, 'B', 'Size')).toBe(35);
    expect(out).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
    expect(parsed.getPropertyValue(1, 'A', 'Width')).toBe('NEW');
  }
});

it('undoes a replayed deletion without flattening a moved list (#13362)', async () => {
  const { view, fresh, writeView } = await setup('', fixture.replace(/#4=.+;/, "#4=IFCPROPERTYLISTVALUE('List','Title',(IFCLABEL('A'),IFCLABEL('B')),$);"));
  view.renameProperty([1], path('A', 'List'), path('B', 'List'));
  view.deleteProperty(1, 'B', 'List');
  const replay = fresh();
  replay.importMutations(view.exportMutations());
  undoRecordedMutationOperations(replay, 1, (draft, m) => {
    draft.setProperty(1, 'B', 'List', m.oldValue!, m.valueType, undefined, true, m.oldDataType);
  });
  expect(writeView(replay)).toContain("IFCPROPERTYLISTVALUE('List','Title',(IFCLABEL('A'),IFCLABEL('B')),$)");
});

it('filters vacated moved members from rebuilt fallback base rows (#13362 code review 2)', async () => {
  const { store, view, write } = await setup(`#9=IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('x'),$);
#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'Other',$,(#9));`);
  new StoreEditor(store, view);
  view.setOnDemandExtractor((id, current = view) => extractPropertiesOnDemand(store, id, current));
  const wall = view.createEntity('IfcWall', ['1aaaaaaaaaaaaaaaaaaaaa', null, 'NewWall', null, null, null, null, null, '.NOTDEFINED.']).expressId;
  view.setProperty(wall, 'A', 'Extra', 'x');
  const pset = view.createEntity('IfcPropertySet', ['1bbbbbbbbbbbbbbbbbbbbb', null, 'A', null, ['#4', '#6']]).expressId;
  view.createEntity('IfcRelDefinesByProperties', ['1ccccccccccccccccccccc', null, null, null, [`#${wall}`], `#${pset}`]);
  view.createEntity('IfcRelDefinesByProperties', ['1ddddddddddddddddddddd', null, null, null, [`#${wall}`], '#10']);
  view.renameProperty([wall], path('A', 'Width'), path('B', 'Size'));
  view.setAttribute(4, 'Name', 'Breadth');
  const out = write();
  expect(out).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, wall);
  expect(sets.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Size', value: 35 }]);
  expect(sets.find(s => s.name === 'A')?.properties.map(p => p.name)).toEqual(['Status', 'Extra']);
});

it('does not alias deleted members by index when file extractor omits ids (#13362 code review 3)', async () => {
  const { store, view, write } = await setup();
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id).map(set => ({
    ...set,
    properties: set.properties.map(prop => ({ ...prop })),
  })));
  view.deleteEntity(4);
  view.setAttribute(6, 'Name', 'Width');
  view.renameProperty([1], path('A'), path('B'));
  expect(write()).toContain("IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5)");
});

it('matches reordered live extractor rows by expressId (#13362 code review 3)', async () => {
  const { store, view, write } = await setup();
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view).map(set => ({
    ...set,
    properties: set.properties.slice().reverse(),
  })));
  view.setAttribute(4, 'Name', 'Breadth');
  view.setAttribute(6, 'Name', 'Width');
  view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
  const out = write();
  expect(out).toContain("IFCPROPERTYSINGLEVALUE('Breadth','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect(out).toContain("IFCPROPERTYENUMERATEDVALUE('Size',$,(IFCLABEL('NEW')),#5)");
});

it('keeps a moved list intact when a path with the same joined name is written (#13362 review 4904922500, #14841)', async () => {
  const { view, write } = await setup(
    `#9=IFCPROPERTYSINGLEVALUE('C',$,IFCLABEL('second'),$);
#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'A:B',$,(#9));
#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);
#12=IFCPROPERTYLISTVALUE('List','Title',(IFCLABEL('one'),IFCLABEL('two')),$);
#13=IFCPROPERTYSET('0fffffffffffffffffffff',$,'X',$,(#12));
#14=IFCRELDEFINESBYPROPERTIES('1aaaaaaaaaaaaaaaaaaaaa',$,$,$,(#1),#13);`,
    fixture.replace("'Width'", "'B:C'"),
  );
  view.deletePropertySet(1, 'A');
  view.deletePropertySet(1, 'A:B');
  view.renameProperty([1], path('X', 'List'), path('A', 'B:C'));
  const provenance = view.getPropertyMutation(1, 'A', 'B:C')?.renamedFrom;
  expect(provenance).toMatchObject({ psetName: 'X', sourceId: 12, property: { name: 'List' } });
  view.setProperty(1, 'A:B', 'C', 'new');
  expect.soft(view.getPropertyMutation(1, 'A', 'B:C')?.renamedFrom).toEqual(provenance);
  expect.soft(view.getPropertyValue(1, 'A:B', 'C')).toBe('new');
  const out = write();
  expect.soft(out).toContain("IFCPROPERTYLISTVALUE('B:C','Title',(IFCLABEL('one'),IFCLABEL('two')),$)");
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('C',$,IFCLABEL('new')");
  expect(out).toContain("'A:B'");
});

// #13362 review round 8 finding 2
it('keeps untouched siblings on overlay-created owners across reversed native name swaps (#13362 review round 8 finding 2)', async () => {
  const { store, view, write } = await setup();
  new StoreEditor(store, view);
  view.setOnDemandExtractor((id, current = view) => extractPropertiesOnDemand(store, id, current));
  const wall2 = view.createEntity('IfcWall', ['1aaaaaaaaaaaaaaaaaaaaa', null, 'Wall2', null, null, null, null, null, '.NOTDEFINED.']).expressId;
  view.createEntity('IfcRelDefinesByProperties', ['1bbbbbbbbbbbbbbbbbbbbb', null, null, null, [`#${wall2}`], '#7']);
  view.setAttribute(4, 'Name', 'Breadth');
  view.setAttribute(6, 'Name', 'Width');
  view.renameProperty([wall2], path('A', 'Width'), path('A', 'Size'));
  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Breadth','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).toContain("IFCPROPERTYENUMERATEDVALUE('Size',$,(IFCLABEL('NEW')),#5)");
  const { store: parsed } = await setup('', out);
  expect(extractPropertiesOnDemand(parsed, wall2).find(s => s.name === 'A')?.properties)
    .toMatchObject([{ name: 'Breadth', value: 35 }, { name: 'Size', value: 'NEW' }]);
});

it('uses readBase on aliased overlay-created owners when the file extractor omits ids (#13362 review round 8 finding 2)', async () => {
  const { store, view, write } = await setup();
  new StoreEditor(store, view);
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id).map(set => ({
    ...set,
    properties: set.properties.map(prop => ({ ...prop })),
  })));
  const wall2 = view.createEntity('IfcWall', ['1aaaaaaaaaaaaaaaaaaaaa', null, 'Wall2', null, null, null, null, null, '.NOTDEFINED.']).expressId;
  view.setEntityAlias(wall2, 1);
  view.createEntity('IfcRelDefinesByProperties', ['1bbbbbbbbbbbbbbbbbbbbb', null, null, null, [`#${wall2}`], '#7']);
  view.deleteEntity(4);
  view.setAttribute(6, 'Name', 'Width');
  view.renameProperty([wall2], path('A'), path('B'));
  expect(write()).toContain("IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5)");
});

// #13362 review round 8 finding 1
it('retains #4 and keeps moved #6 enumerated when #6 is renamed after a swap (also kills M2, #13362 review round 8 finding 1)', async () => {
  const { store, view, write } = await setup();
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.setAttribute(4, 'Name', 'Breadth');
  view.setAttribute(6, 'Name', 'Width');
  view.renameProperty([1], path('A', 'Width'), path('B', 'Size'));
  view.setAttribute(6, 'Name', 'Phase');
  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Breadth','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).toContain("IFCPROPERTYENUMERATEDVALUE('Size',$,(IFCLABEL('NEW')),#5)");
  expect.soft(out).not.toContain("'Phase'");
  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect.soft(sets.find(s => s.name === 'A')?.properties).toMatchObject([{ name: 'Breadth', value: 35 }]);
  expect.soft(sets.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Size', value: 'NEW', structure: 'enumerated' }]);
});

it('retains #4 when moved #6 is deleted after a swap (#13362 review round 8 finding 1)', async () => {
  const { store, view, write } = await setup('', fixture.replace(
    "#6=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);",
    "#6=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('NEW'),$);",
  ));
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.setAttribute(4, 'Name', 'Breadth');
  view.setAttribute(6, 'Name', 'Width');
  view.renameProperty([1], path('A', 'Width'), path('B', 'Size'));
  view.deleteEntity(6);
  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Breadth','Nominal',IFCLENGTHMEASURE(35.),#3)");
  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect.soft(sets.find(s => s.name === 'A')?.properties).toMatchObject([{ name: 'Breadth', value: 35 }]);
  expect.soft(sets.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Size', value: 'NEW' }]);
});

it.each(['kept renamed', 'restored to source name'])('retains #4 when #6 is renamed after duplicate native names (%s, #13362 review round 8 finding 1)', async mode => {
  const { store, view, write } = await setup('', fixture.replace("'Status'", "'Width'"));
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.setAttribute(4, 'Name', 'Breadth');
  view.renameProperty([1], path('A', 'Width'), path('B', 'Size'));
  if (mode === 'restored to source name') view.setAttribute(4, 'Name', 'Width');
  view.setAttribute(6, 'Name', 'Phase');
  const out = write();
  const expectedA = mode === 'restored to source name' ? 'Width' : 'Breadth';
  expect.soft(out).toContain(`IFCPROPERTYSINGLEVALUE('${expectedA}','Nominal',IFCLENGTHMEASURE(35.),#3)`);
  expect.soft(out).toContain("IFCPROPERTYENUMERATEDVALUE('Size',$,(IFCLABEL('NEW')),#5)");
  expect.soft(out).not.toContain("'Phase'");
  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect.soft(sets.find(s => s.name === 'A')?.properties).toMatchObject([{ name: expectedA, value: 35 }]);
  expect.soft(sets.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Size', value: 'NEW', structure: 'enumerated' }]);
});

it.each(['Final', 'Width'])('does not duplicate a single-member native rename to %s after a move (#13362 review round 8 finding 1)', async nextName => {
  const single = fixture.replace("#6=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);\n", '').replace('(#4,#6)', '(#4)');
  const { store, view, write } = await setup('', single);
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.setAttribute(4, 'Name', 'Mid');
  view.renameProperty([1], path('A', 'Mid'), path('B', 'Size'));
  view.setAttribute(4, 'Name', nextName);
  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).not.toContain(`'${nextName}'`);
  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect.soft(sets.find(s => s.name === 'A')).toBeUndefined();
  expect.soft(sets.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Size', value: 35 }]);
});

it('does not delete A:B.C or flatten its list when deleteProperty targets A.B:C (#13362 review round 8 finding 3)', async () => {
  const extra = `#9=IFCPROPERTYSINGLEVALUE('C',$,IFCLABEL('second'),$);
#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'A:B',$,(#9));
#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);
#12=IFCPROPERTYLISTVALUE('List','Title',(IFCLABEL('one'),IFCLABEL('two')),$);
#13=IFCPROPERTYSET('0fffffffffffffffffffff',$,'X',$,(#12));
#14=IFCRELDEFINESBYPROPERTIES('1aaaaaaaaaaaaaaaaaaaaa',$,$,$,(#1),#13);`;
  const source = fixture.replace("'Width'", "'B:C'");

  const masked = await setup(extra, source);
  masked.view.deletePropertySet(1, 'A');
  masked.view.deletePropertySet(1, 'A:B');
  masked.view.renameProperty([1], path('X', 'List'), path('A:B', 'C'));
  const maskedProvenance = masked.view.getPropertyMutation(1, 'A:B', 'C')?.renamedFrom;
  expect(maskedProvenance).toMatchObject({ psetName: 'X', sourceId: 12, property: { name: 'List' } });
  expect(masked.view.deleteProperty(1, 'A', 'B:C')).toBeNull();
  expect.soft(masked.view.getPropertyMutation(1, 'A:B', 'C')?.renamedFrom).toEqual(maskedProvenance);
  const maskedOut = masked.write();
  expect.soft(maskedOut).toContain("IFCPROPERTYLISTVALUE('C','Title',(IFCLABEL('one'),IFCLABEL('two')),$)");
  expect.soft(maskedOut).toContain("'A:B'");

  const removalExtra = `#9=IFCPROPERTYLISTVALUE('C','Title',(IFCLABEL('one'),IFCLABEL('two')),$);
#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'A:B',$,(#9));
#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);`;
  const removal = await setup(removalExtra, source);
  removal.view.renameProperty([1], path('A:B', 'C'), path('Dest', 'List'));
  expect.soft(removal.view.deleteProperty(1, 'A', 'B:C')).not.toBeNull();
  expect.soft(removal.view.getPropertyValue(1, 'A', 'B:C')).toBeNull();
  expect.soft(removal.view.getPropertyValue(1, 'A:B', 'C')).toBeNull();
  const removalOut = removal.write();
  expect.soft(removalOut).toContain("IFCPROPERTYLISTVALUE('List','Title',(IFCLABEL('one'),IFCLABEL('two')),$)");
  expect.soft(removalOut).not.toContain("IFCPROPERTYSINGLEVALUE('B:C'");
  expect.soft(removalOut).not.toContain("'A:B'");
});

it('exports moved and subsequently renamed members cleanly when a native rename reuses a tombstone key (#13362 code review round 9 finding 1)', async () => {
  const { store, view, write } = await setup();
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('B', 'Width'));
  view.setAttribute(6, 'Name', 'Width');
  expect(view.getPropertyValue(1, 'A', 'Width')).toBe('NEW');
  view.renameProperty([1], path('A', 'Width'), path('A', 'Label'));
  view.setAttribute(4, 'Name', 'Ghost');
  view.setAttribute(6, 'Name', 'Phase');
  const out = write();
  expect.soft(out).toContain("IFCPROPERTYENUMERATEDVALUE('Label',$,(IFCLABEL('NEW')),#5)");
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).not.toContain("'Ghost'");
  expect.soft(out).not.toContain("'Phase'");
  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect.soft(sets.find(s => s.name === 'A')?.properties).toMatchObject([{ name: 'Label', value: 'NEW', structure: 'enumerated' }]);
  expect.soft(sets.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Width', value: 35 }]);
});

it('falls back to sourceBase when aliased readBase members do not match the copied set ids (#13362 code review round 9 finding 3)', async () => {
  const { store, view, write } = await setup(`#9=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);
#10=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);
#11=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'A','Copied',(#9,#10));`);
  new StoreEditor(store, view);
  view.setOnDemandExtractor((id, current = view) => extractPropertiesOnDemand(store, id, current));
  const wall2 = view.createEntity('IfcWall', ['1aaaaaaaaaaaaaaaaaaaaa', null, 'Wall2', null, null, null, null, null, '.NOTDEFINED.']).expressId;
  view.setEntityAlias(wall2, 1);
  view.createEntity('IfcRelDefinesByProperties', ['1bbbbbbbbbbbbbbbbbbbbb', null, null, null, [`#${wall2}`], '#11']);
  view.setAttribute(9, 'Name', 'Breadth');
  view.setAttribute(10, 'Name', 'Width');
  view.renameProperty([wall2], path('A', 'Width'), path('A', 'Size'));
  view.deleteProperty(wall2, 'A', 'Status');
  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Breadth','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).toContain("IFCPROPERTYENUMERATEDVALUE('Width',$,(IFCLABEL('NEW')),#5)");
  const { store: parsed } = await setup('', out);
  expect(extractPropertiesOnDemand(parsed, wall2).find(s => s.name === 'A')?.properties)
    .toMatchObject([{ name: 'Breadth', value: 35 }, { name: 'Width', value: 'NEW', structure: 'enumerated' }, { name: 'Size', value: 35 }]);
});

it('keeps readBase-first order on an aliased duplicated entity sharing the source set (#13362 code review round 9 finding 3)', async () => {
  const { store, view, write } = await setup();
  new StoreEditor(store, view);
  view.setOnDemandExtractor((id, current = view) => extractPropertiesOnDemand(store, id, current));
  const wall2 = view.createEntity('IfcWall', ['1aaaaaaaaaaaaaaaaaaaaa', null, 'Wall2', null, null, null, null, null, '.NOTDEFINED.']).expressId;
  view.setEntityAlias(wall2, 1);
  view.createEntity('IfcRelDefinesByProperties', ['1bbbbbbbbbbbbbbbbbbbbb', null, null, null, [`#${wall2}`], '#7']);
  view.setAttribute(4, 'Name', 'Breadth');
  view.setAttribute(6, 'Name', 'Width');
  view.renameProperty([wall2], path('A', 'Width'), path('A', 'Size'));
  const out = write();
  const { store: parsed } = await setup('', out);
  expect.soft(extractPropertiesOnDemand(parsed, 1).find(s => s.name === 'A')?.properties)
    .toMatchObject([{ name: 'Breadth', value: 35 }, { name: 'Width', value: 'NEW', structure: 'enumerated' }]);
  expect(extractPropertiesOnDemand(parsed, wall2).find(s => s.name === 'A')?.properties)
    .toMatchObject([{ name: 'Breadth', value: 35 }, { name: 'Size', value: 'NEW', structure: 'enumerated' }]);
});

it('enumerates rename tombstones from the overlay index when restored snapshot journal omits DELETE_PROPERTY (#13362 code review round 9 finding 4)', async () => {
  const HASH = 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const single = fixture.replace("#6=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);\n", '').replace('(#4,#6)', '(#4)');
  const { store, view, writeView } = await setup('', single);
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.setAttribute(4, 'Name', 'Mid');
  view.renameProperty([1], path('A', 'Mid'), path('B', 'Size'));
  view.setAttribute(4, 'Name', 'Final');
  view.setProperty(1, 'A', 'Extra', 'kept');

  const dto = JSON.parse(snapshotOverlay(view, { sourceContentHash: HASH })) as { journal: Array<{ type: string }> };
  dto.journal = dto.journal.filter(row => row.type !== 'DELETE_PROPERTY');

  const restored = new MutablePropertyView(null, 'wall');
  restoreOverlay(restored, JSON.stringify(dto), { sourceContentHash: HASH });
  restored.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, restored));

  const out = writeView(restored);
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Extra',$,IFCLABEL('kept'),$)");
  expect.soft(out).not.toContain("'Final'");
  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect.soft(sets.find(s => s.name === 'A')?.properties).toMatchObject([{ name: 'Extra', value: 'kept' }]);
  expect.soft(sets.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Size', value: 35 }]);
});

it('keeps renamed #4 removed in STEP when editing a passthrough #6 under the vacated key (#13362 code review round 10 finding 1)', async () => {
  const { store, view, write } = await setup();
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('B', 'Width'));
  view.setAttribute(6, 'Name', 'Width');
  view.setProperty(1, 'A', 'Width', 'EXISTING');

  const out = write();
  expect.soft(out).toContain("IFCPROPERTYENUMERATEDVALUE('Width',$,(IFCLABEL('EXISTING')),#5)");
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).not.toMatch(/IFCPROPERTYSET\([^;]*'A',[^;]*\(#4/);

  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect.soft(sets.find(s => s.name === 'A')?.properties).toEqual([
    expect.objectContaining({ name: 'Width', value: 'EXISTING', structure: 'enumerated' }),
  ]);
  expect.soft(sets.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Width', value: 35 }]);

  view.setAttribute(4, 'Name', 'Ghost');
  const afterGhost = write();
  expect.soft(afterGhost).not.toContain("'Ghost'");
  const { store: parsed2 } = await setup('', afterGhost);
  const sets2 = extractPropertiesOnDemand(parsed2, 1);
  expect.soft(sets2.find(s => s.name === 'A')?.properties).toEqual([
    expect.objectContaining({ name: 'Width', value: 'EXISTING', structure: 'enumerated' }),
  ]);
  expect.soft(sets2.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Width', value: 35 }]);
});

it('keeps renamed #4 removed in STEP after plain deleteProperty of passthrough #6 (#13362 code review round 10 finding 2)', async () => {
  const { store, view, write } = await setup();
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('B', 'Width'));
  view.setAttribute(6, 'Name', 'Width');
  view.deleteProperty(1, 'A', 'Width');
  view.setAttribute(4, 'Name', 'Ghost');

  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).not.toContain("'Ghost'");

  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect.soft(sets.find(s => s.name === 'A')).toBeUndefined();
  expect.soft(sets.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Width', value: 35 }]);
});

it('collects rename tombstones across intermediate Name edits (#13362 code review round 10 finding 3)', async () => {
  const single = fixture.replace("#6=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);\n", '').replace('(#4,#6)', '(#4)');
  const { store, view, write } = await setup('', single);
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.setAttribute(4, 'Name', 'Mid');
  view.renameProperty([1], path('A', 'Mid'), path('B', 'Size'));
  view.setAttribute(4, 'Name', 'Final');

  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).not.toContain("'Final'");
  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect.soft(sets.find(s => s.name === 'A')).toBeUndefined();
  expect.soft(sets.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Size', value: 35 }]);
});

it('does not treat a SET row carrying preserved renameRemoval as a foreign tombstone in overlayMemberName (#13362 code review round 11 finding 1)', async () => {
  const { view, write } = await setup();
  view.renameProperty([1], path('A', 'Width'), path('B', 'Width'));
  view.setAttribute(6, 'Name', 'Width');
  view.setProperty(1, 'A', 'Width', 'EXISTING');

  const out = write();
  expect.soft(out).toContain("IFCPROPERTYENUMERATEDVALUE('Width',$,(IFCLABEL('EXISTING')),#5)");
  expect.soft(out).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLABEL\('EXISTING'\)/);

  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect.soft(sets.find(s => s.name === 'A')?.properties).toEqual([
    expect.objectContaining({ name: 'Width', value: 'EXISTING', structure: 'enumerated' }),
  ]);
  expect.soft(sets.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Width', value: 35 }]);
});

it('preserves member order and edits restored member in place in STEP after round-trip rename (#13362 code review round 11 finding 2)', async () => {
  const { view, write } = await setup();
  view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
  view.renameProperty([1], path('A', 'Size'), path('A', 'Width'));

  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSET('0bbbbbbbbbbbbbbbbbbbbb',$,'A','Original description',(#4,#6))");
  const { store: parsed } = await setup('', out);
  expect.soft(extractPropertiesOnDemand(parsed, 1).find(s => s.name === 'A')?.properties.map(p => p.name)).toEqual(['Width', 'Status']);

  view.setProperty(1, 'A', 'Width', 40, PropertyValueType.Real);
  const edited = write();
  expect.soft(edited).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(40\.?0*\),#3\)/);
  const { store: parsedEdited } = await setup('', edited);
  expect.soft(extractPropertiesOnDemand(parsedEdited, 1).find(s => s.name === 'A')?.properties).toMatchObject([
    { name: 'Width', value: 40 },
    { name: 'Status', value: 'NEW' },
  ]);
});

it('exports a single edited survivor when removed and surviving members sit in different same-named base sets (#13362 code review round 11 finding 3)', async () => {
  const single = fixture.replace("#6=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);\n", '').replace('(#4,#6)', '(#4)');
  const { store, view, write } = await setup(
    "#9=IFCPROPERTYSINGLEVALUE('Width',$,IFCLABEL('from9'),$);\n#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'R',$,(#9));\n#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);",
    single,
  );
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(10, 'Name', 'A');
  view.setProperty(1, 'A', 'Width', 'v');

  const out = write();
  expect.soft(out).not.toContain("'from9'");
  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect.soft(sets.filter(s => s.name === 'A').flatMap(s => s.properties)).toEqual([
    expect.objectContaining({ name: 'Width', value: 'v' }),
  ]);
  expect.soft(sets.find(s => s.name === 'Q')?.properties).toMatchObject([{ name: 'Width', value: 35 }]);
});

it('exports a SET row under the hidden member instance when no survivor claims the name (#13362 code review round 12 finding 3)', async () => {
  const source = fixture
    .replace("#4=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);", "#4=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('k'),$);")
    .replace("#6=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);\n", '')
    .replace("'A','Original description',(#4,#6)", "'R','Type',(#4)");
  const { store, view, write } = await setup(
    "#9=IFCPROPERTYSINGLEVALUE('X',$,IFCLENGTHMEASURE(35.),#3);\n#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'A','Occ',(#9));\n#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);",
    source,
  );
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'X'), path('Q', 'X'));
  view.setAttribute(7, 'Name', 'A');
  view.setProperty(1, 'A', 'X', 'v');

  const out = write();
  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  const aSets = sets.filter(s => s.name === 'A');
  expect(aSets).toHaveLength(2);
  expect(aSets.map(s => s.properties.map(p => ({ name: p.name, value: p.value })))).toEqual(
    expect.arrayContaining([
      [{ name: 'Keep', value: 'k' }],
      [{ name: 'X', value: 'v' }],
    ]),
  );
  expect.soft(sets.find(s => s.name === 'Q')?.properties).toMatchObject([{ name: 'X', value: 35 }]);
});

it('keeps deleted siblings absent in STEP export after deleteAll and rename back (#13362 code review round 13 finding 3)', async () => {
  const single = fixture
    .replace("#6=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);\n", '')
    .replace('(#4,#6)', '(#4)');
  const { store, view, write } = await setup(
    [
      "#9=IFCPROPERTYSINGLEVALUE('Width',$,IFCLABEL('from9'),$);",
      "#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'R1',$,(#9));",
      "#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);",
      "#12=IFCPROPERTYSINGLEVALUE('Width',$,IFCLABEL('from12'),$);",
      "#13=IFCPROPERTYSET('0fffffffffffffffffffff',$,'R2',$,(#12));",
      "#14=IFCRELDEFINESBYPROPERTIES('0ggggggggggggggggggggg',$,$,$,(#1),#13);",
    ].join('\n'),
    single,
  );
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(10, 'Name', 'A');
  view.setAttribute(13, 'Name', 'A');
  view.deleteProperty(1, 'A', 'Width');
  view.renameProperty([1], path('Q', 'Width'), path('A', 'Width'));

  const out = write();
  expect.soft(out).not.toContain("'from9'");
  expect.soft(out).not.toContain("'from12'");
  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  const aSets = sets.filter(s => s.name === 'A');
  expect(aSets).toHaveLength(1);
  expect(aSets[0].properties).toMatchObject([{ name: 'Width', value: 35 }]);
  expect(sets.find(s => s.name === 'Q')).toBeUndefined();
});

it('exports a single P.X after deleteAll and setProperty with an id-less sibling (#13362 code review round 14 finding 1)', async () => {
  const single = fixture
    .replace("#6=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);\n", '')
    .replace('(#4,#6)', '(#4)');
  const { store, view, write } = await setup(
    [
      "#9=IFCPROPERTYSINGLEVALUE('Width',$,IFCLABEL('from9'),$);",
      "#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'R1',$,(#9));",
      "#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);",
    ].join('\n'),
    single,
  );
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view).map(s => (
    s.name === 'A'
      ? {
          ...s,
          properties: s.properties.map(p => (
            (p as { expressId?: number }).expressId === 9
              ? { name: p.name, type: p.type, value: p.value, unit: p.unit, dataType: p.dataType }
              : p
          )),
        }
      : s
  )));

  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(10, 'Name', 'A');
  view.deleteProperty(1, 'A', 'Width');
  view.setProperty(1, 'A', 'Width', 'new');

  const out = write();
  expect.soft(out).not.toContain("'from9'");
  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  const aSets = sets.filter(s => s.name === 'A');
  expect(aSets).toHaveLength(1);
  expect(aSets[0].properties).toMatchObject([{ name: 'Width', value: 'new' }]);
  expect.soft(sets.find(s => s.name === 'Q')?.properties).toMatchObject([{ name: 'Width', value: 35 }]);
});

it('hides deleted single-set siblings on export when a SET row carries deleteAll (#13362 code review round 14 finding 1)', async () => {
  // 1. Plain setProperty after deleteAll hides #6 even though #6 shares the single source set #7.
  const { store, view, write } = await setup();
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(6, 'Name', 'Width');
  view.deleteProperty(1, 'A', 'Width');
  view.setProperty(1, 'A', 'Width', 'EXISTING');

  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Width',$,IFCLABEL('EXISTING'),$)");
  expect.soft(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Width'/);

  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  const aSets = sets.filter(s => s.name === 'A');
  expect(aSets).toHaveLength(1);
  expect(aSets[0].properties).toEqual([
    expect.objectContaining({ name: 'Width', value: 'EXISTING' }),
  ]);
  expect(aSets[0].properties[0].structure).toBeUndefined();
  expect.soft(sets.find(s => s.name === 'Q')?.properties).toMatchObject([{ name: 'Width', value: 35 }]);

  // 2. Control: rename back and edit after deleteAll still preserves #4's unit #3 while hiding #6.
  const control = await setup();
  control.view.setOnDemandExtractor(id => extractPropertiesOnDemand(control.store, id, control.view));
  control.view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  control.view.setAttribute(6, 'Name', 'Width');
  control.view.deleteProperty(1, 'A', 'Width');
  control.view.renameProperty([1], path('Q', 'Width'), path('A', 'Width'));
  control.view.setProperty(1, 'A', 'Width', 40, PropertyValueType.Real);

  const controlOut = control.write();
  expect.soft(controlOut).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(40\.?0*\),#3\)/);
  expect.soft(controlOut).not.toMatch(/IFCPROPERTYENUMERATEDVALUE/);
  const { store: controlParsed } = await setup('', controlOut);
  const controlSets = extractPropertiesOnDemand(controlParsed, 1);
  const controlA = controlSets.filter(s => s.name === 'A');
  expect(controlA).toHaveLength(1);
  expect(controlA[0].properties).toMatchObject([{ name: 'Width', value: 40 }]);
  expect(controlSets.find(s => s.name === 'Q')).toBeUndefined();
});

it('hides a member natively renamed into a deleteAll SET key in both view and export (#13362 code review round 15 finding 1)', async () => {
  const source = fixture.replace('(#4,#6)', '(#4,#6,#9)');
  const { store, view, write } = await setup(
    "#9=IFCPROPERTYSINGLEVALUE('Depth',$,IFCLABEL('from9'),$);",
    source,
  );
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(6, 'Name', 'Width');
  view.deleteProperty(1, 'A', 'Width');
  view.setProperty(1, 'A', 'Width', 'fresh');
  view.setAttribute(9, 'Name', 'Width');

  const viewA = view.getForEntity(1).filter(s => s.name === 'A');
  expect(viewA).toHaveLength(1);
  expect(viewA[0].properties).toEqual([
    expect.objectContaining({ name: 'Width', value: 'fresh' }),
  ]);
  expect(view.getPropertyValue(1, 'A', 'Width')).toBe('fresh');
  expect(view.getPropertyValue(1, 'A', 'Depth')).toBeNull();

  const out = write();
  expect.soft(out).not.toContain("'from9'");
  expect.soft(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Width'/);

  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  const exportA = sets.filter(s => s.name === 'A');
  expect(exportA).toHaveLength(1);
  expect(exportA[0].properties).toEqual([
    expect.objectContaining({ name: 'Width', value: 'fresh' }),
  ]);
  expect.soft(sets.find(s => s.name === 'Q')?.properties).toMatchObject([{ name: 'Width', value: 35 }]);
});

it('keeps one live member backed by #4 when natively renamed away in both view and export (#13362 review 4906533173)', async () => {
  // 1. Rename A.Width(#4) -> Q.Width, expose sibling #6 as Width, deleteProperty A.Width (deleteAll),
  // rename Q.Width -> A.Width, then natively rename #4 to Depth.
  const { store, view, write } = await setup();
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(6, 'Name', 'Width');
  view.deleteProperty(1, 'A', 'Width');
  view.renameProperty([1], path('Q', 'Width'), path('A', 'Width'));
  view.setAttribute(4, 'Name', 'Depth');

  expect(view.getPropertyValue(1, 'A', 'Depth')).toBeNull();
  expect(view.getPropertyValue(1, 'A', 'Width')).toBe(35);
  const viewA = view.getForEntity(1).filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(viewA).toEqual([{ name: 'Width', value: 35 }]);
  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).not.toContain("'Depth'");
  expect.soft(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE/);
  const { store: parsed } = await setup('', out);
  const exportSets = extractPropertiesOnDemand(parsed, 1);
  const exportA = exportSets.filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(exportA).toEqual(viewA);
  expect(exportSets.find(s => s.name === 'Q')).toBeUndefined();

  // 2. Without renaming back: #4 moved to Q.Width, deleteAll at A.Width, then setAttribute(4, 'Name', 'Depth').
  const withoutBack = await setup();
  withoutBack.view.setOnDemandExtractor(id => extractPropertiesOnDemand(withoutBack.store, id, withoutBack.view));
  withoutBack.view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  withoutBack.view.setAttribute(6, 'Name', 'Width');
  withoutBack.view.deleteProperty(1, 'A', 'Width');
  withoutBack.view.setAttribute(4, 'Name', 'Depth');

  expect(withoutBack.view.getPropertyValue(1, 'A', 'Depth')).toBeNull();
  const withoutBackViewA = withoutBack.view.getForEntity(1).filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  const { store: parsed2 } = await setup('', withoutBack.write());
  const withoutBackExportA = extractPropertiesOnDemand(parsed2, 1).filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(withoutBackViewA).toEqual([]);
  expect(withoutBackExportA).toEqual(withoutBackViewA);
  expect(extractPropertiesOnDemand(parsed2, 1).find(s => s.name === 'Q')?.properties).toMatchObject([{ name: 'Width', value: 35 }]);

  // 3. Without deleteAll: move A.Width(#4) -> Q.Width and back to A.Width, then natively rename #4 to Depth.
  const plain = await setup();
  plain.view.setOnDemandExtractor(id => extractPropertiesOnDemand(plain.store, id, plain.view));
  plain.view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  plain.view.renameProperty([1], path('Q', 'Width'), path('A', 'Width'));
  plain.view.setAttribute(4, 'Name', 'Depth');

  expect(plain.view.getPropertyValue(1, 'A', 'Depth')).toBeNull();
  expect(plain.view.getPropertyValue(1, 'A', 'Width')).toBe(35);
  const plainViewA = plain.view.getForEntity(1).filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(plainViewA).toEqual([
    { name: 'Status', value: 'NEW' },
    { name: 'Width', value: 35 },
  ]);
  const plainOut = plain.write();
  expect.soft(plainOut).toContain("IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(plainOut).not.toContain("'Depth'");
  const { store: parsed3 } = await setup('', plainOut);
  const plainExportSets = extractPropertiesOnDemand(parsed3, 1);
  const plainExportA = plainExportSets.filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(plainExportA).toEqual(plainViewA);
  expect(plainExportSets.find(s => s.name === 'Q')).toBeUndefined();
});

it('does not throw on export when an unwritable member is hidden by SET deleteAll (#13362 code review round 15 finding 3)', async () => {
  // 1. Hidden unwritable #6 under SET+deleteAll is skipped cleanly.
  const { store, view, write } = await setup();
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(6, 'Name', 'Width');
  view.deleteProperty(1, 'A', 'Width');
  view.setProperty(1, 'A', 'Width', 'fresh');
  view.setPositionalAttribute(6, 2, { typed: { type: 'IFC;BAD', value: 1 } });

  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Width',$,IFCLABEL('fresh'),$)");
  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect(sets.filter(s => s.name === 'A').flatMap(s => s.properties)).toEqual([
    expect.objectContaining({ name: 'Width', value: 'fresh' }),
  ]);
  expect(sets.find(s => s.name === 'Q')?.properties).toMatchObject([{ name: 'Width', value: 35 }]);

  // 2. Control: an unwritable edit on a live member (#4 in Q.Width) still throws.
  const control = await setup();
  control.view.setOnDemandExtractor(id => extractPropertiesOnDemand(control.store, id, control.view));
  control.view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  control.view.setAttribute(6, 'Name', 'Width');
  control.view.deleteProperty(1, 'A', 'Width');
  control.view.setProperty(1, 'A', 'Width', 'fresh');
  control.view.setPositionalAttribute(4, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  expect(control.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
});

it('restores renamed-back member backed by original record in place across deleteAll (#13362 code review round 15 finding 4)', async () => {
  const source = fixture
    .replace(
      "(#4,#6)",
      "(#10,#6,#12,#4,#11)",
    );
  const { store, view, write } = await setup(
    [
      "#10=IFCPROPERTYSINGLEVALUE('Before',$,IFCLABEL('b'),$);",
      "#11=IFCPROPERTYSINGLEVALUE('After',$,IFCLABEL('a'),$);",
      "#12=IFCPROPERTYSINGLEVALUE('Mid',$,IFCLABEL('m'),$);",
    ].join('\n'),
    source,
  );
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(6, 'Name', 'Width');
  view.deleteProperty(1, 'A', 'Width');
  view.renameProperty([1], path('Q', 'Width'), path('A', 'Width'));

  const viewA = view.getForEntity(1).filter(s => s.name === 'A');
  expect(viewA).toHaveLength(1);
  expect(viewA[0].properties.map(p => ({ name: p.name, value: p.value }))).toEqual([
    { name: 'Before', value: 'b' },
    { name: 'Mid', value: 'm' },
    { name: 'Width', value: 35 },
    { name: 'After', value: 'a' },
  ]);
  expect(view.getForEntity(1).filter(s => s.name === 'Q')).toEqual([]);

  const out = write();
  expect.soft(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE/);
  expect.soft(out).toContain("#4=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);");
  expect.soft(out).toContain("IFCPROPERTYSET('0bbbbbbbbbbbbbbbbbbbbb',$,'A','Original description',(#10,#12,#4,#11));");

  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  const exportA = sets.filter(s => s.name === 'A');
  expect(exportA).toHaveLength(1);
  expect(exportA[0].properties.map(p => ({ name: p.name, value: p.value }))).toEqual([
    { name: 'Before', value: 'b' },
    { name: 'Mid', value: 'm' },
    { name: 'Width', value: 35 },
    { name: 'After', value: 'a' },
  ]);
  expect(sets.find(s => s.name === 'Q')).toBeUndefined();
});

it('carries renamed member own unit and enumeration across a cross-set rename into a deleteAll key (#13362 code review round 15 finding 5)', async () => {
  const extraB = [
    "#9=IFCPROPERTYENUMERATION('Modes',(IFCLABEL('AUTO'),IFCLABEL('MANUAL')),$);",
    "#10=IFCPROPERTYSINGLEVALUE('Span',$,IFCLENGTHMEASURE(50.),#2);",
    "#11=IFCPROPERTYENUMERATEDVALUE('Mode',$,(IFCLABEL('AUTO')),#9);",
    "#12=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B',$,(#10,#11));",
    "#13=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#12);",
  ].join('\n');

  // 1. Unit: B.Span(#10, unit #2) moved into A.Width (deleteAll over #4 unit #3 and #6 enum #5) keeps #2.
  const unitCase = await setup(extraB);
  unitCase.view.setOnDemandExtractor(id => extractPropertiesOnDemand(unitCase.store, id, unitCase.view));
  unitCase.view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  unitCase.view.setAttribute(6, 'Name', 'Width');
  unitCase.view.deleteProperty(1, 'A', 'Width');
  unitCase.view.renameProperty([1], path('B', 'Span'), path('A', 'Width'));

  const uneditedUnitOut = unitCase.write();
  expect.soft(uneditedUnitOut).toContain("IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(50.),#2)");
  expect.soft(uneditedUnitOut).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Width'/);

  unitCase.view.setProperty(1, 'A', 'Width', 75, PropertyValueType.Real);
  const editedUnitOut = unitCase.write();
  expect.soft(editedUnitOut).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(75\.?0*\),#2\)/);
  expect.soft(editedUnitOut).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Width'/);

  // 2. Enumeration: B.Mode(#11, enum #9 'AUTO'/'MANUAL') moved into A.Width keeps #9 and rejects hidden #6's #5.
  const enumCase = await setup(extraB);
  enumCase.view.setOnDemandExtractor(id => extractPropertiesOnDemand(enumCase.store, id, enumCase.view));
  enumCase.view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  enumCase.view.setAttribute(6, 'Name', 'Width');
  enumCase.view.deleteProperty(1, 'A', 'Width');
  enumCase.view.renameProperty([1], path('B', 'Mode'), path('A', 'Width'));

  const uneditedEnumOut = enumCase.write();
  expect.soft(uneditedEnumOut).toContain("IFCPROPERTYENUMERATEDVALUE('Width',$,(IFCLABEL('AUTO')),#9)");

  enumCase.view.setProperty(1, 'A', 'Width', 'MANUAL');
  const editedEnumOut = enumCase.write();
  expect.soft(editedEnumOut).toContain("IFCPROPERTYENUMERATEDVALUE('Width',$,(IFCLABEL('MANUAL')),#9)");

  enumCase.view.setProperty(1, 'A', 'Width', 'EXISTING');
  const fallbackOut = enumCase.write();
  expect.soft(fallbackOut).toContain("IFCPROPERTYSINGLEVALUE('Width',$,IFCLABEL('EXISTING'),$)");
  expect.soft(fallbackOut).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Width',[^;]*#5\)/);
});

it('preserves hidden-owner SET property order on export after deleteAll (#13362 code review round 15 finding 6)', async () => {
  const source = fixture.replace('(#4,#6)', '(#4,#6,#9,#10)');
  const { store, view, write } = await setup(
    [
      "#9=IFCPROPERTYSINGLEVALUE('Depth',$,IFCLABEL('d'),$);",
      "#10=IFCPROPERTYSINGLEVALUE('Extra',$,IFCLABEL('e'),$);",
    ].join('\n'),
    source,
  );
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(10, 'Name', 'Width');
  view.deleteProperty(1, 'A', 'Width');
  view.setProperty(1, 'A', 'Width', 'fresh');

  const viewA = view.getForEntity(1).filter(s => s.name === 'A').flatMap(s => s.properties);
  expect(viewA.map(p => ({ name: p.name, value: p.value }))).toEqual([
    { name: 'Width', value: 'fresh' },
    { name: 'Status', value: 'NEW' },
    { name: 'Depth', value: 'd' },
  ]);

  const out = write();
  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect(sets.find(s => s.name === 'A')?.properties.map(p => ({ name: p.name, value: p.value }))).toEqual([
    { name: 'Width', value: 'fresh' },
    { name: 'Status', value: 'NEW' },
    { name: 'Depth', value: 'd' },
  ]);
  expect(sets.find(s => s.name === 'Q')?.properties).toMatchObject([{ name: 'Width', value: 35 }]);
});

it('does not reuse a removed source record or unit when natively renamed into a fresh SET key (#13362 code review round 16 finding 1)', async () => {
  const { store, view, write } = await setup();
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(4, 'Name', 'X');
  view.setProperty(1, 'A', 'X', 'v');
  view.renameProperty([1], path('A', 'X'), path('R', 'X'));

  const out = write();
  expect.soft(view.getPropertyMutation(1, 'R', 'X')?.renamedFrom).toBeUndefined();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('X',$,IFCLABEL('v'),$)");
  expect.soft(out).not.toMatch(/IFCPROPERTYSINGLEVALUE\('X',[^;]*#3\)/);
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3)");

  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect(sets.find(s => s.name === 'R')?.properties.map(p => ({ name: p.name, value: p.value, unit: p.unit }))).toEqual([
    { name: 'X', value: 'v', unit: undefined },
  ]);
  expect(sets.find(s => s.name === 'Q')?.properties).toMatchObject([
    { name: 'Width', value: 35 },
  ]);
  expect(sets.find(s => s.name === 'A')?.properties.map(p => p.name)).toEqual(['Status']);
});

it('retains a single Width matching the view when two removed members are natively named Width under deleteAll and SET (#13362 code review round 16 finding 3)', async () => {
  const source = fixture.replace('(#4,#6)', '(#6,#9,#11,#4,#10)');
  const { store, view, write } = await setup(
    [
      "#9=IFCPROPERTYSINGLEVALUE('Depth',$,IFCLABEL('d'),$);",
      "#10=IFCPROPERTYSINGLEVALUE('Extra',$,IFCLABEL('e'),$);",
      "#11=IFCPROPERTYSINGLEVALUE('Mid',$,IFCLABEL('m'),$);",
    ].join('\n'),
    source,
  );
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(4, 'Name', 'OrigWidth');
  view.setAttribute(9, 'Name', 'Width');
  view.setAttribute(10, 'Name', 'Width');
  view.deleteProperty(1, 'A', 'Width');
  view.setProperty(1, 'A', 'Width', 'fresh');

  const viewA = view.getForEntity(1).filter(s => s.name === 'A').flatMap(s => s.properties);
  expect(viewA.map(p => ({ name: p.name, value: p.value }))).toEqual([
    { name: 'Status', value: 'NEW' },
    { name: 'Width', value: 'fresh' },
    { name: 'Mid', value: 'm' },
  ]);

  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Width',$,IFCLABEL('fresh'),$)");
  expect.soft(out.match(/IFCPROPERTYSINGLEVALUE\('Width',/g)).toHaveLength(2);

  const { store: parsed } = await setup('', out);
  const sets = extractPropertiesOnDemand(parsed, 1);
  expect(sets.find(s => s.name === 'A')?.properties.map(p => ({ name: p.name, value: p.value }))).toEqual([
    { name: 'Status', value: 'NEW' },
    { name: 'Width', value: 'fresh' },
    { name: 'Mid', value: 'm' },
  ]);
  expect(sets.find(s => s.name === 'Q')?.properties).toMatchObject([{ name: 'Width', value: 35 }]);
});

it('N1a view-aware cross-set rename-back after native Name edit keeps one member (#13362 Neon r9 finding 1)', async () => {
  const { store, view, write } = await setup();
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(4, 'Name', 'Other');
  view.renameProperty([1], path('Q', 'Width'), path('A', 'Width'));

  expect(view.getPropertyValue(1, 'A', 'Other')).toBeNull();
  expect(view.getPropertyValue(1, 'A', 'Width')).toBe(35);
  const viewA = view.getForEntity(1).filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(viewA).toEqual([
    { name: 'Status', value: 'NEW' },
    { name: 'Width', value: 35 },
  ]);
  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).not.toContain("'Other'");
  expect.soft(out).not.toMatch(/^#4=/m);
  const { store: parsed } = await setup('', out);
  const exportSets = extractPropertiesOnDemand(parsed, 1);
  const exportA = exportSets.filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(exportA).toEqual(viewA);
  expect(exportSets.find(s => s.name === 'Q')).toBeUndefined();
});

it('N1b view-aware same-set rename-back after native Name edit keeps one member (#13362 Neon r9 finding 1)', async () => {
  const { store, view, write } = await setup();
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
  view.setAttribute(4, 'Name', 'Other');
  view.renameProperty([1], path('A', 'Size'), path('A', 'Width'));

  expect(view.getPropertyValue(1, 'A', 'Other')).toBeNull();
  expect(view.getPropertyValue(1, 'A', 'Size')).toBeNull();
  expect(view.getPropertyValue(1, 'A', 'Width')).toBe(35);
  const viewA = view.getForEntity(1).filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(viewA).toEqual([
    { name: 'Status', value: 'NEW' },
    { name: 'Width', value: 35 },
  ]);
  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).not.toContain("'Other'");
  expect.soft(out).not.toContain("'Size'");
  expect.soft(out).not.toMatch(/^#4=/m);
  const { store: parsed } = await setup('', out);
  const exportA = extractPropertiesOnDemand(parsed, 1).filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(exportA).toEqual(viewA);
});

it('N1c file-only extractor cross-set rename-back agrees between view and export (with expressId, #13362 Neon r9 finding 1)', async () => {
  const { view, write } = await setup();
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(4, 'Name', 'Other');
  view.renameProperty([1], path('Q', 'Width'), path('A', 'Width'));

  const viewA = view.getForEntity(1).filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(viewA).toEqual([
    { name: 'Width', value: 35 },
    { name: 'Status', value: 'NEW' },
  ]);
  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).not.toContain("'Other'");
  expect.soft(out).not.toMatch(/^#4=/m);
  const { store: parsed } = await setup('', out);
  const exportSets = extractPropertiesOnDemand(parsed, 1);
  const exportA = exportSets.filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(exportA).toEqual(viewA);
  expect(exportSets.find(s => s.name === 'Q')).toBeUndefined();
});

it('N1c file-only extractor cross-set rename-back agrees between view and export (id-less, #13362 Neon r9 finding 1)', async () => {
  const { store, view, write } = await setup();
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id).map(set => ({
    ...set,
    properties: set.properties.map(prop => ({ ...prop })),
  })));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(4, 'Name', 'Other');
  view.renameProperty([1], path('Q', 'Width'), path('A', 'Width'));

  const idlessViewA = view.getForEntity(1).filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(idlessViewA).toEqual([
    { name: 'Width', value: 35 },
    { name: 'Status', value: 'NEW' },
  ]);
  const idlessOut = write();
  expect.soft(idlessOut).toContain("IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(idlessOut).not.toContain("'Other'");
  expect.soft(idlessOut).not.toMatch(/^#4=/m);
  const { store: parsedIdless } = await setup('', idlessOut);
  const idlessExportSets = extractPropertiesOnDemand(parsedIdless, 1);
  const idlessExportA = idlessExportSets.filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(idlessExportA).toEqual(idlessViewA);
  expect(idlessExportSets.find(s => s.name === 'Q')).toBeUndefined();
});

it('N1d deleteAll rename-back after native Name edit keeps one member (#13362 Neon r9 finding 1)', async () => {
  const { store, view, write } = await setup();
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setAttribute(6, 'Name', 'Width');
  view.setAttribute(4, 'Name', 'Other');
  view.deleteProperty(1, 'A', 'Width');
  view.renameProperty([1], path('Q', 'Width'), path('A', 'Width'));

  expect(view.getPropertyValue(1, 'A', 'Other')).toBeNull();
  expect(view.getPropertyValue(1, 'A', 'Width')).toBe(35);
  const viewA = view.getForEntity(1).filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(viewA).toEqual([{ name: 'Width', value: 35 }]);
  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).not.toContain("'Other'");
  expect.soft(out).not.toMatch(/IFCPROPERTYENUMERATEDVALUE/);
  expect.soft(out).not.toMatch(/^#4=/m);
  const { store: parsed } = await setup('', out);
  const exportSets = extractPropertiesOnDemand(parsed, 1);
  const exportA = exportSets.filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(exportA).toEqual(viewA);
  expect(exportSets.find(s => s.name === 'Q')).toBeUndefined();
});

it('N2a keeps IFCPROPERTYLISTVALUE Title and unit #3 when moving members into a deleted multi-instance destination set (#13362 Neon r9 finding 2)', async () => {
  const source = fixture.replace('(#4,#6)', '(#4,#6,#12)');
  const { view, write } = await setup([
    "#12=IFCPROPERTYLISTVALUE('List','Title',(IFCLABEL('one'),IFCLABEL('two')),$);",
    "#19=IFCPROPERTYSINGLEVALUE('Old1',$,IFCLABEL('d1'),$);",
    "#20=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B','Deleted1',(#19));",
    "#21=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#20);",
    "#22=IFCPROPERTYSINGLEVALUE('Old2',$,IFCLABEL('d2'),$);",
    "#23=IFCPROPERTYSET('0fffffffffffffffffffff',$,'B','Deleted2',(#22));",
    "#24=IFCRELDEFINESBYPROPERTIES('1aaaaaaaaaaaaaaaaaaaaa',$,$,$,(#1),#23);",
  ].join('\n'), source);

  view.deletePropertySet(1, 'B');
  view.renameProperty([1], path('A', 'List'), path('B', 'List'));
  view.renameProperty([1], path('A', 'Width'), path('B', 'Size'));
  view.setProperty(1, 'B', 'Size', 42, PropertyValueType.Real);

  const out = write();
  expect.soft(out).toContain("IFCPROPERTYLISTVALUE('List','Title',(IFCLABEL('one'),IFCLABEL('two')),$)");
  expect.soft(out).toMatch(/IFCPROPERTYSINGLEVALUE\('Size',\$,IFCLENGTHMEASURE\(42\.?0*\),#3\)/);
  expect.soft(out).not.toContain("'Deleted1'");
  expect.soft(out).not.toContain("'Deleted2'");
  expect.soft(out).not.toContain('0ddddddddddddddddddddd');
  expect.soft(out).not.toContain('0fffffffffffffffffffff');

  const { store: parsed } = await setup('', out);
  const bProps = extractPropertiesOnDemand(parsed, 1).filter(s => s.name === 'B').flatMap(s => s.properties);
  expect(bProps).toEqual([
    expect.objectContaining({ name: 'List', structure: 'list', values: ['one', 'two'] }),
    expect.objectContaining({ name: 'Size', value: 42 }),
  ]);
});

it.each(['file', 'live'])('N2b preserves IFCPROPERTYLISTVALUE Title and unit #3 when destination set conflicts via native Name edit (%s extractor, #13362 Neon r9 finding 2)', async mode => {
  const source = fixture.replace('(#4,#6)', '(#4,#6,#12)');
  const extra = [
    "#12=IFCPROPERTYLISTVALUE('List','Title',(IFCLABEL('one'),IFCLABEL('two')),$);",
    "#19=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('k'),$);",
    "#20=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B','KeepB',(#19));",
    "#21=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#20);",
    "#29=IFCPROPERTYSINGLEVALUE('Extra',$,IFCLABEL('e'),$);",
    "#30=IFCPROPERTYSET('0fffffffffffffffffffff',$,'C','FromC',(#29));",
    "#31=IFCRELDEFINESBYPROPERTIES('1aaaaaaaaaaaaaaaaaaaaa',$,$,$,(#1),#30);",
  ].join('\n');

  // 1. Move A.List -> B.MovedList then natively rename C (#30) -> B
  const listOnly = await setup(extra, source);
  if (mode === 'live') listOnly.view.setOnDemandExtractor(id => extractPropertiesOnDemand(listOnly.store, id, listOnly.view));
  listOnly.view.renameProperty([1], path('A', 'List'), path('B', 'MovedList'));
  listOnly.view.setAttribute(30, 'Name', 'B');

  const listOut = listOnly.write();
  expect.soft(listOut).toContain("IFCPROPERTYLISTVALUE('MovedList','Title',(IFCLABEL('one'),IFCLABEL('two')),$)");
  const { store: parsedList } = await setup('', listOut);
  const movedListProps = extractPropertiesOnDemand(parsedList, 1).filter(s => s.name === 'B').flatMap(s => s.properties);
  expect(movedListProps).toContainEqual(expect.objectContaining({ name: 'MovedList', structure: 'list', values: ['one', 'two'] }));

  // 2. Also move and edit A.Width -> B.MovedSize before conflict
  const withUnit = await setup(extra, source);
  if (mode === 'live') withUnit.view.setOnDemandExtractor(id => extractPropertiesOnDemand(withUnit.store, id, withUnit.view));
  withUnit.view.renameProperty([1], path('A', 'List'), path('B', 'MovedList'));
  withUnit.view.renameProperty([1], path('A', 'Width'), path('B', 'MovedSize'));
  withUnit.view.setProperty(1, 'B', 'MovedSize', 42, PropertyValueType.Real);
  withUnit.view.setAttribute(30, 'Name', 'B');

  const unitOut = withUnit.write();
  expect.soft(unitOut).toContain("IFCPROPERTYLISTVALUE('MovedList','Title',(IFCLABEL('one'),IFCLABEL('two')),$)");
  expect.soft(unitOut).toMatch(/IFCPROPERTYSINGLEVALUE\('MovedSize',\$,IFCLENGTHMEASURE\(42\.?0*\),#3\)/);
  const { store: parsedUnit } = await setup('', unitOut);
  const unitProps = extractPropertiesOnDemand(parsedUnit, 1).filter(s => s.name === 'B').flatMap(s => s.properties);
  expect(unitProps).toContainEqual(expect.objectContaining({ name: 'MovedList', structure: 'list', values: ['one', 'two'] }));
  expect(unitProps).toContainEqual(expect.objectContaining({ name: 'MovedSize', value: 42 }));
});

it('N2c does not throw on an unwritable member of a single deleted destination set (#13362 Neon r9 finding 2)', async () => {
  const extra = [
    "#21=IFCPROPERTYSINGLEVALUE('Size',$,IFCLENGTHMEASURE(10.),#2);",
    "#20=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B','Deleted',(#21));",
    "#22=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#20);",
  ].join('\n');

  const { view, write } = await setup(extra);
  view.setPositionalAttribute(21, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  view.deletePropertySet(1, 'B');
  view.renameProperty([1], path('A', 'Width'), path('B', 'Size'));

  const out = write();
  expect.soft(out).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect.soft(out).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B','Deleted',(");
  expect.soft(out).not.toMatch(/^#21=/m);

  // Control: an unwritable edit on the live moved member #4 still refuses export.
  const control = await setup(extra);
  control.view.setPositionalAttribute(4, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  control.view.deletePropertySet(1, 'B');
  control.view.renameProperty([1], path('A', 'Width'), path('B', 'Size'));
  expect(control.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
});

it('N2d does not inherit unit #2 from a deleted destination member (#13362 Neon r9 finding 2)', async () => {
  const extra = [
    "#21=IFCPROPERTYSINGLEVALUE('Size',$,IFCLENGTHMEASURE(10.),#2);",
    "#20=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B','Deleted',(#21));",
    "#22=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#20);",
  ].join('\n');

  // 1. In-session property A.Temp=12 moved to B.Size must not inherit deleted #21's unit #2.
  const { view, write } = await setup(extra);
  view.deletePropertySet(1, 'B');
  view.setProperty(1, 'A', 'Temp', 12, PropertyValueType.Real);
  view.renameProperty([1], path('A', 'Temp'), path('B', 'Size'));

  const out = write();
  expect.soft(out).toMatch(/IFCPROPERTYSINGLEVALUE\('Size',\$,IFCREAL\(12\.?0*\),\$\)/);
  expect.soft(out).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Size',[^;]*#2\)/);
  expect.soft(out).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B','Deleted',(");

  // 2. Mixed: A.Width(#4, unit #3) -> B.Width edited to 40 alongside A.Temp -> B.Size keeps #3 on Width and $ on Size.
  const mixed = await setup(extra);
  mixed.view.deletePropertySet(1, 'B');
  mixed.view.setProperty(1, 'A', 'Temp', 12, PropertyValueType.Real);
  mixed.view.renameProperty([1], path('A', 'Temp'), path('B', 'Size'));
  mixed.view.renameProperty([1], path('A', 'Width'), path('B', 'Width'));
  mixed.view.setProperty(1, 'B', 'Width', 40, PropertyValueType.Real);

  const mixedOut = mixed.write();
  expect.soft(mixedOut).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(40\.?0*\),#3\)/);
  expect.soft(mixedOut).toMatch(/IFCPROPERTYSINGLEVALUE\('Size',\$,IFCREAL\(12\.?0*\),\$\)/);
  expect.soft(mixedOut).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Size',[^;]*#2\)/);
  expect.soft(mixedOut).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B','Deleted',(");
});

it('deduplicates retained removed members by viewName when one is natively renamed and another natively matches under deleteAll SET (#13362 code review round 20 finding 1)', async () => {
  const { store, view, write } = await setup("#9=IFCPROPERTYSINGLEVALUE('Width',$,IFCLABEL('dup'),$);");
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setPositionalAttribute(7, 4, ['#4', '#9', '#6']);
  view.deleteProperty(1, 'A', 'Width');
  view.setProperty(1, 'A', 'Width', 'fresh');
  view.setAttribute(4, 'Name', 'Other');

  // Switch to the file-only extractor so #4 is extracted under its file Name 'Width' while #9 is natively 'Width'.
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));

  let capturedBase: PropertySet[] | undefined;
  const origGetForEntity = view.getForEntity.bind(view);
  const spy = vi.spyOn(view, 'getForEntity').mockImplementation((entityId, baseProvider) => {
    if (entityId === 1 && baseProvider) capturedBase = baseProvider(entityId);
    return origGetForEntity(entityId, baseProvider);
  });
  let out: string;
  try {
    out = write();
  } finally {
    spy.mockRestore();
  }

  const baseA = capturedBase?.find(s => s.name === 'A');
  expect(baseA).toBeDefined();
  const baseWidthRows = baseA!.properties.filter(p => p.name === 'Width');
  expect(baseWidthRows).toHaveLength(1);
  expect((baseWidthRows[0] as { expressId?: number }).expressId).toBe(4);

  const viewA = view.getForEntity(1).filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(viewA).toEqual([
    { name: 'Width', value: 'fresh' },
    { name: 'Status', value: 'NEW' },
  ]);

  const { store: parsed } = await setup('', out);
  const exportA = extractPropertiesOnDemand(parsed, 1).filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(exportA).toEqual(viewA);
});

it('does not refuse unwritable edits on an id-less member natively renamed and hidden by renameRemoval (#13362 code review round 20 finding 2)', async () => {
  const { store, view, write } = await setup();
  const idlessExtractor = (id: number) => extractPropertiesOnDemand(store, id).map(s => ({
    ...s,
    properties: s.properties.map(p => ({ ...p })),
  }));
  view.setOnDemandExtractor(idlessExtractor);
  view.setAttribute(4, 'Name', 'Breadth');
  view.setPositionalAttribute(4, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
  view.deleteProperty(1, 'A', 'Size');

  expect(view.getPropertyMutation(1, 'A', 'Width')).toEqual({
    operation: 'DELETE',
    renameRemoval: 'member',
  });
  const out = write();
  expect(out).not.toContain("'Breadth'");
  expect(out).not.toContain("'Size'");
  expect(out).not.toMatch(/^#4=/m);
  const { store: parsed } = await setup('', out);
  expect(extractPropertiesOnDemand(parsed, 1).filter(s => s.name === 'A').flatMap(s => s.properties))
    .toMatchObject([{ name: 'Status', value: 'NEW' }]);

  // Control: while A.Size is still live, the unwritable edit on moved #4 must refuse export.
  const control = await setup();
  control.view.setOnDemandExtractor(id => extractPropertiesOnDemand(control.store, id).map(s => ({
    ...s,
    properties: s.properties.map(p => ({ ...p })),
  })));
  control.view.setAttribute(4, 'Name', 'Breadth');
  control.view.setPositionalAttribute(4, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  control.view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
  expect(control.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
});

it('whole-set rename P -> R keeps unit-carrying member and refuses unwritable native edit on P (#13362 code review round 21 finding 2)', async () => {
  const singleValueSet = [
    "#9=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(35.),#3);",
    "#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#9));",
    "#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);",
  ].join('\n');

  // 1a. Refused HasProperties edit on renamed set P (#10) preserves regenerated R and warns (#15350).
  const unwritableSet = await setup(singleValueSet);
  unwritableSet.view.setPositionalAttribute(10, 4, { typed: { type: 'IFC;BAD', value: 1 } });
  unwritableSet.view.renameProperty([1], path('P'), path('R'));
  const unwritableSetRes = new StepExporter(unwritableSet.store, unwritableSet.view).export({ schema: 'IFC4', applyMutations: true });
  expect.soft(new TextDecoder().decode(unwritableSetRes.content)).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'R','Set P',(#9));");
  expect.soft(unwritableSetRes.stats.warnings).toContain('entity #10: attribute HasProperties not written - expected a STEP reference list');

  // 1b. Refused member Name edit on #9 in renamed set P preserves #9 and warns (#15350).
  const unwritableMember = await setup(singleValueSet);
  unwritableMember.view.setPositionalAttribute(9, 0, { typed: { type: 'IFC;BAD', value: 1 } });
  unwritableMember.view.renameProperty([1], path('P'), path('R'));
  const unwritableMemberRes = new StepExporter(unwritableMember.store, unwritableMember.view).export({ schema: 'IFC4', applyMutations: true });
  expect.soft(new TextDecoder().decode(unwritableMemberRes.content)).toContain("#9=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(35.),#3);");
  expect.soft(unwritableMemberRes.stats.warnings).toContain('entity #9: attribute Name not written - expected a STEP text value');

  // 2. Unit-carrying member on P -> R hitting metadata fallback (delete + recreate R.Width loses renamedFrom) keeps source unit #3 and untouched #6.
  const unitPreserved = await setup();
  unitPreserved.view.renameProperty([1], path('A'), path('R'));
  unitPreserved.view.deleteProperty(1, 'R', 'Width');
  unitPreserved.view.setProperty(1, 'R', 'Width', 40, PropertyValueType.Real);
  const out = unitPreserved.write();
  expect.soft(out).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCREAL\(40\.?0*\),#3\)/);
  expect.soft(out).toContain("IFCPROPERTYSET('0bbbbbbbbbbbbbbbbbbbbb',$,'R','Original description'");
  expect.soft(out).toContain("IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5)");
});

it('refuses set-level unwritable edit on deleted native set when recreated or receiving a moved member (#13362 code review round 22 finding 2)', async () => {
  const extra = [
    "#21=IFCPROPERTYSINGLEVALUE('Size',$,IFCLENGTHMEASURE(10.),#2);",
    "#20=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B','Deleted',(#21));",
    "#22=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#20);",
  ].join('\n');

  // 1. Delete + recreate with refused set-level HasProperties edit (@4) preserves recreated set and warns (#15350).
  const recreatedSetBad = await setup(extra);
  recreatedSetBad.view.setPositionalAttribute(20, 4, { typed: { type: 'IFC;BAD', value: 1 } });
  recreatedSetBad.view.deletePropertySet(1, 'B');
  recreatedSetBad.view.createPropertySet(1, 'B', [{ name: 'Size', value: 42, type: PropertyValueType.Real }]);
  const recreatedSetRes = new StepExporter(recreatedSetBad.store, recreatedSetBad.view).export({ schema: 'IFC4', applyMutations: true });
  const recreatedSetOut = new TextDecoder().decode(recreatedSetRes.content);
  expect(recreatedSetOut).toMatch(/IFCPROPERTYSINGLEVALUE\('Size',\$,IFCREAL\(42\.?0*\),\$\)/);
  expect(recreatedSetOut).not.toContain('#2)');
  expect(recreatedSetRes.stats.warnings).toContain('entity #20: attribute HasProperties not written - expected a STEP reference list');

  // 2. Control: delete + recreate with member @0 Name unwritable edit succeeds without reusing deleted unit #2.
  const recreatedMemberBad = await setup(extra);
  recreatedMemberBad.view.setPositionalAttribute(21, 0, { typed: { type: 'IFC;BAD', value: 1 } });
  recreatedMemberBad.view.deletePropertySet(1, 'B');
  recreatedMemberBad.view.createPropertySet(1, 'B', [{ name: 'Size', value: 42, type: PropertyValueType.Real }]);
  const out = recreatedMemberBad.write();
  expect(out).toMatch(/IFCPROPERTYSINGLEVALUE\('Size',\$,IFCREAL\(42\.?0*\),\$\)/);
  expect(out).not.toContain('#2)');

  // 3. Deleted set with refused set-level HasProperties edit (@4) preserves moved member and warns (#15350).
  const movedIntoBadSet = await setup(extra);
  movedIntoBadSet.view.setPositionalAttribute(20, 4, { typed: { type: 'IFC;BAD', value: 1 } });
  movedIntoBadSet.view.deletePropertySet(1, 'B');
  movedIntoBadSet.view.renameProperty([1], path('A', 'Width'), path('B', 'Size'));
  const movedIntoRes = new StepExporter(movedIntoBadSet.store, movedIntoBadSet.view).export({ schema: 'IFC4', applyMutations: true });
  expect(new TextDecoder().decode(movedIntoRes.content)).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect(movedIntoRes.stats.warnings).toContain('entity #20: attribute HasProperties not written - expected a STEP reference list');
});

it('keeps native members, units, metadata base, and unwritable checks after whole-set rename round trip P -> R -> P (#13362 code review round 22 finding 5)', async () => {
  const extra = [
    "#9=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);",
    "#12=IFCPROPERTYSINGLEVALUE('Height','Nominal',IFCLENGTHMEASURE(100.),#3);",
    "#13=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);",
    "#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#9,#12,#13));",
    "#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);",
  ].join('\n');
  const writeFixed = (store: Awaited<ReturnType<typeof setup>>['store'], view: MutablePropertyView) =>
    new TextDecoder().decode(new StepExporter(store, view)
      .export({ schema: 'IFC4', applyMutations: true, timeStamp: '2026-01-01T00:00:00' }).content);

  // 1. P -> R -> P followed by setProperty P.Height with no unit matches a plain setProperty on P.
  const roundTrip = await setup(extra);
  roundTrip.view.renameProperty([1], path('P'), path('R'));
  roundTrip.view.renameProperty([1], path('R'), path('P'));
  roundTrip.view.setProperty(1, 'P', 'Height', 200, PropertyValueType.Real);
  const plain = await setup(extra);
  plain.view.setProperty(1, 'P', 'Height', 200, PropertyValueType.Real);
  const roundTripOut = writeFixed(roundTrip.store, roundTrip.view);
  const plainOut = writeFixed(plain.store, plain.view);
  expect(roundTripOut).toBe(plainOut);
  expect(roundTripOut).toContain("#9=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);");
  expect(roundTripOut).toContain("#13=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);");
  expect(roundTripOut).toMatch(/IFCPROPERTYSINGLEVALUE\('Height',\$,IFCLENGTHMEASURE\(200\.?0*\),#3\)/);
  expect(roundTripOut).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#9,");

  // 2. Metadata base alongside edited renamed member: editing Status after P -> R -> P keeps its enumeration #5.
  const roundTripMeta = await setup(extra);
  roundTripMeta.view.renameProperty([1], path('P'), path('R'));
  roundTripMeta.view.renameProperty([1], path('R'), path('P'));
  roundTripMeta.view.setProperty(1, 'P', 'Height', 200, PropertyValueType.Real);
  roundTripMeta.view.deleteProperty(1, 'P', 'Status');
  roundTripMeta.view.setProperty(1, 'P', 'Status', 'EXISTING');
  const plainMeta = await setup(extra);
  plainMeta.view.setProperty(1, 'P', 'Height', 200, PropertyValueType.Real);
  plainMeta.view.deleteProperty(1, 'P', 'Status');
  plainMeta.view.setProperty(1, 'P', 'Status', 'EXISTING');
  const roundTripMetaOut = writeFixed(roundTripMeta.store, roundTripMeta.view);
  const plainMetaOut = writeFixed(plainMeta.store, plainMeta.view);
  expect(roundTripMetaOut).toBe(plainMetaOut);
  expect(roundTripMetaOut).toContain("IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('EXISTING')),#5)");

  // 3. Metadata fallback when Height loses renamedFrom (delete + set after P -> R -> P) keeps source unit #3.
  const fallback = await setup(extra);
  fallback.view.renameProperty([1], path('P'), path('R'));
  fallback.view.renameProperty([1], path('R'), path('P'));
  fallback.view.deleteProperty(1, 'P', 'Height');
  fallback.view.setProperty(1, 'P', 'Height', 200, PropertyValueType.Real);
  const fallbackOut = fallback.write();
  expect(fallbackOut).toMatch(/IFCPROPERTYSINGLEVALUE\('Height',\$,IFCREAL\(200\.?0*\),#3\)/);
  expect(fallbackOut).toContain("#9=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);");
  expect(fallbackOut).toContain("#13=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);");
  expect(fallbackOut).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',");

  // 4a. Refused set-level HasProperties edit on P preserves regenerated P and warns after P -> R -> P (#15350).
  const unwritableSet = await setup(extra);
  unwritableSet.view.setPositionalAttribute(10, 4, { typed: { type: 'IFC;BAD', value: 1 } });
  unwritableSet.view.deleteProperty(1, 'P', 'Status');
  unwritableSet.view.renameProperty([1], path('P'), path('R'));
  unwritableSet.view.renameProperty([1], path('R'), path('P'));
  const unwritableSetRes = new StepExporter(unwritableSet.store, unwritableSet.view).export({ schema: 'IFC4', applyMutations: true });
  expect(new TextDecoder().decode(unwritableSetRes.content)).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#9,#12));");
  expect(unwritableSetRes.stats.warnings).toContain('entity #10: attribute HasProperties not written - expected a STEP reference list');

  // 4b. Refused slot-0 Name edit on #9 keeps 'Width' after P -> R -> P and warns in full export (#15350).
  const unwritableMember = await setup(extra);
  unwritableMember.view.setPositionalAttribute(9, 0, { typed: { type: 'IFC;BAD', value: 1 } });
  unwritableMember.view.renameProperty([1], path('P'), path('R'));
  unwritableMember.view.renameProperty([1], path('R'), path('P'));
  const unwritableMemberRes = new StepExporter(unwritableMember.store, unwritableMember.view).export({ schema: 'IFC4', applyMutations: true });
  expect(new TextDecoder().decode(unwritableMemberRes.content)).toContain("#9=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);");
  expect(unwritableMemberRes.stats.warnings).toContain('entity #9: attribute Name not written - expected a STEP text value');
  expect(writeDelta(unwritableMember.store, unwritableMember.view)).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#9,#12,#13));");

  // 5. Control: genuine deletePropertySet + createPropertySet followed by P -> R -> P still blocks deleted unit #3.
  const recreated = await setup(extra);
  recreated.view.deletePropertySet(1, 'P');
  recreated.view.createPropertySet(1, 'P', [{ name: 'Height', value: 100, type: PropertyValueType.Real }]);
  recreated.view.renameProperty([1], path('P'), path('R'));
  recreated.view.renameProperty([1], path('R'), path('P'));
  recreated.view.setProperty(1, 'P', 'Height', 200, PropertyValueType.Real);
  const recreatedOut = recreated.write();
  expect(recreatedOut).toMatch(/IFCPROPERTYSINGLEVALUE\('Height',\$,IFCREAL\(200\.?0*\),\$\)/);
  expect(recreatedOut).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Height',[^;]*#3\)/);
});

it('refuses set-level unwritable edit on conflicting same-named native sets when deleted and recreated (#13362 code review round 23 nit 2)', async () => {
  const extra = [
    "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(10.),#2);",
    "#21=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own',$,(#20));",
    "#22=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#1),#21);",
    "#23=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('keep'),$);",
    "#24=IFCPROPERTYSET('1ownSetGlobalId0000002',$,'Pset_Own',$,(#23));",
    "#25=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000002',$,$,$,(#1),#24);",
  ].join('\n');

  for (const badSetId of [21, 24]) {
    const recreated = await setup(extra);
    recreated.view.setPositionalAttribute(badSetId, 4, { typed: { type: 'IFC;BAD', value: 1 } });
    recreated.view.deletePropertySet(1, 'Pset_Own');
    recreated.view.createPropertySet(1, 'Pset_Own', [{ name: 'A', value: 42, type: PropertyValueType.Real }]);
    const recreatedRes = new StepExporter(recreated.store, recreated.view).export({ schema: 'IFC4', applyMutations: true });
    const recreatedOut = new TextDecoder().decode(recreatedRes.content);
    expect(recreatedOut).toMatch(/IFCPROPERTYSINGLEVALUE\('A',\$,IFCREAL\(42\.?0*\),\$\)/);
    expect(recreatedRes.stats.warnings).toContain(`entity #${badSetId}: attribute HasProperties not written - expected a STEP reference list`);
  }
});

const pSetExtra = [
  "#9=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);",
  "#12=IFCPROPERTYSINGLEVALUE('Height','Nominal',IFCLENGTHMEASURE(100.),#3);",
  "#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#9,#12));",
  "#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);",
].join('\n');

const parsedSetProps = async (out: string, setName: string) => {
  const { store: parsed } = await setup('', out);
  return extractPropertiesOnDemand(parsed, 1).filter(s => s.name === setName).flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
};

const writeDelta = (store: Awaited<ReturnType<typeof setup>>['store'], view: MutablePropertyView) =>
  new TextDecoder().decode(new StepExporter(store, view)
    .export({ schema: 'IFC4', applyMutations: true, deltaOnly: true }).content);

it('does not leak orphaned deleted source members after whole-set rename P -> R or round trip P -> R -> P (#13362)', async () => {
  const cases: Array<{ label: string; dest: 'R' | 'P'; act: (view: MutablePropertyView) => void }> = [
    {
      label: 'P -> R then delete(R.Width)',
      dest: 'R',
      act: (view) => {
        view.renameProperty([1], path('P'), path('R'));
        view.deleteProperty(1, 'R', 'Width');
      },
    },
    {
      label: 'P -> R -> P then delete(P.Width)',
      dest: 'P',
      act: (view) => {
        view.renameProperty([1], path('P'), path('R'));
        view.renameProperty([1], path('R'), path('P'));
        view.deleteProperty(1, 'P', 'Width');
      },
    },
    {
      label: 'delete(P.Width) then P -> R',
      dest: 'R',
      act: (view) => {
        view.deleteProperty(1, 'P', 'Width');
        view.renameProperty([1], path('P'), path('R'));
      },
    },
  ];

  for (const { label, dest, act } of cases) {
    const { store, view, write } = await setup(pSetExtra);
    act(view);

    const out = write();
    expect(out, `${label} (full)`).not.toMatch(/^#9=/m);
    expect(out, `${label} (full)`).toContain("#12=IFCPROPERTYSINGLEVALUE('Height','Nominal',IFCLENGTHMEASURE(100.),#3);");
    expect(out, `${label} (full)`).toContain(`IFCPROPERTYSET('0ddddddddddddddddddddd',$,'${dest}','Set P',(#12));`);

    expect(await parsedSetProps(out, dest), `${label} (parsed)`).toEqual([{ name: 'Height', value: 100 }]);

    const delta = writeDelta(store, view);
    expect(delta, `${label} (delta)`).not.toMatch(/^#9=/m);
    expect(delta, `${label} (delta)`).toContain(`IFCPROPERTYSET('0ddddddddddddddddddddd',$,'${dest}','Set P',(#12));`);
  }
});

it('does not leak orphaned source member when renaming a member inside a whole-set rename destination (#13362)', async () => {
  for (const dest of ['R', 'P'] as const) {
    const { store, view, write } = await setup(pSetExtra);
    view.renameProperty([1], path('P'), path('R'));
    if (dest === 'P') view.renameProperty([1], path('R'), path('P'));
    view.renameProperty([1], path(dest, 'Width'), path(dest, 'NewWidth'));

    const out = write();
    expect(out, `${dest} (full)`).not.toMatch(/^#9=/m);
    expect(out, `${dest} (full)`).toContain("IFCPROPERTYSINGLEVALUE('NewWidth','Nominal',IFCLENGTHMEASURE(35.),#3);");

    expect(await parsedSetProps(out, dest), `${dest} (parsed)`).toEqual([
      { name: 'Height', value: 100 },
      { name: 'NewWidth', value: 35 },
    ]);

    const delta = writeDelta(store, view);
    expect(delta, `${dest} (delta)`).not.toMatch(/^#9=/m);
    expect(delta, `${dest} (delta)`).toContain("IFCPROPERTYSINGLEVALUE('NewWidth','Nominal',IFCLENGTHMEASURE(35.),#3);");
  }
});

it('does not duplicate source member when natively renaming its Name after whole-set rename (#13362)', async () => {
  for (const dest of ['R', 'P'] as const) {
    const { store, view, write } = await setup(pSetExtra);
    view.renameProperty([1], path('P'), path('R'));
    if (dest === 'P') view.renameProperty([1], path('R'), path('P'));
    view.setAttribute(9, 'Name', 'Depth');

    const out = write();
    expect(out, `${dest} (full)`).not.toMatch(/^#9=/m);
    expect(out, `${dest} (full)`).not.toContain("'Depth'");
    expect(out, `${dest} (full)`).toMatch(/^#1[3-9]=IFCPROPERTYSINGLEVALUE\('Width','Nominal',IFCLENGTHMEASURE\(35\.\),#3\);/m);

    expect(await parsedSetProps(out, dest), `${dest} (parsed)`).toEqual([
      { name: 'Width', value: 35 },
      { name: 'Height', value: 100 },
    ]);

    const delta = writeDelta(store, view);
    expect(delta, `${dest} (delta)`).not.toMatch(/^#9=/m);
    expect(delta, `${dest} (delta)`).not.toContain("'Depth'");
  }
});

it('agrees between full and deltaOnly export for deleted vs live/set-level unwritable edits on whole-set rename destinations (#13362)', async () => {
  const deletedCases: Array<{ label: string; dest: 'R' | 'P'; act: (view: MutablePropertyView) => void }> = [
    {
      label: 'unwritable #9 -> delete(P.Width) -> P -> R',
      dest: 'R',
      act: (view) => {
        view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
        view.deleteProperty(1, 'P', 'Width');
        view.renameProperty([1], path('P'), path('R'));
      },
    },
    {
      label: 'unwritable #9 -> P -> R -> delete(R.Width)',
      dest: 'R',
      act: (view) => {
        view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
        view.renameProperty([1], path('P'), path('R'));
        view.deleteProperty(1, 'R', 'Width');
      },
    },
    {
      label: 'unwritable #9 -> P -> R -> P -> delete(P.Width)',
      dest: 'P',
      act: (view) => {
        view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
        view.renameProperty([1], path('P'), path('R'));
        view.renameProperty([1], path('R'), path('P'));
        view.deleteProperty(1, 'P', 'Width');
      },
    },
  ];

  for (const { label, dest, act } of deletedCases) {
    const { store, view, write } = await setup(pSetExtra);
    act(view);

    const out = write();
    const delta = writeDelta(store, view);
    expect(out, `${label} (full)`).not.toMatch(/^#9=/m);
    expect(out, `${label} (full)`).toContain(`IFCPROPERTYSET('0ddddddddddddddddddddd',$,'${dest}','Set P',(#12));`);
    expect(delta, `${label} (delta)`).not.toMatch(/^#9=/m);
    expect(delta, `${label} (delta)`).toContain(`IFCPROPERTYSET('0ddddddddddddddddddddd',$,'${dest}','Set P',(#12));`);
  }

  // Control 1: refused set-level HasProperties edit preserves regenerated R and warns in both full and deltaOnly (#15350).
  const badSet = await setup(pSetExtra);
  badSet.view.setPositionalAttribute(10, 4, { typed: { type: 'IFC;BAD', value: 1 } });
  badSet.view.renameProperty([1], path('P'), path('R'));
  badSet.view.deleteProperty(1, 'R', 'Width');
  const badSetFull = new StepExporter(badSet.store, badSet.view).export({ schema: 'IFC4', applyMutations: true });
  const badSetDelta = new StepExporter(badSet.store, badSet.view).export({ schema: 'IFC4', applyMutations: true, deltaOnly: true });
  expect(new TextDecoder().decode(badSetFull.content)).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'R','Set P',(#12));");
  expect(new TextDecoder().decode(badSetDelta.content)).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'R','Set P',(#12));");
  expect(badSetFull.stats.warnings).toContain('entity #10: attribute HasProperties not written - expected a STEP reference list');
  expect(badSetDelta.stats.warnings).toContain('entity #10: attribute HasProperties not written - expected a STEP reference list');

  // Control 2: live edited member (no delete) still refuses in both full and deltaOnly.
  const liveEdited = await setup(pSetExtra);
  liveEdited.view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  liveEdited.view.renameProperty([1], path('P'), path('R'));
  liveEdited.view.setProperty(1, 'R', 'Width', 40, PropertyValueType.Real);
  expect(liveEdited.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(liveEdited.store, liveEdited.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

  // Control 3: live renamed member still refuses in both full and deltaOnly.
  const renamedMember = await setup(pSetExtra);
  renamedMember.view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  renamedMember.view.renameProperty([1], path('P'), path('R'));
  renamedMember.view.renameProperty([1], path('R', 'Width'), path('R', 'NewWidth'));
  expect(renamedMember.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(renamedMember.store, renamedMember.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

  // Control 4: P -> R -> P with slot-2 BAD edit and no delete still refuses in both full and deltaOnly when edited/renamed,
  // and refuses full export when untouched (#9 is reused untouched in deltaOnly).
  const roundTripLiveEdited = await setup(pSetExtra);
  roundTripLiveEdited.view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  roundTripLiveEdited.view.renameProperty([1], path('P'), path('R'));
  roundTripLiveEdited.view.renameProperty([1], path('R'), path('P'));
  roundTripLiveEdited.view.setProperty(1, 'P', 'Width', 40, PropertyValueType.Real);
  expect(roundTripLiveEdited.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(roundTripLiveEdited.store, roundTripLiveEdited.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

  const roundTripLiveRenamed = await setup(pSetExtra);
  roundTripLiveRenamed.view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  roundTripLiveRenamed.view.renameProperty([1], path('P'), path('R'));
  roundTripLiveRenamed.view.renameProperty([1], path('R'), path('P'));
  roundTripLiveRenamed.view.renameProperty([1], path('P', 'Width'), path('P', 'NewWidth'));
  expect(roundTripLiveRenamed.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(roundTripLiveRenamed.store, roundTripLiveRenamed.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

  const roundTripLiveUntouched = await setup(pSetExtra);
  roundTripLiveUntouched.view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  roundTripLiveUntouched.view.renameProperty([1], path('P'), path('R'));
  roundTripLiveUntouched.view.renameProperty([1], path('R'), path('P'));
  expect(roundTripLiveUntouched.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
});

it('defers a leading removed sibling to the restored sourceId in liveSetMembers so rebuilt base and STEP order follow the restored member (#13362)', async () => {
  const { store, view, write } = await setup("#9=IFCPROPERTYSINGLEVALUE('Width',$,IFCLABEL('dup'),$);");
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.renameProperty([1], path('A', 'Width'), path('Q', 'Width'));
  view.setPositionalAttribute(7, 4, ['#9', '#6', '#4']);
  view.deleteProperty(1, 'A', 'Width');
  view.renameProperty([1], path('Q', 'Width'), path('A', 'Width'));
  view.setAttribute(4, 'Name', 'Other');

  // Switch to the file-only extractor so #9 precedes #6 and restored #4 in HasProperties.
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));

  let capturedBase: PropertySet[] | undefined;
  const origGetForEntity = view.getForEntity.bind(view);
  const spy = vi.spyOn(view, 'getForEntity').mockImplementation((entityId, baseProvider) => {
    if (entityId === 1 && baseProvider) capturedBase = baseProvider(entityId);
    return origGetForEntity(entityId, baseProvider);
  });
  let out: string;
  try {
    out = write();
  } finally {
    spy.mockRestore();
  }

  const baseA = capturedBase?.find(s => s.name === 'A');
  expect(baseA).toBeDefined();
  expect(baseA!.properties.map(p => ({
    name: p.name,
    expressId: (p as { expressId?: number }).expressId,
  }))).toEqual([
    { name: 'Status', expressId: 6 },
    { name: 'Width', expressId: 4 },
  ]);

  expect(out).toContain("IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect(out).not.toContain("'Other'");
  expect(out).not.toContain("'dup'");
  expect(out).not.toMatch(/^#9=/m);

  const { store: parsed } = await setup('', out);
  const exportA = extractPropertiesOnDemand(parsed, 1).filter(s => s.name === 'A').flatMap(s => s.properties)
    .map(p => ({ name: p.name, value: p.value }));
  expect(exportA).toEqual([
    { name: 'Status', value: 'NEW' },
    { name: 'Width', value: 35 },
  ]);
});

it('skips unwritable dead source members by id when renamed-in, while refusing metadata-donating delete+set replacements (#13362)', async () => {
  const newValueCases: Array<{ label: string; act: (view: MutablePropertyView) => void }> = [
    {
      label: 'unwritable #9 -> delete(P.Width) -> P -> R -> set(R.Width, 40)',
      act: (view) => {
        view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
        view.deleteProperty(1, 'P', 'Width');
        view.renameProperty([1], path('P'), path('R'));
        view.setProperty(1, 'R', 'Width', 40, PropertyValueType.Real);
      },
    },
    {
      label: 'unwritable #9 -> P -> R -> delete(R.Width) -> set(R.Width, 40)',
      act: (view) => {
        view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
        view.renameProperty([1], path('P'), path('R'));
        view.deleteProperty(1, 'R', 'Width');
        view.setProperty(1, 'R', 'Width', 40, PropertyValueType.Real);
      },
    },
  ];

  for (const { label, act } of newValueCases) {
    const { store, view, write } = await setup(pSetExtra);
    act(view);

    expect(write, `${label} (full)`).toThrow('Cannot write "IFC;BAD" as a STEP type name');
    expect(() => writeDelta(store, view), `${label} (delta)`).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  }

  const renamedInCases: Array<{ label: string; act: (view: MutablePropertyView) => void }> = [
    {
      label: 'variant (a): delete(P.Width) -> P -> R -> rename(R.Height -> R.Width)',
      act: (view) => {
        view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
        view.deleteProperty(1, 'P', 'Width');
        view.renameProperty([1], path('P'), path('R'));
        view.renameProperty([1], path('R', 'Height'), path('R', 'Width'));
      },
    },
    {
      label: 'variant (b): P -> R -> delete(R.Width) -> rename(R.Height -> R.Width)',
      act: (view) => {
        view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
        view.renameProperty([1], path('P'), path('R'));
        view.deleteProperty(1, 'R', 'Width');
        view.renameProperty([1], path('R', 'Height'), path('R', 'Width'));
      },
    },
  ];

  for (const { label, act } of renamedInCases) {
    const { store, view, write } = await setup(pSetExtra);
    act(view);

    const out = write();
    expect(out, `${label} (full)`).not.toMatch(/^#9=/m);
    expect(out, `${label} (full)`).not.toMatch(/^#12=/m);
    expect(out, `${label} (full)`).toMatch(/^#1[3-9]=IFCPROPERTYSINGLEVALUE\('Width','Nominal',IFCLENGTHMEASURE\(100\.\),#3\);/m);
    expect(await parsedSetProps(out, 'R'), `${label} (parsed)`).toEqual([
      { name: 'Width', value: 100 },
    ]);

    const delta = writeDelta(store, view);
    expect(delta, `${label} (delta)`).not.toMatch(/^#9=/m);
    expect(delta, `${label} (delta)`).toMatch(/^#1[3-9]=IFCPROPERTYSINGLEVALUE\('Width','Nominal',IFCLENGTHMEASURE\(100\.\),#3\);/m);
  }

  // Controls where #9 is live (no delete) with the unwritable edit must still refuse.
  const liveUntouched = await setup(pSetExtra);
  liveUntouched.view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  liveUntouched.view.renameProperty([1], path('P'), path('R'));
  expect(liveUntouched.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');

  const liveEdited = await setup(pSetExtra);
  liveEdited.view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  liveEdited.view.renameProperty([1], path('P'), path('R'));
  liveEdited.view.setProperty(1, 'R', 'Width', 40, PropertyValueType.Real);
  expect(liveEdited.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(liveEdited.store, liveEdited.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');
});

it('refuses slot-3 unwritable Unit and EnumerationReference on whole-set rename delete+set coherently with metadata donation (#13362 Neon r11 R11-2)', async () => {
  const enumExtra = [
    "#9=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);",
    "#12=IFCPROPERTYSINGLEVALUE('Height','Nominal',IFCLENGTHMEASURE(100.),#3);",
    "#13=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);",
    "#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#9,#12,#13));",
    "#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);",
  ].join('\n');

  // The same four edit orders apply to a Unit (#9 Width) and an EnumerationReference (#13 Status).
  const slot3Cases = (id: number, prop: string, extra: string, value: Parameters<MutablePropertyView['setProperty']>[3], type?: PropertyValueType) => {
    const bad = (view: MutablePropertyView) => view.setPositionalAttribute(id, 3, { typed: { type: 'IFC;BAD', value: 1 } });
    const setValue = (view: MutablePropertyView, set: string) => view.setProperty(1, set, prop, value, type);
    const cases: Array<{ label: string; extra: string; act: (view: MutablePropertyView) => void }> = [
      { label: `P -> R -> delete(R.${prop}) -> set(R.${prop})`, extra, act: (view) => {
        view.renameProperty([1], path('P'), path('R'));
        view.deleteProperty(1, 'R', prop);
        setValue(view, 'R');
      } },
      { label: `delete(P.${prop}) -> P -> R -> set(R.${prop})`, extra, act: (view) => {
        view.deleteProperty(1, 'P', prop);
        view.renameProperty([1], path('P'), path('R'));
        setValue(view, 'R');
      } },
      { label: `P -> R -> P -> delete(P.${prop}) -> set(P.${prop})`, extra, act: (view) => {
        view.renameProperty([1], path('P'), path('R'));
        view.renameProperty([1], path('R'), path('P'));
        view.deleteProperty(1, 'P', prop);
        setValue(view, 'P');
      } },
      { label: `no-rename delete(P.${prop}) -> set(P.${prop})`, extra, act: (view) => {
        view.deleteProperty(1, 'P', prop);
        setValue(view, 'P');
      } },
    ];
    return cases.map(({ label, extra: setupExtra, act }) => ({
      label: `#${id} slot-3 BAD -> ${label}`,
      extra: setupExtra,
      act: (view: MutablePropertyView) => { bad(view); act(view); },
    }));
  };

  for (const { label, extra, act } of [
    ...slot3Cases(9, 'Width', pSetExtra, 40, PropertyValueType.Real),
    ...slot3Cases(13, 'Status', enumExtra, 'EXISTING'),
  ]) {
    const { store, view, write } = await setup(extra);
    act(view);
    // Slot 3 (Unit / EnumerationReference) is a declared reference slot: typed-object edits are refused
    // and the original reference (#3 / #5) is preserved for metadata donation (#15350).
    const expected = label.startsWith('#9')
      ? /IFCPROPERTYSINGLEVALUE\('Width',\$,IFC(?:REAL|LENGTHMEASURE)\(40\.?0*\),#3\)/
      : /IFCPROPERTY(?:ENUMERATEDVALUE\('Status',\$,\(IFCLABEL\('EXISTING'\)\),#5\)|SINGLEVALUE\('Status',\$,IFCLABEL\('EXISTING'\),\$\))/;
    expect(write(), `${label} (full)`).toMatch(expected);
    expect(writeDelta(store, view), `${label} (delta)`).toMatch(expected);
  }

  // Writable metadata donation controls stay coherent: without the BAD edit, #3 and #5 are still donated.
  const writableUnit = await setup(pSetExtra);
  writableUnit.view.renameProperty([1], path('P'), path('R'));
  writableUnit.view.deleteProperty(1, 'R', 'Width');
  writableUnit.view.setProperty(1, 'R', 'Width', 40, PropertyValueType.Real);
  expect(writableUnit.write()).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCREAL\(40\.?0*\),#3\)/);
  expect(writeDelta(writableUnit.store, writableUnit.view)).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCREAL\(40\.?0*\),#3\)/);

  const writableEnum = await setup(enumExtra);
  writableEnum.view.renameProperty([1], path('P'), path('R'));
  writableEnum.view.deleteProperty(1, 'R', 'Status');
  writableEnum.view.setProperty(1, 'R', 'Status', 'EXISTING');
  expect(writableEnum.write()).toContain("IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('EXISTING')),#5)");
  expect(writeDelta(writableEnum.store, writableEnum.view)).toContain("IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('EXISTING')),#5)");
});

it('refuses unwritable members on whole-set rename destinations when liveSetMembers drops the set or member, including empty-name edits (#13362)', async () => {
  const conflictingOwn = [
    "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(10.),#2);",
    "#21=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own',$,(#20));",
    "#22=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#1),#21);",
    "#23=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('keep'),$);",
    "#24=IFCPROPERTYSET('1ownSetGlobalId0000002',$,'Pset_Own',$,(#23));",
    "#25=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000002',$,$,$,(#1),#24);",
  ].join('\n');

  // 1a. Conflicting same-named native sets (#21 with A=#20, #24 with B=#23) where liveSetMembers drops Pset_Own.
  // Case i: view-aware extractor with #23 deleted so renameProperty sees only #21, while sourceSetOffers sees both #21 and #24.
  const conflictDeletedSibling = await setup(conflictingOwn);
  conflictDeletedSibling.view.setOnDemandExtractor((id, v) => extractPropertiesOnDemand(conflictDeletedSibling.store, id, v));
  conflictDeletedSibling.view.deleteEntity(23);
  conflictDeletedSibling.view.setPositionalAttribute(20, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  conflictDeletedSibling.view.renameProperty([1], path('Pset_Own'), path('R'));
  expect(conflictDeletedSibling.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(conflictDeletedSibling.store, conflictDeletedSibling.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

  // Case ii: single-set base over conflicting native sets.
  const conflictSingleBase = await setup(conflictingOwn);
  conflictSingleBase.view.setOnDemandExtractor(() => [{
    name: 'Pset_Own',
    globalId: '1ownSetGlobalId0000001',
    properties: [{ name: 'A', type: PropertyValueType.Real, value: 10, expressId: 20 }],
  }]);
  conflictSingleBase.view.setPositionalAttribute(20, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  conflictSingleBase.view.renameProperty([1], path('Pset_Own'), path('R'));
  expect(conflictSingleBase.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(conflictSingleBase.store, conflictSingleBase.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

  // Dead control on the same conflicting fixture: deleting R.A makes #20 dead, so export succeeds without #20.
  const conflictDeletedMember = await setup(conflictingOwn);
  conflictDeletedMember.view.setOnDemandExtractor((id, v) => extractPropertiesOnDemand(conflictDeletedMember.store, id, v));
  conflictDeletedMember.view.deleteEntity(23);
  conflictDeletedMember.view.setPositionalAttribute(20, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  conflictDeletedMember.view.renameProperty([1], path('Pset_Own'), path('R'));
  conflictDeletedMember.view.deleteProperty(1, 'R', 'A');
  conflictDeletedMember.view.setProperty(1, 'R', 'C', 1, PropertyValueType.Real);
  const conflictDeadOut = conflictDeletedMember.write();
  expect(conflictDeadOut).not.toMatch(/^#20=/m);
  expect(conflictDeadOut).toContain("IFCPROPERTYSINGLEVALUE('C',$,IFCREAL(1.),$)");

  // Case iii: native Name edit makes #24 conflict with #21 under Pset_Own after Pset_Own -> R, including Pset_Own.A -> Pset_Own.Other round-trip.
  const conflictOther = conflictingOwn.replace("'Pset_Own',$,(#23)", "'Pset_Other',$,(#23)");
  const conflictNativeName = await setup(conflictOther);
  conflictNativeName.view.setAttribute(24, 'Name', 'Pset_Own');
  conflictNativeName.view.setPositionalAttribute(20, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  conflictNativeName.view.renameProperty([1], path('Pset_Own'), path('R'));
  expect(conflictNativeName.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(conflictNativeName.store, conflictNativeName.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

  const conflictRoundTrip = await setup(conflictOther);
  conflictRoundTrip.view.setPositionalAttribute(20, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  conflictRoundTrip.view.renameProperty([1], path('Pset_Own', 'A'), path('Pset_Own', 'Other'));
  conflictRoundTrip.view.renameProperty([1], path('Pset_Own'), path('R'));
  conflictRoundTrip.view.renameProperty([1], path('R'), path('Pset_Own'));
  conflictRoundTrip.view.setAttribute(24, 'Name', 'Pset_Own');
  expect(conflictRoundTrip.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(conflictRoundTrip.store, conflictRoundTrip.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

  // 1b. Null record in liveSetMembers: created member with unwritable edit added to P's HasProperties before P -> R.
  const nullRecord = await setup(pSetExtra);
  new StoreEditor(nullRecord.store, nullRecord.view);
  nullRecord.view.setOnDemandExtractor((id, v) => extractPropertiesOnDemand(nullRecord.store, id, v));
  const createdBadId = nullRecord.view.createEntity('IfcPropertySingleValue', [
    'Extra',
    null,
    { typed: { type: 'IFC;BAD', value: 1 } },
    null,
  ]).expressId;
  nullRecord.view.setPositionalAttribute(10, 4, ['#9', '#12', `#${createdBadId}`]);
  nullRecord.view.renameProperty([1], path('P'), path('R'));
  expect(nullRecord.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(nullRecord.store, nullRecord.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

  // 1c. touched early continue in liveSetMembers: source set had only an empty-named member in file base.
  const emptySourceSet = [
    "#9=IFCPROPERTYSINGLEVALUE('','Nominal',IFCLENGTHMEASURE(35.),#3);",
    "#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#9));",
    "#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);",
  ].join('\n');
  const touchedContinue = await setup(emptySourceSet);
  touchedContinue.view.setOnDemandExtractor((id, v) => extractPropertiesOnDemand(touchedContinue.store, id, v));
  touchedContinue.view.setAttribute(9, 'Name', 'Width');
  touchedContinue.view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  touchedContinue.view.renameProperty([1], path('P'), path('R'));
  touchedContinue.view.setOnDemandExtractor(id => extractPropertiesOnDemand(touchedContinue.store, id));
  expect(touchedContinue.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(touchedContinue.store, touchedContinue.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

  // 1d. id-less live extractor whose native Name edit hides the file name before P -> R,
  // plus file-only id-less extractors that exercise memberSourceName in destinationOriginSet.
  const stripExpressId = <T extends object>(prop: T): T => {
    const copy = { ...prop };
    Reflect.deleteProperty(copy, 'expressId');
    return copy;
  };
  const idlessRenamed = await setup(pSetExtra);
  idlessRenamed.view.setOnDemandExtractor((id, v) => extractPropertiesOnDemand(idlessRenamed.store, id, v).map(s => ({
    ...s,
    properties: s.properties.map(stripExpressId),
  })));
  idlessRenamed.view.setAttribute(9, 'Name', 'Breadth');
  idlessRenamed.view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  idlessRenamed.view.renameProperty([1], path('P'), path('R'));
  expect(idlessRenamed.view.getPropertyMutation(1, 'R', 'Breadth')?.renamedFrom?.sourceId).toBeUndefined();
  expect(idlessRenamed.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(idlessRenamed.store, idlessRenamed.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

  const idlessDeleted = await setup(pSetExtra);
  idlessDeleted.view.setOnDemandExtractor((id, v) => extractPropertiesOnDemand(idlessDeleted.store, id, v).map(s => ({
    ...s,
    properties: s.properties.map(stripExpressId),
  })));
  idlessDeleted.view.setAttribute(9, 'Name', 'Breadth');
  idlessDeleted.view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  idlessDeleted.view.renameProperty([1], path('P'), path('R'));
  idlessDeleted.view.deleteProperty(1, 'R', 'Breadth');
  const idlessDeadOut = idlessDeleted.write();
  expect(idlessDeadOut).not.toMatch(/^#9=/m);
  expect(await parsedSetProps(idlessDeadOut, 'R')).toEqual([{ name: 'Height', value: 100 }]);

  // File-only id-less extractor: origin.property.name stays 'A' while native Name changes to 'RenamedNative' (memberSourceName === 'A').
  const idlessConflictSourceName = await setup(conflictOther);
  idlessConflictSourceName.view.setOnDemandExtractor(id => extractPropertiesOnDemand(idlessConflictSourceName.store, id).map(s => ({
    ...s,
    properties: s.properties.map(stripExpressId),
  })));
  idlessConflictSourceName.view.setAttribute(20, 'Name', 'RenamedNative');
  idlessConflictSourceName.view.setPositionalAttribute(20, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  idlessConflictSourceName.view.renameProperty([1], path('Pset_Own'), path('R'));
  expect(idlessConflictSourceName.view.getPropertyMutation(1, 'R', 'A')?.renamedFrom).toMatchObject({
    psetName: 'Pset_Own',
    property: { name: 'A' },
  });
  expect(idlessConflictSourceName.view.getPropertyMutation(1, 'R', 'A')?.renamedFrom?.sourceId).toBeUndefined();
  idlessConflictSourceName.view.setAttribute(24, 'Name', 'Pset_Own');
  expect(idlessConflictSourceName.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(idlessConflictSourceName.store, idlessConflictSourceName.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

  // File-only id-less extractor on 1-member P with slot-0 BAD (name === '', memberSourceName === 'Width').
  const singleMemberIdlessP = [
    "#9=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);",
    "#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#9));",
    "#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);",
  ].join('\n');
  const idlessEmptySlot0 = await setup(singleMemberIdlessP);
  idlessEmptySlot0.view.setOnDemandExtractor(id => extractPropertiesOnDemand(idlessEmptySlot0.store, id).map(s => ({
    ...s,
    properties: s.properties.map(stripExpressId),
  })));
  idlessEmptySlot0.view.setPositionalAttribute(9, 0, { typed: { type: 'IFC;BAD', value: 1 } });
  idlessEmptySlot0.view.renameProperty([1], path('P', 'Width'), path('Q', 'Depth'));
  expect(idlessEmptySlot0.view.getPropertyMutation(1, 'Q', 'Depth')?.renamedFrom?.sourceId).toBeUndefined();
  expect(idlessEmptySlot0.write()).toContain("IFCPROPERTYSINGLEVALUE('Depth','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect(writeDelta(idlessEmptySlot0.store, idlessEmptySlot0.view)).toContain("IFCPROPERTYSINGLEVALUE('Depth','Nominal',IFCLENGTHMEASURE(35.),#3)");

  // 2. Refused slot-0 Name edit on #9 keeps 'Width' and renames cleanly to P.Depth (#15350).
  const hiddenEmptyName = await setup(pSetExtra);
  hiddenEmptyName.view.setPositionalAttribute(9, 0, { typed: { type: 'IFC;BAD', value: 1 } });
  hiddenEmptyName.view.renameProperty([1], path('P', 'Width'), path('P', 'Depth'));
  expect(hiddenEmptyName.write()).toContain("IFCPROPERTYSINGLEVALUE('Depth','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect(writeDelta(hiddenEmptyName.store, hiddenEmptyName.view)).toContain("IFCPROPERTYSINGLEVALUE('Depth','Nominal',IFCLENGTHMEASURE(35.),#3)");
});

it('refuses unwritable dropped/empty-name renamed members across cross-set moves, enums, conflicting sets, and created members (#13362 Neon r11 R11-1)', async () => {
  const singleMemberP = [
    "#9=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);",
    "#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#9));",
    "#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);",
  ].join('\n');

  // 1a. Cross-set P.Width -> Q.Depth with refused #9 slot-0 Name edit preserves renamed Depth (#15350).
  const crossVacated = await setup(singleMemberP);
  crossVacated.view.setPositionalAttribute(9, 0, { typed: { type: 'IFC;BAD', value: 1 } });
  crossVacated.view.renameProperty([1], path('P', 'Width'), path('Q', 'Depth'));
  expect(crossVacated.write()).toContain("IFCPROPERTYSINGLEVALUE('Depth','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect(writeDelta(crossVacated.store, crossVacated.view)).toContain("IFCPROPERTYSINGLEVALUE('Depth','Nominal',IFCLENGTHMEASURE(35.),#3)");

  // 1b. Cross-set P.Width -> Q.Depth with refused #9 slot-0 Name edit and surviving sibling #12 (#15350).
  const crossSibling = await setup(pSetExtra);
  crossSibling.view.setPositionalAttribute(9, 0, { typed: { type: 'IFC;BAD', value: 1 } });
  crossSibling.view.renameProperty([1], path('P', 'Width'), path('Q', 'Depth'));
  expect(crossSibling.write()).toContain("IFCPROPERTYSINGLEVALUE('Depth','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect(writeDelta(crossSibling.store, crossSibling.view)).toContain("IFCPROPERTYSINGLEVALUE('Depth','Nominal',IFCLENGTHMEASURE(35.),#3)");

  // 2. Enum #13 slot-0 Name refused + rename (same-set and cross-set, untouched and value-edited) and P -> R -> P (#15350).
  const enumExtra = [
    "#9=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);",
    "#12=IFCPROPERTYSINGLEVALUE('Height','Nominal',IFCLENGTHMEASURE(100.),#3);",
    "#13=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);",
    "#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#9,#12,#13));",
    "#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);",
  ].join('\n');

  for (const target of [path('P', 'State'), path('Q', 'State')]) {
    for (const editValue of [false, true]) {
      const enumCase = await setup(enumExtra);
      enumCase.view.setPositionalAttribute(13, 0, { typed: { type: 'IFC;BAD', value: 1 } });
      enumCase.view.renameProperty([1], path('P', 'Status'), target);
      if (editValue) enumCase.view.setProperty(1, target.psetName, target.propName!, 'EXISTING');
      const expectedEnum = editValue
        ? "IFCPROPERTYENUMERATEDVALUE('State',$,(IFCLABEL('EXISTING')),#5)"
        : "IFCPROPERTYENUMERATEDVALUE('State',$,(IFCLABEL('NEW')),#5)";
      expect(enumCase.write()).toContain(expectedEnum);
      expect(writeDelta(enumCase.store, enumCase.view)).toContain(expectedEnum);
    }
  }

  for (const editValue of [false, true]) {
    const enumRoundTrip = await setup(enumExtra);
    enumRoundTrip.view.setPositionalAttribute(13, 0, { typed: { type: 'IFC;BAD', value: 1 } });
    enumRoundTrip.view.renameProperty([1], path('P'), path('R'));
    enumRoundTrip.view.renameProperty([1], path('R'), path('P'));
    if (editValue) enumRoundTrip.view.setProperty(1, 'P', 'Status', 'EXISTING');
    const expectedEnum = editValue
      ? "IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('EXISTING')),#5)"
      : "IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5)";
    expect(enumRoundTrip.write()).toContain(expectedEnum);
    expect(writeDelta(enumRoundTrip.store, enumRoundTrip.view)).toContain(
      editValue ? expectedEnum : "IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#9,#12,#13));",
    );
  }

  // 3. conflictingOwn #20 slot-2 value BAD + property rename (same-set and cross-set, with and without #23).
  const conflictingOwn = [
    "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(10.),#2);",
    "#21=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own',$,(#20));",
    "#22=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#1),#21);",
    "#23=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('keep'),$);",
    "#24=IFCPROPERTYSET('1ownSetGlobalId0000002',$,'Pset_Own',$,(#23));",
    "#25=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000002',$,$,$,(#1),#24);",
  ].join('\n');

  const conflictOther = conflictingOwn.replace("'Pset_Own',$,(#23)", "'Pset_Other',$,(#23)");
  for (const target of [path('Pset_Own', 'Renamed'), path('Q', 'Renamed')]) {
    const conflictNative = await setup(conflictOther);
    conflictNative.view.setPositionalAttribute(20, 2, { typed: { type: 'IFC;BAD', value: 1 } });
    conflictNative.view.renameProperty([1], path('Pset_Own', 'A'), target);
    conflictNative.view.setAttribute(24, 'Name', 'Pset_Own');
    expect(conflictNative.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
    expect(() => writeDelta(conflictNative.store, conflictNative.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

    const conflictSingle = await setup(conflictingOwn);
    conflictSingle.view.setOnDemandExtractor(() => [{
      name: 'Pset_Own',
      globalId: '1ownSetGlobalId0000001',
      properties: [{ name: 'A', type: PropertyValueType.Real, value: 10, expressId: 20 }],
    }]);
    conflictSingle.view.setPositionalAttribute(20, 2, { typed: { type: 'IFC;BAD', value: 1 } });
    conflictSingle.view.renameProperty([1], path('Pset_Own', 'A'), target);
    expect(conflictSingle.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
    expect(() => writeDelta(conflictSingle.store, conflictSingle.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  }

  const conflictVacated = await setup(conflictingOwn);
  conflictVacated.view.setOnDemandExtractor((id, v) => extractPropertiesOnDemand(conflictVacated.store, id, v));
  conflictVacated.view.deleteEntity(23);
  conflictVacated.view.setPositionalAttribute(20, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  conflictVacated.view.renameProperty([1], path('Pset_Own', 'A'), path('Q', 'Renamed'));
  expect(conflictVacated.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(conflictVacated.store, conflictVacated.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');

  // 4. createdBadId 'Extra' slot-2 value BAD + rename (same-set and cross-set with and without siblings in P).
  for (const [target, vacateP] of [
    [path('P', 'Renamed'), false],
    [path('Q', 'Renamed'), false],
    [path('Q', 'Renamed'), true],
  ] as const) {
    const createdCase = await setup(pSetExtra);
    new StoreEditor(createdCase.store, createdCase.view);
    createdCase.view.setOnDemandExtractor((id, v) => extractPropertiesOnDemand(createdCase.store, id, v));
    const createdBadId = createdCase.view.createEntity('IfcPropertySingleValue', [
      'Extra',
      null,
      { typed: { type: 'IFC;BAD', value: 1 } },
      null,
    ]).expressId;
    createdCase.view.setPositionalAttribute(
      10,
      4,
      vacateP ? [`#${createdBadId}`] : ['#9', '#12', `#${createdBadId}`],
    );
    createdCase.view.renameProperty([1], path('P', 'Extra'), target);
    expect(createdCase.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
    expect(() => writeDelta(createdCase.store, createdCase.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  }
});

it('exports cleanly when passed a partial MutablePropertyView omitting getPropertyMutationsForSet and attribute/entity methods (#13362 Neon r11 R11-3a)', async () => {
  const omitKeys = (view: MutablePropertyView, omitted: ReadonlySet<PropertyKey>): MutablePropertyView =>
    new Proxy(view, {
      get(target, key) {
        if (omitted.has(key)) return undefined;
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

  // 1. Partial view omitting getPropertyMutationsForSet, attribute/positional/new-entity/type/base/delete methods.
  const edited = await setup(pSetExtra);
  edited.view.setProperty(1, 'A', 'Width', 40, PropertyValueType.Real);
  const minimalPartial = omitKeys(edited.view, new Set<PropertyKey>([
    'getPropertyMutationsForSet',
    'getAttributeMutationsForEntity',
    'getPositionalMutationsForEntity',
    'getNewEntity',
    'getEntityTypeMutation',
    'getBasePropertiesForEntity',
    'isDeleted',
  ]));

  const fullOut = edited.writeView(minimalPartial);
  expect(fullOut).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(40\.?0*\),#3\)/);
  const deltaOut = writeDelta(edited.store, minimalPartial);
  expect(deltaOut).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(40\.?0*\),#3\)/);

  // 2. Partial view omitting getPropertyMutationsForSet and getAttributeMutationsForEntity on property deletion.
  const deleted = await setup();
  deleted.view.deleteProperty(1, 'A', 'Width');
  const partialDelete = omitKeys(deleted.view, new Set<PropertyKey>([
    'getPropertyMutationsForSet',
    'getAttributeMutationsForEntity',
  ]));

  expect(deleted.writeView(partialDelete)).not.toMatch(/^#4=/m);
  expect(writeDelta(deleted.store, partialDelete)).not.toMatch(/^#4=/m);

  // 3. Partial view omitting getPropertyMutationsForSet and attribute/entity methods on rename export.
  const renamed = await setup();
  renamed.view.renameProperty([1], path('A', 'Width'), path('A', 'Size'));
  const partialRename = omitKeys(renamed.view, new Set<PropertyKey>([
    'getPropertyMutationsForSet',
    'getAttributeMutationsForEntity',
    'getPositionalMutationsForEntity',
    'getNewEntity',
    'getEntityTypeMutation',
    'isDeleted',
  ]));
  expect(renamed.writeView(partialRename)).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect(writeDelta(renamed.store, partialRename)).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
});

it('refuses a touched set on a partial view without getBasePropertiesForEntity instead of rewriting untouched members (#13362 code review r12 finding 1)', async () => {
  const touched = await setup(pSetExtra);
  touched.view.setPositionalAttribute(9, 2, { typed: { type: 'IFCLENGTHMEASURE', value: 50 } });
  touched.view.setProperty(1, 'P', 'Height', 120, PropertyValueType.Real);
  const withoutBase = (view: MutablePropertyView): MutablePropertyView => new Proxy(view, {
    get(target, key) {
      if (key === 'getBasePropertiesForEntity') return undefined;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  expect(() => touched.writeView(withoutBase(touched.view))).toThrow('Cannot rebuild edited property set "P" on #1');

  // Deleted and renamed sets refuse too: without base rows the caller would re-add or lose hidden members.
  const deletedSet = await setup(pSetExtra);
  deletedSet.view.setPositionalAttribute(9, 2, { typed: { type: 'IFCLENGTHMEASURE', value: 50 } });
  deletedSet.view.deletePropertySet(1, 'P');
  expect(() => deletedSet.writeView(withoutBase(deletedSet.view))).toThrow('Cannot rebuild edited property set "P" on #1');
  const renamedSet = await setup(pSetExtra);
  renamedSet.view.setPositionalAttribute(12, 2, { typed: { type: 'IFCLENGTHMEASURE', value: 50 } });
  renamedSet.view.renameProperty([1], path('P'), path('Q'));
  expect(() => renamedSet.writeView(withoutBase(renamedSet.view))).toThrow('Cannot rebuild edited property set "P" on #1');

  // An entity-deleted member stays out: P keeps only the edited #12.
  const memberDeleted = await setup(pSetExtra);
  memberDeleted.view.setPositionalAttribute(12, 2, { typed: { type: 'IFCLENGTHMEASURE', value: 50 } });
  memberDeleted.view.deleteEntity(9);
  const memberDeletedOut = memberDeleted.writeView(withoutBase(memberDeleted.view));
  expect(memberDeletedOut).not.toMatch(/^#9=/m);
  expect(memberDeletedOut).toContain("#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#12));");
});

it('keeps one unit slot per live occurrence when a rename is pinned to another source id (#13362 code review r12 finding 2)', () => {
  const member = (id: number, unit: number): LiveMember => ({
    id,
    name: 'Width',
    record: { expressId: id, type: 'IFCPROPERTYSINGLEVALUE', attributes: ['Width', null, 1, unit] } as unknown as LiveMember['record'],
  });
  const view = {
    getPropertyMutation: () => ({ operation: 'SET', renamedFrom: { psetName: 'P', propName: 'Width', sourceId: 14, unitChanged: false } }),
  } as unknown as MutablePropertyView;
  expect(editedSourceMemberUnits(view, 1, 'P', [member(9, 3), member(14, 4)]).get('Width')).toEqual([null, 4]);
});

it('refuses set-level unwritable entries on deleted-then-recreated sets independently of sourceSetText while skipping member-level entries (#13362 Neon r11 R11-3b)', async () => {
  const extra = [
    "#21=IFCPROPERTYSINGLEVALUE('Size',$,IFCLENGTHMEASURE(10.),#2);",
    "#20=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B','Deleted',(#21));",
    "#22=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#20);",
  ].join('\n');

  // 1. Direct refuseUnwritableMembers check (independent of sourceSetText): setLevel throws, member-level skips.
  const direct = await setup(extra);
  direct.view.deletePropertySet(1, 'B');
  direct.view.createPropertySet(1, 'B', [{ name: 'Size', value: 42, type: PropertyValueType.Real }]);
  const regeneratedB = direct.view.getForEntity(1).filter(s => s.name === 'B');
  const badErr = new Error('Cannot write "IFC;BAD" as a STEP type name');
  const destIdentity = (name: string) => name;

  for (const deltaOnly of [false, true]) {
    expect(() => refuseUnwritableMembers(
      direct.view,
      1,
      regeneratedB,
      new Map([['B', [{ id: 20, name: '', setLevel: true, error: badErr }]]]),
      new Map(),
      true,
      deltaOnly,
      destIdentity,
    )).toThrow('Cannot write "IFC;BAD" as a STEP type name');

    expect(() => refuseUnwritableMembers(
      direct.view,
      1,
      regeneratedB,
      new Map([['B', [{ id: 21, name: 'Size', error: badErr }]]]),
      new Map(),
      true,
      deltaOnly,
      destIdentity,
    )).not.toThrow();

    expect(() => refuseUnwritableMembers(
      direct.view,
      1,
      regeneratedB,
      new Map([['B', [{ id: 21, name: '', error: badErr }]]]),
      new Map(),
      true,
      deltaOnly,
      destIdentity,
    )).not.toThrow();
  }

  // 2. End-to-end StepExporter checks in both full and deltaOnly modes (#15350: refused HasProperties preserves set + warns).
  const singleSetBad = await setup(extra);
  singleSetBad.view.setPositionalAttribute(20, 4, { typed: { type: 'IFC;BAD', value: 1 } });
  singleSetBad.view.deletePropertySet(1, 'B');
  singleSetBad.view.createPropertySet(1, 'B', [{ name: 'Size', value: 42, type: PropertyValueType.Real }]);
  const singleFull = new StepExporter(singleSetBad.store, singleSetBad.view).export({ schema: 'IFC4', applyMutations: true });
  const singleDelta = new StepExporter(singleSetBad.store, singleSetBad.view).export({ schema: 'IFC4', applyMutations: true, deltaOnly: true });
  expect(new TextDecoder().decode(singleFull.content)).toMatch(/IFCPROPERTYSINGLEVALUE\('Size',\$,IFCREAL\(42\.?0*\),\$\)/);
  expect(new TextDecoder().decode(singleDelta.content)).toMatch(/IFCPROPERTYSINGLEVALUE\('Size',\$,IFCREAL\(42\.?0*\),\$\)/);
  expect(singleFull.stats.warnings).toContain('entity #20: attribute HasProperties not written - expected a STEP reference list');
  expect(singleDelta.stats.warnings).toContain('entity #20: attribute HasProperties not written - expected a STEP reference list');

  const conflictingOwn = [
    "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(10.),#2);",
    "#21=IFCPROPERTYSET('1ownSetGlobalId0000001',$,'Pset_Own',$,(#20));",
    "#22=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000001',$,$,$,(#1),#21);",
    "#23=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('keep'),$);",
    "#24=IFCPROPERTYSET('1ownSetGlobalId0000002',$,'Pset_Own',$,(#23));",
    "#25=IFCRELDEFINESBYPROPERTIES('1ownRelGlobalId0000002',$,$,$,(#1),#24);",
  ].join('\n');
  for (const badSetId of [21, 24]) {
    const conflictBad = await setup(conflictingOwn);
    conflictBad.view.setPositionalAttribute(badSetId, 4, { typed: { type: 'IFC;BAD', value: 1 } });
    conflictBad.view.deletePropertySet(1, 'Pset_Own');
    conflictBad.view.createPropertySet(1, 'Pset_Own', [{ name: 'A', value: 42, type: PropertyValueType.Real }]);
    const conflictFull = new StepExporter(conflictBad.store, conflictBad.view).export({ schema: 'IFC4', applyMutations: true });
    const conflictDelta = new StepExporter(conflictBad.store, conflictBad.view).export({ schema: 'IFC4', applyMutations: true, deltaOnly: true });
    expect(new TextDecoder().decode(conflictFull.content)).toMatch(/IFCPROPERTYSINGLEVALUE\('A',\$,IFCREAL\(42\.?0*\),\$\)/);
    expect(new TextDecoder().decode(conflictDelta.content)).toMatch(/IFCPROPERTYSINGLEVALUE\('A',\$,IFCREAL\(42\.?0*\),\$\)/);
    expect(conflictFull.stats.warnings).toContain(`entity #${badSetId}: attribute HasProperties not written - expected a STEP reference list`);
    expect(conflictDelta.stats.warnings).toContain(`entity #${badSetId}: attribute HasProperties not written - expected a STEP reference list`);
  }

  // Member-level BAD (@2 or @0) on deleted-then-recreated set B succeeds in both full and deltaOnly without #2.
  for (const slot of [0, 2] as const) {
    const memberBad = await setup(extra);
    memberBad.view.setPositionalAttribute(21, slot, { typed: { type: 'IFC;BAD', value: 1 } });
    memberBad.view.deletePropertySet(1, 'B');
    memberBad.view.createPropertySet(1, 'B', [{ name: 'Size', value: 42, type: PropertyValueType.Real }]);
    const fullOut = memberBad.write();
    const deltaOut = writeDelta(memberBad.store, memberBad.view);
    expect(fullOut).toMatch(/IFCPROPERTYSINGLEVALUE\('Size',\$,IFCREAL\(42\.?0*\),\$\)/);
    expect(fullOut).not.toContain('#2)');
    expect(deltaOut).toMatch(/IFCPROPERTYSINGLEVALUE\('Size',\$,IFCREAL\(42\.?0*\),\$\)/);
    expect(deltaOut).not.toContain('#2)');
  }
});

it('disambiguates dead unwritable #9 from live same-named sibling #14 by sourceId on whole-set rename (#13362 Neon r11 R11-4b)', async () => {
  const duplicateWidthExtra = [
    "#9=IFCPROPERTYSINGLEVALUE('Width','Dead',IFCLENGTHMEASURE(35.),#3);",
    "#14=IFCPROPERTYSINGLEVALUE('Temp','Live',IFCLENGTHMEASURE(50.),#2);",
    "#12=IFCPROPERTYSINGLEVALUE('Height','Nominal',IFCLENGTHMEASURE(100.),#3);",
    "#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#9,#14,#12));",
    "#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);",
  ].join('\n');

  const { store, view, write } = await setup(duplicateWidthExtra);
  view.setOnDemandExtractor((id, v) => extractPropertiesOnDemand(store, id, v));
  view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  view.renameProperty([1], path('P', 'Width'), path('Q', 'Tmp'));
  view.deleteProperty(1, 'Q', 'Tmp');
  view.setAttribute(14, 'Name', 'Width');
  view.renameProperty([1], path('P'), path('R'));
  expect(view.getPropertyMutation(1, 'R', 'Width')?.renamedFrom?.sourceId).toBe(14);

  const out = write();
  expect(out).not.toMatch(/^#9=/m);
  expect(out).toContain("#14=IFCPROPERTYSINGLEVALUE('Width','Live',IFCLENGTHMEASURE(50.),#2);");
  expect(out).toContain("#12=IFCPROPERTYSINGLEVALUE('Height','Nominal',IFCLENGTHMEASURE(100.),#3);");
  expect(await parsedSetProps(out, 'R')).toEqual([
    { name: 'Width', value: 50 },
    { name: 'Height', value: 100 },
  ]);

  const delta = writeDelta(store, view);
  expect(delta).not.toMatch(/^#9=/m);
  expect(delta).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'R','Set P',(#14,#12));");

  // Editing R.Width still uses live #14's unit #2 (not dead #9's #3) and skips dead #9 cleanly.
  view.setProperty(1, 'R', 'Width', 60, PropertyValueType.Real);
  const editedOut = write();
  expect(editedOut).not.toMatch(/^#9=/m);
  expect(editedOut).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(60\.?0*\),#2\)/);
  expect(editedOut).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(60\.?0*\),#3\)/);
  expect(writeDelta(store, view)).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(60\.?0*\),#2\)/);

  // Control: unwritable edit on live #14 refuses full export when untouched, and refuses both full and deltaOnly when edited.
  const control = await setup(duplicateWidthExtra);
  control.view.setOnDemandExtractor((id, v) => extractPropertiesOnDemand(control.store, id, v));
  control.view.renameProperty([1], path('P', 'Width'), path('Q', 'Tmp'));
  control.view.deleteProperty(1, 'Q', 'Tmp');
  control.view.setAttribute(14, 'Name', 'Width');
  control.view.setPositionalAttribute(14, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  control.view.renameProperty([1], path('P'), path('R'));
  expect(control.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  control.view.setProperty(1, 'R', 'Width', 60, PropertyValueType.Real);
  expect(control.write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(control.store, control.view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');
});

it('requires renamedDestinations guard in collection so phantom unmodified sourceMembers do not bypass deltaOnly refusal (#13362 Neon r11 R11-4c)', async () => {
  const { store, view, write } = await setup(pSetExtra);
  view.setPositionalAttribute(9, 2, { typed: { type: 'IFC;BAD', value: 1 } });
  view.renameProperty([1], path('P'), path('R'));
  view.renameProperty([1], path('R', 'Width'), path('R', 'NewWidth'));
  view.setProperty(1, 'R', 'NewWidth', 40, PropertyValueType.Real);

  expect(write).toThrow('Cannot write "IFC;BAD" as a STEP type name');
  expect(() => writeDelta(store, view)).toThrow('Cannot write "IFC;BAD" as a STEP type name');
});

const r12UnitTheftExtra = [
  "#9=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(35.),#2);",
  "#12=IFCPROPERTYSINGLEVALUE('Height','Nominal',IFCLENGTHMEASURE(100.),#3);",
  "#14=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(30.),#3);",
].join('\n');

const r12GeneratorContext = (store: IfcDataStore, view: MutablePropertyView, entityExtractor: EntityExtractor | null = null): PropertySetContext => {
  let nextId = 100;
  return {
    dataStore: store,
    entityExtractor,
    mutationView: view,
    isReadableSourceRef: createSourceRefReader(store.source),
    allocateExpressId: () => nextId++,
    ownerHistory: { fallbackRef: null, byEntity: new Map() },
    applySourceLineMutations: (_id, text, type) => ({ text, type, attributed: false, retyped: false, positional: false, unreadable: false }),
  };
};

it('does not let pass-through DELETE populate metadata or shift unit/member occurrence counters (#13362 Neon r12 R12-1)', async () => {
  // 1. End-to-end repro (created unitless Width before reused #14, and reversed order #14 before created unitless Width).
  for (const order of ['created-first', 'reused-first'] as const) {
    const { store, view, write } = await setup(r12UnitTheftExtra);
    new StoreEditor(store, view);
    view.setOnDemandExtractor((id, v) => extractPropertiesOnDemand(store, id, v));
    const psetP = view.createEntity('IfcPropertySet', ['1ddddddddddddddddddddd', null, 'P', 'Set P', ['#9', '#12']]).expressId;
    view.createEntity('IfcRelDefinesByProperties', ['1eeeeeeeeeeeeeeeeeeeee', null, null, null, ['#1'], `#${psetP}`]);
    view.renameProperty([1], path('P', 'Width'), path('Q', 'OldWidth'));
    const createdWidth = view.createEntity('IfcPropertySingleValue', ['Width', null, { typed: { type: 'IFCREAL', value: 20 } }, null]).expressId;
    const refs = order === 'created-first'
      ? ['#9', `#${createdWidth}`, '#14']
      : ['#9', '#14', `#${createdWidth}`];
    view.setPositionalAttribute(psetP, 4, refs);

    const out = write();
    const delta = writeDelta(store, view);
    for (const [mode, step] of [['full', out], ['delta', delta]] as const) {
      expect(step, `${order} (${mode}) created unitless`).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCREAL\(20\.?0*\),\$\);/);
      expect(step, `${order} (${mode}) no unit theft`).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCREAL\(20\.?0*\),#3\)/);
      expect(step, `${order} (${mode}) no flattened #14`).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(30\.?0*\),\$\)/);
      expect(step, `${order} (${mode}) P references #14`).toMatch(/IFCPROPERTYSET\([^;]*'P',[^;]*\([^)]*#14[^)]*\)\);/);
      expect(step, `${order} (${mode}) Q.OldWidth keeps #2`).toMatch(/IFCPROPERTYSINGLEVALUE\('OldWidth',\$,IFCLENGTHMEASURE\(35\.?0*\),#2\);/);
    }
    expect(out, `${order} (full) preserves #14`).toContain("#14=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(30.),#3);");
  }

  // 2. Direct unit checks for editedSourceMemberUnits, editedSourceEnumerations, and generatePropertySetEntities.
  const { store, view } = await setup(r12UnitTheftExtra);
  const extractor = new EntityExtractor(store.source);
  const width14Record = extractor.extractEntity(store.entityIndex.byId.get(14)!)!;
  const enum6Record = extractor.extractEntity(store.entityIndex.byId.get(6)!)!;
  const passThroughDeleteView = new Proxy(view, {
    get(target, key) {
      if (key === 'getPropertyMutation') {
        return () => ({ operation: 'DELETE' as const, renameRemoval: 'member' as const, removedId: 99 });
      }
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  const directUnits = editedSourceMemberUnits(passThroughDeleteView, 1, 'P', [
    { id: 14, name: 'Width', record: width14Record },
  ]);
  expect(directUnits.size).toBe(0);

  const directEnums = editedSourceEnumerations(
    r12GeneratorContext(store, passThroughDeleteView, extractor),
    passThroughDeleteView,
    1,
    'A',
    [{ id: 6, name: 'Status', record: enum6Record }],
  );
  expect(directEnums.size).toBe(0);

  const effective = getEffectiveEntityIndex(store, view, true);
  const canRef = (id: number) => id === 14 || id === 3;
  const fresh = () => '0000000000000000000000';

  const nullFirstOut = generatePropertySetEntities(
    r12GeneratorContext(store, view),
    1,
    [{
      name: 'P',
      globalId: '',
      properties: [
        { name: 'Width', value: 20, type: PropertyValueType.Real },
        { name: 'Width', value: 30, type: PropertyValueType.Real, dataType: 'IfcLengthMeasure' },
      ],
    }],
    () => true,
    effective,
    undefined,
    fresh,
    new Map([['P', new Map([['Width', [null, { id: 14, name: 'Width' }]]])]]),
    canRef,
    new Map([['P', new Map([['Width', [null, 3]]])]]),
  ).lines.join('\n');
  expect(nullFirstOut).toContain("IFCPROPERTYSINGLEVALUE('Width',$,IFCREAL(20.),$);");
  expect(nullFirstOut).not.toContain('#3)');
  expect(nullFirstOut).toMatch(/IFCPROPERTYSET\([^;]*'P',[^;]*\(#\d+,#14\)\);/);

  const reusedFirstOut = generatePropertySetEntities(
    r12GeneratorContext(store, view),
    1,
    [{
      name: 'P',
      globalId: '',
      properties: [
        { name: 'Width', value: 30, type: PropertyValueType.Real, dataType: 'IfcLengthMeasure' },
        { name: 'Width', value: 20, type: PropertyValueType.Real },
      ],
    }],
    () => true,
    effective,
    undefined,
    fresh,
    new Map([['P', new Map([['Width', [{ id: 14, name: 'Width' }, null]]])]]),
    canRef,
    new Map([['P', new Map([['Width', [null, 3]]])]]),
  ).lines.join('\n');
  expect(reusedFirstOut).toMatch(/IFCPROPERTYSET\([^;]*'P',[^;]*\(#14,#\d+\)\);/);
  expect(reusedFirstOut).toContain("IFCPROPERTYSINGLEVALUE('Width',$,IFCREAL(20.),#3);");
});

const r12IdlessConflictExtra = (otherLine: string) => [
  "#9=IFCPROPERTYSINGLEVALUE('Width','Nominal',IFCLENGTHMEASURE(35.),#3);",
  "#12=IFCPROPERTYSINGLEVALUE('Height','Nominal',IFCLENGTHMEASURE(100.),#3);",
  "#13=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);",
  "#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'P','Set P',(#9,#12,#13));",
  "#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);",
  otherLine,
  "#21=IFCPROPERTYSET('1qsetGlobalId000000001',$,'Q',$,(#20));",
  "#22=IFCRELDEFINESBYPROPERTIES('1qrelGlobalId000000001',$,$,$,(#1),#21);",
  "#23=IFCPROPERTYSINGLEVALUE('Extra',$,IFCLABEL('keep'),$);",
  "#24=IFCPROPERTYSET('1qsetGlobalId000000002',$,'Q_Other',$,(#23));",
  "#25=IFCRELDEFINESBYPROPERTIES('1qrelGlobalId000000002',$,$,$,(#1),#24);",
].join('\n');

const stripExpressId = <T extends object>(prop: T): T => {
  const copy = { ...prop };
  Reflect.deleteProperty(copy, 'expressId');
  return copy;
};

const setupIdlessConflict = async (otherLine: string) => {
  const ctx = await setup(r12IdlessConflictExtra(otherLine));
  ctx.view.setOnDemandExtractor(id => extractPropertiesOnDemand(ctx.store, id).map(s => ({
    ...s,
    properties: s.properties.map(stripExpressId),
  })));
  return ctx;
};

it('ADV-2a: does not donate dead #9 unit #3 to conflicting renamed-in Q.Other with id-less file extractor (#13362 Neon r12 R12-2)', async () => {
  const { store, view, write } = await setupIdlessConflict("#20=IFCPROPERTYSINGLEVALUE('Other',$,IFCLENGTHMEASURE(50.),$);");
  view.renameProperty([1], path('P'), path('R'));
  view.deleteProperty(1, 'R', 'Width');
  view.renameProperty([1], path('Q', 'Other'), path('R', 'Width'));
  view.setAttribute(24, 'Name', 'Q');

  for (const step of [write(), writeDelta(store, view)]) {
    expect(step).not.toMatch(/^#9=/m);
    expect(step).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(50\.?0*\),\$\);/);
    expect(step).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,[^;]*,#3\)/);
  }

  // Sibling edit creates non-empty renames.edits while R.Width is also edited: #9 must still donate nothing and #12 keeps #3.
  view.setProperty(1, 'R', 'Width', 60, PropertyValueType.Real);
  view.setProperty(1, 'R', 'Height', 200, PropertyValueType.Real);
  for (const step of [write(), writeDelta(store, view)]) {
    expect(step).not.toMatch(/^#9=/m);
    expect(step).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(60\.?0*\),\$\);/);
    expect(step).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,[^;]*,#3\)/);
    expect(step).toMatch(/IFCPROPERTYSINGLEVALUE\('Height',\$,IFCLENGTHMEASURE\(200\.?0*\),#3\);/);
  }

  // Control: non-conflicting id-less cross-set edited move still retains #3.
  const control = await setup();
  control.view.setOnDemandExtractor(id => extractPropertiesOnDemand(control.store, id).map(s => ({
    ...s,
    properties: s.properties.map(stripExpressId),
  })));
  control.view.renameProperty([1], path('A', 'Width'), path('B', 'Size'));
  control.view.setProperty(1, 'B', 'Size', 40, PropertyValueType.Real);
  for (const step of [control.write(), writeDelta(control.store, control.view)]) {
    expect(step).toMatch(/IFCPROPERTYSINGLEVALUE\('Size',\$,IFCLENGTHMEASURE\(40\.?0*\),#3\);/);
  }
});

it('ADV-2a-enum: does not donate dead #13 enumeration #5 to conflicting renamed-in Q.Other with id-less file extractor (#13362 Neon r12 R12-2)', async () => {
  const { store, view, write } = await setupIdlessConflict("#20=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('EXISTING'),$);");
  view.renameProperty([1], path('P'), path('R'));
  view.deleteProperty(1, 'R', 'Status');
  view.renameProperty([1], path('Q', 'Other'), path('R', 'Status'));
  view.setAttribute(24, 'Name', 'Q');

  const full = write();
  const delta = writeDelta(store, view);
  for (const step of [full, delta]) {
    expect(step).not.toMatch(/^#13=/m);
    expect(step).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('EXISTING'),$);");
  }
  expect(delta).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
  const { store: parsed1 } = await setup('', full);
  const rStatus1 = extractPropertiesOnDemand(parsed1, 1).find(s => s.name === 'R')?.properties.find(p => p.name === 'Status');
  expect(rStatus1).toEqual(expect.objectContaining({ name: 'Status', value: 'EXISTING' }));
  expect(rStatus1?.structure).toBeUndefined();

  view.setProperty(1, 'R', 'Status', 'NEW');
  const fullEdited = write();
  const deltaEdited = writeDelta(store, view);
  for (const step of [fullEdited, deltaEdited]) {
    expect(step).not.toMatch(/^#13=/m);
    expect(step).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('NEW'),$);");
  }
  expect(deltaEdited).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
  const { store: parsed2 } = await setup('', fullEdited);
  const rStatus2 = extractPropertiesOnDemand(parsed2, 1).find(s => s.name === 'R')?.properties.find(p => p.name === 'Status');
  expect(rStatus2).toEqual(expect.objectContaining({ name: 'Status', value: 'NEW' }));
  expect(rStatus2?.structure).toBeUndefined();
});

it('ADV-2b: keeps slot-3 BAD dead #9 skipped coherently with donating nothing on conflicting Q.Other (#13362 Neon r12 R12-2)', async () => {
  const { store, view, write } = await setupIdlessConflict("#20=IFCPROPERTYSINGLEVALUE('Other',$,IFCLENGTHMEASURE(50.),$);");
  view.setPositionalAttribute(9, 3, { typed: { type: 'IFC;BAD', value: 1 } });
  view.renameProperty([1], path('P'), path('R'));
  view.deleteProperty(1, 'R', 'Width');
  view.renameProperty([1], path('Q', 'Other'), path('R', 'Width'));
  view.setAttribute(24, 'Name', 'Q');

  for (const step of [write(), writeDelta(store, view)]) {
    expect(step).not.toMatch(/^#9=/m);
    expect(step).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(50\.?0*\),\$\);/);
    expect(step).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,[^;]*,#3\)/);
  }

  view.setProperty(1, 'R', 'Width', 60, PropertyValueType.Real);
  for (const step of [write(), writeDelta(store, view)]) {
    expect(step).not.toMatch(/^#9=/m);
    expect(step).toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(60\.?0*\),\$\);/);
    expect(step).not.toMatch(/IFCPROPERTYSINGLEVALUE\('Width',\$,[^;]*,#3\)/);
  }
});

it('ADV-2b-enum: keeps slot-3 and slot-2 BAD dead #13 skipped coherently with donating nothing on conflicting Q.Other (#13362 Neon r12 R12-2)', async () => {
  for (const slot of [3, 2] as const) {
    const { store, view, write } = await setupIdlessConflict("#20=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('EXISTING'),$);");
    view.setPositionalAttribute(13, slot, { typed: { type: 'IFC;BAD', value: 1 } });
    view.renameProperty([1], path('P'), path('R'));
    view.deleteProperty(1, 'R', 'Status');
    view.renameProperty([1], path('Q', 'Other'), path('R', 'Status'));
    view.setAttribute(24, 'Name', 'Q');

    const full = write();
    const delta = writeDelta(store, view);
    for (const step of [full, delta]) {
      expect(step, `slot ${slot}`).not.toMatch(/^#13=/m);
      expect(step, `slot ${slot}`).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('EXISTING'),$);");
    }
    expect(delta, `slot ${slot}`).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);

    view.setProperty(1, 'R', 'Status', 'NEW');
    const fullEdited = write();
    const deltaEdited = writeDelta(store, view);
    for (const step of [fullEdited, deltaEdited]) {
      expect(step, `slot ${slot} edited`).not.toMatch(/^#13=/m);
      expect(step, `slot ${slot} edited`).toContain("IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('NEW'),$);");
    }
    expect(deltaEdited, `slot ${slot} edited`).not.toMatch(/IFCPROPERTYENUMERATEDVALUE\('Status'/);
  }
});

it('preserves member on refused slot-0 Name edit during set rename (#13362 Neon r12 N2, #15350)', async () => {
  // 1. #9 slot-0 Name refused + deleteProperty(P.Width) + P -> R (file-only extractor).
  const deletedFirst = await setup(pSetExtra);
  deletedFirst.view.setPositionalAttribute(9, 0, { typed: { type: 'IFC;BAD', value: 1 } });
  deletedFirst.view.deleteProperty(1, 'P', 'Width');
  deletedFirst.view.renameProperty([1], path('P'), path('R'));
  expect(deletedFirst.write()).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'R','Set P',(#12));");
  expect(writeDelta(deletedFirst.store, deletedFirst.view)).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'R','Set P',(#12));");

  // 2. #9 slot-0 Name refused + P -> R under live extractor (where #9 is omitted from extracted properties before rename).
  const liveRenamed = await setup(pSetExtra);
  liveRenamed.view.setOnDemandExtractor((id, v) => extractPropertiesOnDemand(liveRenamed.store, id, v));
  liveRenamed.view.setPositionalAttribute(9, 0, { typed: { type: 'IFC;BAD', value: 1 } });
  liveRenamed.view.renameProperty([1], path('P'), path('R'));
  expect(liveRenamed.write()).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'R','Set P',(#12));");
  expect(writeDelta(liveRenamed.store, liveRenamed.view)).toContain("IFCPROPERTYSET('0ddddddddddddddddddddd',$,'R','Set P',(#12));");
});

it('exports effective property and set renames when a restored overlay has an empty journal (#13362 CodeRabbit PRRT_kwDOQ3UF-87DpItV)', async () => {
  const HASH = 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const single = fixture.replace("#6=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5);\n", '').replace('(#4,#6)', '(#4)');

  // 1. Member rename A.Mid -> B.Size with empty journal.
  const { store, view, writeView } = await setup('', single);
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, view));
  view.setAttribute(4, 'Name', 'Mid');
  view.renameProperty([1], path('A', 'Mid'), path('B', 'Size'));
  const dto = JSON.parse(snapshotOverlay(view, { sourceContentHash: HASH })) as { journal: unknown[] };
  dto.journal = [];

  const restored = new MutablePropertyView(null, 'wall');
  restoreOverlay(restored, JSON.stringify(dto), { sourceContentHash: HASH });
  restored.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id, restored));
  expect(restored.getMutations()).toEqual([]);
  expect(restored.getForEntity(1).map(s => ({ name: s.name, props: s.properties.map(p => p.name) }))).toEqual([
    { name: 'B', props: ['Size'] },
  ]);

  const out = writeView(restored);
  expect(out).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect(out).not.toContain("'Mid'");
  const { store: parsed } = await setup('', out);
  const reparsedSets = extractPropertiesOnDemand(parsed, 1);
  expect(reparsedSets.find(s => s.name === 'A')).toBeUndefined();
  expect(reparsedSets.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Size', value: 35 }]);

  // 2. Whole-set rename A -> B with empty journal.
  const whole = await setup('', single);
  whole.view.renameProperty([1], path('A'), path('B'));
  const wholeDto = JSON.parse(snapshotOverlay(whole.view, { sourceContentHash: HASH })) as { journal: unknown[] };
  wholeDto.journal = [];
  const wholeRestored = new MutablePropertyView(null, 'wall');
  restoreOverlay(wholeRestored, JSON.stringify(wholeDto), { sourceContentHash: HASH });
  wholeRestored.setOnDemandExtractor(id => extractPropertiesOnDemand(whole.store, id, wholeRestored));
  const wholeOut = whole.writeView(wholeRestored);
  expect(wholeOut).toContain("IFCPROPERTYSET('0bbbbbbbbbbbbbbbbbbbbb',$,'B','Original description'");
  expect(wholeOut).not.toContain("'A'");

  // 3. Move A.Width -> B.Size where B already had a deleted Size=35 (no-op value diff) with empty journal.
  const sameVal = await setup(`#9=IFCPROPERTYSINGLEVALUE('Size',$,IFCREAL(35.),$);
#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B',$,(#9));
#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);`, single);
  sameVal.view.deleteProperty(1, 'B', 'Size');
  sameVal.view.renameProperty([1], path('A', 'Width'), path('B', 'Size'));
  const sameValDto = JSON.parse(snapshotOverlay(sameVal.view, { sourceContentHash: HASH })) as { journal: unknown[] };
  sameValDto.journal = [];
  const sameValRestored = new MutablePropertyView(null, 'wall');
  restoreOverlay(sameValRestored, JSON.stringify(sameValDto), { sourceContentHash: HASH });
  sameValRestored.setOnDemandExtractor(id => extractPropertiesOnDemand(sameVal.store, id, sameValRestored));
  const sameValOut = sameVal.writeView(sameValRestored);
  expect(sameValOut).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
  expect(sameValOut).not.toMatch(/^#4=/m);

  // 4. Partial view without getEffectiveChanges still uses the journal path cleanly.
  const journalOnly = await setup('', single);
  journalOnly.view.renameProperty([1], path('A', 'Width'), path('B', 'Size'));
  const partialView = new Proxy(journalOnly.view, {
    get(target, prop) {
      if (prop === 'getEffectiveChanges') return undefined;
      const val = Reflect.get(target, prop, target);
      return typeof val === 'function' ? val.bind(target) : val;
    },
  });
  expect(journalOnly.writeView(partialView)).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");
});

it('recovers moved structured property source records when a second native set shares the source name (#13362 CodeRabbit PRRT_kwDOQ3UF-87DpIta)', async () => {
  // 1. Move P.Status (enum #6 -> #5) and P.Width (measure #4 -> #3) to Q, then make #10 share name P (including its own Status #12).
  const conflictingExtra = `#9=IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('other'),$);
#12=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('EXISTING')),#5);
#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'Other',$,(#9,#12));
#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);`;
  const baseSource = fixture.replace("'A','Original description'", "'P','Original description'");

  const unedited = await setup(conflictingExtra, baseSource);
  unedited.view.renameProperty([1], path('P', 'Status'), path('Q', 'Status'));
  unedited.view.renameProperty([1], path('P', 'Width'), path('Q', 'Size'));
  unedited.view.setAttribute(10, 'Name', 'P');
  const uneditedOut = unedited.write();
  expect(uneditedOut).toContain("IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('NEW')),#5)");
  expect(uneditedOut).toContain("IFCPROPERTYSINGLEVALUE('Size','Nominal',IFCLENGTHMEASURE(35.),#3)");

  // 2. Same scenario with value edits on both moved properties: enumeration #5 and unit #3 stay intact.
  const edited = await setup(conflictingExtra, baseSource);
  edited.view.renameProperty([1], path('P', 'Status'), path('Q', 'Status'));
  edited.view.renameProperty([1], path('P', 'Width'), path('Q', 'Size'));
  edited.view.setProperty(1, 'Q', 'Status', 'EXISTING');
  edited.view.setProperty(1, 'Q', 'Size', 40, PropertyValueType.Real);
  edited.view.setAttribute(10, 'Name', 'P');
  const editedOut = edited.write();
  expect(editedOut).toContain("IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('EXISTING')),#5)");
  expect(editedOut).toMatch(/IFCPROPERTYSINGLEVALUE\('Size',\$,IFCLENGTHMEASURE\(40\.?0*\),#3\)/);

  // 3. Id-less extractor with duplicate Status across two native P sets cannot identify which P.Status owns Q.Status and refuses cleanly.
  const idless = await setup(conflictingExtra, baseSource);
  idless.view.setOnDemandExtractor(id => extractPropertiesOnDemand(idless.store, id).map(s => ({
    ...s,
    properties: s.properties.map(stripExpressId),
  })));
  idless.view.renameProperty([1], path('P', 'Status'), path('Q', 'Status'));
  idless.view.setAttribute(10, 'Name', 'P');
  expect(idless.write).toThrow(/Cannot recover source record for "Q\.Status"/);
});

it('omits plain-deleted base property on export after moving another property through its slot (#13362 code review r15 finding 1)', async () => {
  const extraB = `#9=IFCPROPERTYSINGLEVALUE('Size',$,IFCLABEL('deletedSize'),$);
#12=IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('keepCode'),$);
#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'B',$,(#9,#12));
#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);`;

  // Variant A: cross-set move A.Width -> B.Size (over plain delete) -> C.Dim.
  const cross = await setup(extraB);
  cross.view.deleteProperty(1, 'B', 'Size');
  cross.view.renameProperty([1], path('A', 'Width'), path('B', 'Size'));
  cross.view.renameProperty([1], path('B', 'Size'), path('C', 'Dim'));
  const crossOut = cross.write();
  expect(crossOut).not.toContain("'deletedSize'");
  expect(crossOut).not.toContain("'Size'");
  expect(crossOut).toContain("IFCPROPERTYSINGLEVALUE('Dim','Nominal',IFCLENGTHMEASURE(35.),#3)");
  const { store: parsedCross } = await setup('', crossOut);
  const crossSets = extractPropertiesOnDemand(parsedCross, 1);
  expect(crossSets.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Code', value: 'keepCode' }]);
  expect(crossSets.find(s => s.name === 'C')?.properties).toMatchObject([{ name: 'Dim', value: 35 }]);

  // Variant B: in-session property N.Temp -> B.Size (over plain delete) -> C.Dim.
  const inSession = await setup(extraB);
  inSession.view.setProperty(1, 'N', 'Temp', 'inSession');
  inSession.view.deleteProperty(1, 'B', 'Size');
  inSession.view.renameProperty([1], path('N', 'Temp'), path('B', 'Size'));
  inSession.view.renameProperty([1], path('B', 'Size'), path('C', 'Dim'));
  const inSessionOut = inSession.write();
  expect(inSessionOut).not.toContain("'deletedSize'");
  expect(inSessionOut).not.toContain("'Size'");
  const { store: parsedInSession } = await setup('', inSessionOut);
  const inSessionSets = extractPropertiesOnDemand(parsedInSession, 1);
  expect(inSessionSets.find(s => s.name === 'B')?.properties).toMatchObject([{ name: 'Code', value: 'keepCode' }]);
  expect(inSessionSets.find(s => s.name === 'C')?.properties).toMatchObject([{ name: 'Dim', value: 'inSession' }]);

  // Variant C: cross-set move A.Width -> B.Size (over plain delete), then same-set B.Size -> B.Dim.
  const sameSet = await setup(extraB);
  sameSet.view.deleteProperty(1, 'B', 'Size');
  sameSet.view.renameProperty([1], path('A', 'Width'), path('B', 'Size'));
  sameSet.view.renameProperty([1], path('B', 'Size'), path('B', 'Dim'));
  const sameSetOut = sameSet.write();
  expect(sameSetOut).not.toContain("'deletedSize'");
  expect(sameSetOut).not.toContain("'Size'");
  expect(sameSetOut).toContain("IFCPROPERTYSINGLEVALUE('Dim','Nominal',IFCLENGTHMEASURE(35.),#3)");
  const { store: parsedSame } = await setup('', sameSetOut);
  const sameSets = extractPropertiesOnDemand(parsedSame, 1);
  expect(sameSets.find(s => s.name === 'B')?.properties).toMatchObject([
    { name: 'Code', value: 'keepCode' },
    { name: 'Dim', value: 35 },
  ]);
});

it('refuses id-less moved property recovery when two or three native sets share the source name in full and deltaOnly export (#13362 code review r15 finding 2)', async () => {
  const baseSource = fixture.replace("'A','Original description'", "'P','Original description'");
  const twoSetExtra = `#9=IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('other2'),$);
#12=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('EXISTING')),#5);
#10=IFCPROPERTYSET('0ddddddddddddddddddddd',$,'Other2',$,(#9,#12));
#11=IFCRELDEFINESBYPROPERTIES('0eeeeeeeeeeeeeeeeeeeee',$,$,$,(#1),#10);`;
  const threeSetExtra = `${twoSetExtra}
#13=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('other3'),$);
#15=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('EXISTING')),#5);
#14=IFCPROPERTYSET('0fffffffffffffffffffff',$,'Other3',$,(#13,#15));
#16=IFCRELDEFINESBYPROPERTIES('0ggggggggggggggggggggg',$,$,$,(#1),#14);`;

  for (const [extra, renameSetIds] of [
    [threeSetExtra, [10, 14]],
    [twoSetExtra, [10]],
  ] as const) {
    const ctx = await setup(extra, baseSource);
    ctx.view.setOnDemandExtractor(id => extractPropertiesOnDemand(ctx.store, id).map(s => ({
      ...s,
      properties: s.properties.map(stripExpressId),
    })));
    ctx.view.renameProperty([1], path('P', 'Status'), path('Q', 'Status'));
    for (const setId of renameSetIds) ctx.view.setAttribute(setId, 'Name', 'P');
    expect(ctx.write).toThrow(/Cannot recover source record for "Q\.Status"/);
    expect(() => writeDelta(ctx.store, ctx.view)).toThrow(/Cannot recover source record for "Q\.Status"/);
  }
});
