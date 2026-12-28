/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14665: IFC2X3 names one property set per `IfcRelDefinesByProperties` and
 * lets at most one relation name a set (`PropertyDefinitionOf SET [0:1]`). A
 * merge that converts a relation over several sets, from IFC4 or IFC4X3, writes
 * one relation per set, whichever way the list is spelled, and settles unified
 * sets shared across models. `convertStepLine` alone wrote `$` for the typed
 * list (every element lost its sets) and copied the bare one as a list IFC2X3
 * does not take.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, deterministicGlobalId } from '@ifc-lite/parser';
import { MergedExporter, type MergeModelInput } from './merged-exporter.js';

type Schema = 'IFC4' | 'IFC4X3';
const guid = (tag: string, n: number): string => `1${tag.repeat(18)}${String(n).padStart(3, '0')}`;

/** Two walls #1, #2, the sets #12 and #22, the quantity set #32, and the relation #40 over the walls. */
const linesWith = (tag: string, s12: string, s22: string, definition: string): string[] => [
  `#1=IFCWALL('${guid(tag, 1)}',#9,'Wall 1',$,$,$,$,$,$);`,
  `#2=IFCWALL('${guid(tag, 2)}',#9,'Wall 2',$,$,$,$,$,$);`,
  "#5=IFCPERSON($,'Doe','Jane',$,$,$,$,$);", "#6=IFCORGANIZATION($,'Org',$,$,$);", '#7=IFCPERSONANDORGANIZATION(#5,#6,$);',
  "#8=IFCAPPLICATION(#6,'1.0','Tool','Tool');", '#9=IFCOWNERHISTORY(#7,#8,$,.ADDED.,$,$,$,1714557600);',
  "#10=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI60'),$);", `#12=IFCPROPERTYSET('${s12}',#9,'Pset_A',$,(#10));`,
  "#20=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('o'),$);", `#22=IFCPROPERTYSET('${s22}',#9,'Pset_B',$,(#20));`,
  "#30=IFCQUANTITYLENGTH('Length',$,$,5.,$);", `#32=IFCELEMENTQUANTITY('${guid(tag, 32)}',#9,'Qto_C',$,$,(#30));`,
  `#40=IFCRELDEFINESBYPROPERTIES('${guid(tag, 40)}',#9,'defs',$,(#1,#2),${definition});`,
  '#51=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#52=IFCUNITASSIGNMENT((#51));', `#53=IFCPROJECT('${guid(tag, 53)}',#9,'P',$,$,$,$,$,#52);`,
];

async function modelWith(id: string, schema: Schema | 'IFC2X3', tag: string, s12: string, s22: string, definition: string, override = false, quantityNumber = false, lost: readonly number[] = [], extra: readonly string[] = []): Promise<MergeModelInput> {
  const lines = linesWith(tag, s12, s22, definition);
  if (override) {
    lines[0] = `#1=IFCDOOR('${guid(tag, 1)}',#9,'Door',$,$,$,$,$,$,$);`;
    lines.push("#21=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('override'),$);");
    lines[lines.findIndex(l => l.startsWith('#40='))] =
      `#40=IFCRELOVERRIDESPROPERTIES('${guid(tag, 40)}',#9,'override',$,(#1),#22,(#21));`;
  }
  if (quantityNumber) lines[lines.findIndex(l => l.startsWith('#30='))] = "#30=IFCQUANTITYNUMBER('Count',$,$,5.,$);";
  if (lost.length > 0) {
    // The owner history #19 names the quantity #30 as its user, so a merge that omits #30 omits #19 and the `lost`
    // records that name it. No valid file does this; it is the short way to omit an element or a relation.
    for (const id of lost) {
      const at = lines.findIndex(l => l.startsWith(`#${id}=`));
      lines[at] = lines[at].replace(',#9,', ',#19,');
    }
    lines.push('#19=IFCOWNERHISTORY(#30,#8,$,.ADDED.,$,$,$,1714557600);');
  }
  lines.push(...extra);
  const text = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');", `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');
  const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
  return { id, name: id, dataStore };
}

const model = (id: string, schema: Schema, tag: string, definition: string): Promise<MergeModelInput> =>
  modelWith(id, schema, tag, guid(tag, 12), guid(tag, 22), definition);

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const merge = (models: MergeModelInput[], target: 'IFC2X3' | 'IFC4X3' = 'IFC2X3'): string =>
  decode(new MergedExporter(models).export({ schema: target }).content);

interface Written { guid: string; related: number[]; set: string }
const relations = (text: string): Written[] =>
  [...text.matchAll(/^#\d+=IFCRELDEFINESBYPROPERTIES\('([^']*)',[^,]*,[^,]*,[^,]*,\(([^)]*)\),(.*)\);$/gm)].map(m => ({
    guid: m[1], related: m[2].split(',').map(ref => Number(ref.slice(1))), set: m[3],
  }));

/** The express id of the record whose GlobalId is `globalId`. */
function idOf(text: string, globalId: string): number {
  const line = text.split('\n').find(l => l.includes(`('${globalId}'`));
  expect(line, `${globalId} is in the output`).toBeDefined();
  return Number(/^#(\d+)=/.exec(line!)![1]);
}

/** Every relation names one plain `#id` set, each set is named once (`SET [0:1]`), and GlobalIds are unique. */
function expectValidIfc2x3Relations(text: string): void {
  expect(text).not.toContain('IFCPROPERTYSETDEFINITIONSET');
  const all = relations(text);
  expect(new Set(all.map(rel => rel.guid)).size, 'GlobalIds are unique').toBe(all.length);
  expect(new Set(all.map(rel => rel.set)).size, 'each set is named by one relation (SET [0:1])').toBe(all.length);
  for (const { related, set } of all) {
    expect(set).toMatch(/^#\d+$/);
    expect(new Set(related).size, `each element listed once for ${set}`).toBe(related.length);
  }
  const written = new Set([...text.matchAll(/^#(\d+)=/gm)].map(m => Number(m[1])));
  const body = text.split('\n').filter(l => l.startsWith('#')).map(l => l.slice(l.indexOf('=') + 1)).join('\n');
  const named = [...body.replace(/'(?:[^']|'')*'/g, '').matchAll(/#(\d+)/g)].map(m => Number(m[1]));
  expect(named.filter(id => !written.has(id)), 'no dangling references').toEqual([]);
}

/**
 * The output names each of `sets` (by the GlobalId of the set) in a relation of its own over `walls`: the first
 * on the relation `original`, which keeps its GlobalId, and each other on one whose GlobalId is the one every
 * writer derives. No relation names a list, and every GlobalId of a relation is its own.
 */
function expectSplit(text: string, original: string, walls: [string, string], sets: string[]): void {
  expectValidIfc2x3Relations(text);
  const wallIds = walls.map(wall => idOf(text, wall));
  const written = relations(text).filter(rel => rel.related.join() === wallIds.join());
  const setIds = sets.map(set => idOf(text, set));
  expect(written.map(rel => rel.set), 'one relation per set').toEqual(setIds.map(id => `#${id}`));
  expect(written[0].guid).toBe(original);
  written.slice(1).forEach((rel, i) => {
    expect(rel).toEqual({
      guid: deterministicGlobalId(`rel-split|${original}|${wallIds.join()}|${setIds[i + 1]}`),
      related: wallIds,
      set: `#${setIds[i + 1]}`,
    });
  });
}

describe.each(['IFC4', 'IFC4X3'] as const)('#14665 an %s merge written as IFC2X3', schema => {
  const g = (n: number): string => guid('A', n);
  const walls: [string, string] = [guid('A', 1), guid('A', 2)];

  it.each([
    ['typed', 'IFCPROPERTYSETDEFINITIONSET((#12,#22))'],
    ['bare', '(#12,#22)'],
  ])('a %s list of two sets becomes one relation per set', async (_spelling, definition) => {
    const result = new MergedExporter([await model('a', schema, 'A', definition)]).export({ schema: 'IFC2X3' });
    const text = decode(result.content);
    expectSplit(text, g(40), walls, [g(12), g(22)]);
    expect(relations(text)).toHaveLength(2);
    expect(result.stats.warnings.some(w => w.includes('RelatingPropertyDefinition'))).toBe(false);
    expect(result.stats.totalEntityCount).toBe(text.split('\n').filter(l => l.startsWith('#')).length);
  });

  it.each([
    ['typed', 'IFCPROPERTYSETDEFINITIONSET((#32,#12,#22))'],
    ['bare', '(#32,#12,#22)'],
  ])('a %s list of a quantity set and two property sets keeps the order the relation names them in', async (_spelling, definition) => {
    expectSplit(merge([await model('a', schema, 'A', definition)]), g(40), walls, [g(32), g(12), g(22)]);
  });

  it.each(['(#12)', 'IFCPROPERTYSETDEFINITIONSET((#12))'])('a list of one set, %s, is a plain reference', async definition => {
    const text = merge([await model('a', schema, 'A', definition)]);
    expectSplit(text, g(40), walls, [g(12)]);
    expect(relations(text)).toHaveLength(1);
  });

  it('the relations of both models of a merge are split, and none takes the GlobalId of another', async () => {
    const other: Schema = schema === 'IFC4' ? 'IFC4X3' : 'IFC4';
    const text = merge([await model('a', schema, 'A', 'IFCPROPERTYSETDEFINITIONSET((#12,#22))'), await model('b', other, 'B', '(#32,#12)')]);
    const h = (n: number): string => guid('B', n);
    expectSplit(text, g(40), walls, [g(12), g(22)]);
    expectSplit(text, h(40), [h(1), h(2)], [h(32), h(12)]);
    expect(relations(text)).toHaveLength(4);
  });

  it('the asynchronous merge writes the same relations', async () => {
    const models = [await model('a', schema, 'A', 'IFCPROPERTYSETDEFINITIONSET((#12,#22))')];
    const result = decode((await new MergedExporter(models).exportAsync({ schema: 'IFC2X3' })).content);
    expectSplit(result, g(40), walls, [g(12), g(22)]);
    expect(relations(result)).toEqual(relations(merge(models)));
  });
});

describe('#14665 cross-model unified sets settled to SET [0:1] in IFC2X3 merges', () => {
  const sharedA = guid('S', 12);
  const sharedB = guid('S', 22);

  it('does not turn a connected malformed bare list into a valid attachment', async () => {
    const text = merge([
      await modelWith('a', 'IFC4', 'A', sharedA, sharedB, '(#12,#22)'),
      await modelWith('b', 'IFC4', 'B', guid('B', 12), sharedB, "(#22,'x')"),
    ]);
    const valid = relations(text).filter(r => r.guid !== guid('B', 40));
    expect(valid.map(r => r.set)).toEqual([sharedA, sharedB].map(g => `#${idOf(text, g)}`));
    for (const r of valid) expect(r.related).toEqual([1, 2]);
    expect(relations(text).find(r => r.guid === guid('B', 40))?.set).toBe("(#22,'x')");
  });

  it.each(['(#12,#22)', '(#22,#12)'])('preserves the first claim against an override with %s', async pair => {
    const a = await modelWith('a', 'IFC4', 'A', sharedA, sharedB, `IFCPROPERTYSETDEFINITIONSET(${pair})`);
    const b = await modelWith('b', 'IFC2X3', 'B', guid('B', 12), sharedB, '#22', true);
    for (const overrideFirst of [false, true]) {
      const models = overrideFirst ? [b, a] : [a, b];
      const { content, stats } = new MergedExporter(models).export({ schema: 'IFC2X3' });
      const text = decode(content);
      expectValidIfc2x3Relations(text);
      const walls = [idOf(text, guid('A', 1)), idOf(text, guid('A', 2))];
      const related = (set: string) => relations(text).find(r => r.set === `#${idOf(text, set)}`)?.related;
      expect(related(sharedA)).toEqual(walls);
      expect(related(sharedB)).toEqual(overrideFirst ? undefined : walls);
      const overrides = text.split('\n').filter(line => line.includes('=IFCRELOVERRIDESPROPERTIES('));
      expect(overrides).toHaveLength(overrideFirst ? 1 : 0);
      if (overrideFirst) expect(overrides[0]).toContain(`,(#${idOf(text, guid('B', 1))}),#${idOf(text, sharedB)},`);
      const losses = stats.warnings.filter(w => w.includes('lost that relationship'));
      expect(losses).toHaveLength(1);
      expect(losses[0]).toContain('merged id #93');
      expect(losses[0]).toContain(overrideFirst
        ? 'earlier IfcRelOverridesProperties already owns it in IFC2X3, so 2 object(s)'
        : 'could not take the 1 other object(s)');
    }
  });

  // IFC2X3 has no IfcQuantityNumber, so #32 is omitted with its only quantity. The relation is written cut to its
  // first set until the merge settles it: its other set must stay taken in either order.
  it.each(['(#32,#22)', '(#22,#32)'])('an omitted sibling set does not free a live set for an override with %s', async pair => {
    const a = await modelWith('a', 'IFC4X3', 'A', guid('A', 12), sharedB, `IFCPROPERTYSETDEFINITIONSET(${pair})`, false, true);
    const b = await modelWith('b', 'IFC2X3', 'B', guid('B', 12), sharedB, '#22', true);
    const written = [
      new MergedExporter([a, b]).export({ schema: 'IFC2X3' }),
      await new MergedExporter([a, b]).exportAsync({ schema: 'IFC2X3' }),
    ];
    for (const { content, stats } of written) {
      const text = decode(content);
      expectValidIfc2x3Relations(text);
      expect(text).not.toContain(guid('A', 32));
      expect(text).not.toContain('=IFCRELOVERRIDESPROPERTIES(');
      expect(relations(text).map(({ related, set }) => ({ related, set }))).toEqual([
        { related: [idOf(text, guid('A', 1)), idOf(text, guid('A', 2))], set: `#${idOf(text, sharedB)}` },
      ]);
      const refused = stats.warnings.filter(w => w.includes('merged id #93') && w.includes('could not take the 1 other object(s)'));
      expect(refused).toHaveLength(1);
    }
  });

  const secondRelation = [
    `#3=IFCWALL('${guid('A', 3)}',#9,'Wall 3',$,$,$,$,$,$);`,
    `#41=IFCRELDEFINESBYPROPERTIES('${guid('A', 41)}',#9,'more',$,(#3),(#12,#22));`,
  ];
  it.each([
    { what: 'one of its objects', lost: [1], extra: [], left: [2] },
    { what: 'all its objects', lost: [1, 2], extra: [], left: [] },
    { what: 'its owner history', lost: [40], extra: [], left: [] },
    { what: 'all its objects, beside a second relation over its sets', lost: [1, 2], extra: secondRelation, left: [3] },
  ])('a relation over two sets lost $what: its sets stay taken for walls $left, else an override gets one', async ({ lost, extra, left }) => {
    const a = await modelWith('a', 'IFC4X3', 'A', guid('A', 12), sharedB, '(#12,#22)', false, true, lost, extra);
    const b = await modelWith('b', 'IFC2X3', 'B', guid('B', 12), sharedB, '#22', true);
    const written = [
      new MergedExporter([a, b]).export({ schema: 'IFC2X3' }),
      await new MergedExporter([a, b]).exportAsync({ schema: 'IFC2X3' }),
    ];
    for (const { content, stats } of written) {
      const text = decode(content);
      expectValidIfc2x3Relations(text);
      for (const id of lost) expect(text).not.toContain(guid('A', id));
      const walls = left.map(id => idOf(text, guid('A', id)));
      const sets = left.length > 0 ? [guid('A', 12), sharedB].map(set => `#${idOf(text, set)}`) : [];
      expect(relations(text).map(({ related, set }) => ({ related, set }))).toEqual(sets.map(set => ({ related: walls, set })));
      const overrides = text.split('\n').filter(line => line.includes('=IFCRELOVERRIDESPROPERTIES('));
      expect(overrides).toHaveLength(left.length > 0 ? 0 : 1);
      if (left.length === 0) expect(overrides[0]).toContain(`,(#${idOf(text, guid('B', 1))}),#${idOf(text, sharedB)},`);
      const refused = stats.warnings.filter(w => w.includes('merged id #93') && w.includes('could not take the 1 other object(s)'));
      expect(refused).toHaveLength(left.length > 0 ? 1 : 0);
    }
  });

  it('folds Model B single-set ref into Model A multi-set relation without duplicating #22', async () => {
    const text = merge([
      await modelWith('a', 'IFC4', 'A', sharedA, sharedB, 'IFCPROPERTYSETDEFINITIONSET((#12,#22))'),
      await modelWith('b', 'IFC4', 'B', guid('B', 12), sharedB, '#22'),
    ]);
    expectValidIfc2x3Relations(text);
    const wallsA = [idOf(text, guid('A', 1)), idOf(text, guid('A', 2))];
    const wallsB = [idOf(text, guid('B', 1)), idOf(text, guid('B', 2))];
    const rels = relations(text);
    expect(rels).toHaveLength(2);
    expect(rels.find(r => r.set === `#${idOf(text, sharedA)}`)?.related).toEqual(wallsA);
    expect(rels.find(r => r.set === `#${idOf(text, sharedB)}`)?.related).toEqual([...wallsA, ...wallsB]);
  });

  it('preserves Model B second set when its first set folds into Model A single-set relation', async () => {
    const text = merge([
      await modelWith('a', 'IFC4', 'A', sharedA, guid('A', 22), '#12'),
      await modelWith('b', 'IFC4', 'B', sharedA, sharedB, 'IFCPROPERTYSETDEFINITIONSET((#12,#22))'),
    ]);
    expectValidIfc2x3Relations(text);
    const wallsA = [idOf(text, guid('A', 1)), idOf(text, guid('A', 2))];
    const wallsB = [idOf(text, guid('B', 1)), idOf(text, guid('B', 2))];
    const rels = relations(text);
    expect(rels).toHaveLength(2);
    expect(rels.find(r => r.set === `#${idOf(text, sharedA)}`)?.related).toEqual([...wallsA, ...wallsB]);
    expect(rels.find(r => r.set === `#${idOf(text, sharedB)}`)?.related).toEqual(wallsB);
  });

  it('merges a shared second set across two multi-set relations (typed + bare)', async () => {
    const text = merge([
      await modelWith('a', 'IFC4', 'A', guid('A', 12), sharedB, 'IFCPROPERTYSETDEFINITIONSET((#12,#22))'),
      await modelWith('b', 'IFC4X3', 'B', guid('B', 12), sharedB, '(#32,#22)'),
    ]);
    expectValidIfc2x3Relations(text);
    const wallsA = [idOf(text, guid('A', 1)), idOf(text, guid('A', 2))];
    const wallsB = [idOf(text, guid('B', 1)), idOf(text, guid('B', 2))];
    const rels = relations(text);
    expect(rels).toHaveLength(3);
    expect(rels.find(r => r.set === `#${idOf(text, sharedB)}`)?.related).toEqual([...wallsA, ...wallsB]);
  });

  it('names two sets of one name that change places, with the detail an interface translates', async () => {
    // Walls 1 and 2 read #13 before #23, wall 3 the other way round: one relation per set cannot keep both orders.
    const extra = [
      `#3=IFCWALL('${guid('A', 3)}',#9,'Wall 3',$,$,$,$,$,$);`,
      `#13=IFCPROPERTYSET('${guid('A', 13)}',#9,'Twice',$,(#10));`,
      `#23=IFCPROPERTYSET('${guid('A', 23)}',#9,'Twice',$,(#20));`,
      `#41=IFCRELDEFINESBYPROPERTIES('${guid('A', 41)}',#9,'defs',$,(#1,#2),(#13,#23));`,
      `#42=IFCRELDEFINESBYPROPERTIES('${guid('A', 42)}',#9,'defs',$,(#3),(#23,#13));`,
    ];
    const models = [await modelWith('a', 'IFC4', 'A', guid('A', 12), guid('A', 22), '#12', false, false, [], extra)];
    for (const { content, stats } of [
      new MergedExporter(models).export({ schema: 'IFC2X3' }),
      await new MergedExporter(models).exportAsync({ schema: 'IFC2X3' }),
    ]) {
      expectValidIfc2x3Relations(decode(content));
      const swapped = stats.warnings.filter(w => w.includes('changed places'));
      expect(swapped).toEqual([expect.stringContaining('the property sets named "Twice" changed places on #3.')]);
      expect(stats.warningDetails?.filter(({ code }) => code === 'propertySetsSwapped')).toEqual([
        { code: 'propertySetsSwapped', message: swapped[0], params: expect.objectContaining({ name: 'Twice', ids: '#3' }) },
      ]);
    }
  });

  it('drops redundant bare multi-set relation while keeping both models attached to both sets', async () => {
    const text = merge([
      await modelWith('a', 'IFC4', 'A', sharedA, sharedB, '(#12,#22)'),
      await modelWith('b', 'IFC4', 'B', sharedA, sharedB, '(#12,#22)'),
    ]);
    expectValidIfc2x3Relations(text);
    const allWalls = [idOf(text, guid('A', 1)), idOf(text, guid('A', 2)), idOf(text, guid('B', 1)), idOf(text, guid('B', 2))];
    const rels = relations(text);
    expect(rels).toHaveLength(2);
    expect(rels.find(r => r.set === `#${idOf(text, sharedA)}`)?.related).toEqual(allWalls);
    expect(rels.find(r => r.set === `#${idOf(text, sharedB)}`)?.related).toEqual(allWalls);
  });

  it('folds a 1-element bare list with a plain ref to the same unified set', async () => {
    const text = merge([
      await modelWith('a', 'IFC4', 'A', sharedA, guid('A', 22), '(#12)'),
      await modelWith('b', 'IFC4', 'B', sharedA, guid('B', 22), '#12'),
    ]);
    expectValidIfc2x3Relations(text);
    const allWalls = [idOf(text, guid('A', 1)), idOf(text, guid('A', 2)), idOf(text, guid('B', 1)), idOf(text, guid('B', 2))];
    const rels = relations(text);
    expect(rels).toHaveLength(1);
    expect(rels[0].related).toEqual(allWalls);
  });
});

describe('#14665 IFC4X3 pruned IfcQuantityNumber set keeps surviving sibling pset in sync and async merges', () => {
  async function prunedModel(definition: string): Promise<MergeModelInput> {
    const text = [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');", "FILE_SCHEMA(('IFC4X3_ADD2'));",
      'ENDSEC;', 'DATA;',
      ...linesWith('A', guid('A', 12), guid('A', 22), definition).map(l =>
        l.replace("#30=IFCQUANTITYLENGTH('Length',$,$,5.,$);", "#30=IFCQUANTITYNUMBER('Ratio',$,$,0.5,$);")),
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');
    const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
    return { id: 'a', name: 'a', dataStore };
  }

  it.each([
    'IFCPROPERTYSETDEFINITIONSET((#12,#32))',
    'IFCPROPERTYSETDEFINITIONSET((#32,#12))',
    '(#12,#32)',
    '(#32,#12)',
  ])('keeps Pset_A attached and leaves zero dangling refs for %s (sync and async)', async definition => {
    const input = await prunedModel(definition);
    const syncRes = new MergedExporter([input]).export({ schema: 'IFC2X3' });
    const asyncRes = await new MergedExporter([input]).exportAsync({ schema: 'IFC2X3' });
    for (const [label, res] of [['sync', syncRes], ['async', asyncRes]] as const) {
      const text = decode(res.content);
      expectValidIfc2x3Relations(text);
      expect(text, `${label}: quantity number omitted`).not.toContain('IFCQUANTITYNUMBER');
      expect(text, `${label}: empty quantity set pruned`).not.toContain(guid('A', 32));
      const psetA = `#${idOf(text, guid('A', 12))}`;
      const walls = [idOf(text, guid('A', 1)), idOf(text, guid('A', 2))];
      const rels = relations(text);
      expect(rels, `${label}: only Pset_A relation survives`).toHaveLength(1);
      expect(rels[0].set).toBe(psetA);
      expect(rels[0].related).toEqual(walls);
      expect(res.stats.totalEntityCount).toBe(text.split('\n').filter(l => l.startsWith('#')).length);
    }
  });
});

describe('#14665 a merge that stays in a schema with lists', () => {
  it('keeps the typed list of an IFC4 relation written as IFC4X3', async () => {
    const text = merge([await model('a', 'IFC4', 'A', 'IFCPROPERTYSETDEFINITIONSET((#12,#22))')], 'IFC4X3');
    expect(relations(text)).toHaveLength(1);
    expect(text).toContain('IFCPROPERTYSETDEFINITIONSET((');
  });
});
