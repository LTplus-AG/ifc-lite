/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A set `P` or one of its properties is renamed, then another set `P` is
 * attached and edited (#15377). What was renamed keeps the records of the first
 * set, and the attached set keeps its own. The Rust writer refuses renames.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { readStepSlots } from './step-argument-parser.js';
import { StepExporter } from './step-exporter.js';

const WALL = 30, TYPE = 37;
const FIRST = "'0psets3000000000000003'", LATER = "'0psets4000000000000004'";
const LAYERS = "IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('p'),IFCLABEL('q')),$)";
const RANGE = "IFCPROPERTYBOUNDEDVALUE('Range',$,IFCREAL(9.),IFCREAL(1.),$,$)";
const SPAN = "IFCPROPERTYBOUNDEDVALUE('Span',$,IFCREAL(8.),IFCREAL(2.),$,$)";

/** Set #32 is attached to `owner` alone, set #35 to nothing. */
const source = (owner: number) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#30=IFCWALL('0wall00000000000000001',$,'Wall',$,$,$,$,$,$);
#31=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('old'),$);
#32=IFCPROPERTYSET(${FIRST},$,'P','First',(#31,#41,#42));
#33=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('new'),$);
#34=${SPAN};
#35=IFCPROPERTYSET(${LATER},$,'P','Later',(#33,#34));
${owner === WALL ? "#36=IFCRELDEFINESBYPROPERTIES('0relprops0000000000002',$,$,$,(#30),#32);\n" : ''}#37=IFCWALLTYPE('0walltype0000000000002',$,'Type',$,$,${owner === TYPE ? '(#32)' : '$'},$,$,$,.SOLIDWALL.);
#41=${LAYERS};
#42=${RANGE};
ENDSEC;
END-ISO-10303-21;`;

async function open(owner: number, input = source(owner)) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'model');
  view.setAttributeSource(store);
  view.setExpressIdWatermark(Math.max(...store.entityIndex.byId.keys()));
  view.setOnDemandExtractor((id, current = view, by = id) => extractPropertiesOnDemand(store, id, current, by));
  /** Set name -> what the saved file states for each set that `owner` has. */
  const saved = (edits = view) => {
    const text = new TextDecoder().decode(new StepExporter(store, edits).export({ schema: 'IFC4', timeStamp: '2020-01-01T00:00:00' }).content);
    const records = new Map(text.split('\n').flatMap(line => {
      const id = /^#\d+/.exec(line)?.[0], record = id && readStepSlots(line);
      return id && record ? [[id, { ...record, text: line.slice(id.length + 1, -1) }] as const] : [];
    }));
    const refs = (slot = ''): string[] => slot.match(/#\d+/g) ?? [];
    const attached = [...records.values()].flatMap(({ type, slots }) =>
      type === 'IFCRELDEFINESBYPROPERTIES' && refs(slots[4]).includes(`#${owner}`) ? refs(slots[5]) : []);
    if (owner === TYPE) attached.push(...refs(records.get(`#${TYPE}`)?.slots[5]));
    const names = attached.map(id => records.get(id)?.slots[2]);
    expect(new Set(names).size, `one set of each name: ${names.join()}`).toBe(names.length);
    return Object.fromEntries(attached.map(id => {
      const [globalId, , name = '', description, members] = records.get(id)?.slots ?? [];
      return [name.replaceAll("'", ''), { globalId, description, members: refs(members).map(member => records.get(member)?.text).sort() }];
    }));
  };
  return { view, saved };
}

const attach = (view: MutablePropertyView, owner: number) =>
  view.createEntity('IfcRelDefinesByProperties', ['0relprops0000000000009', null, null, null, [`#${owner}`], '#35']);

const edits: Array<[string, (view: MutablePropertyView, owner: number) => void, string[]]> = [
  ['deleted', (view, owner) => { view.deleteProperty(owner, 'P', 'Reference'); }, [SPAN]],
  ['edited', (view, owner) => { view.setProperty(owner, 'P', 'Reference', 'newer'); },
    [SPAN, "IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('newer'),$)"]],
];

describe.each([['an element', WALL], ['a type', TYPE]])('a set attached to %s under a name that a rename left (#15377)', (_, owner) => {
  it.each(edits)('keeps both sets when the whole set was renamed and a property of the later one is %s', async (_edit, edit, members) => {
    const { view, saved } = await open(owner);
    view.renameProperty([owner], { psetName: 'P' }, { psetName: 'Q' });
    attach(view, owner);
    edit(view, owner);
    expect(saved()).toEqual({
      Q: { globalId: FIRST, description: "'First'", members: [LAYERS, RANGE, "IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('old'),$)"].sort() },
      P: { globalId: LATER, description: "'Later'", members: [...members].sort() },
    });
  });

  it.each(edits)('keeps a property moved out before the deletion when one of the later set is %s', async (_edit, edit, members) => {
    const { view, saved } = await open(owner);
    view.renameProperty([owner], { psetName: 'P', propName: 'Layers' }, { psetName: 'X', propName: 'Layers' });
    view.renameProperty([owner], { psetName: 'P', propName: 'Range' }, { psetName: 'X', propName: 'Limits' });
    view.deletePropertySet(owner, 'P');
    attach(view, owner);
    edit(view, owner);
    const { X, ...rest } = saved();
    expect(X.members).toEqual([LAYERS, RANGE.replace("'Range'", "'Limits'")].sort());
    expect([FIRST, LATER]).not.toContain(X.globalId);
    expect(rest).toEqual({ P: { globalId: LATER, description: "'Later'", members: [...members].sort() } });
  });
});

it('keeps the replacement identity when a type replaces P before renaming it (#15377)', async () => {
  const { view, saved } = await open(TYPE);
  view.setPositionalAttribute(TYPE, 5, ['#35']);
  view.renameProperty([TYPE], { psetName: 'P' }, { psetName: 'Q' });
  expect(saved()).toEqual({
    Q: { globalId: LATER, description: "'Later'",
      members: [SPAN, "IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('new'),$)"].sort() },
  });
});

it.each([false, true])('keeps the renamed records when HasPropertySets lists only the later set (edited: %s, #15377)', async edited => {
  const { view, saved } = await open(TYPE);
  view.renameProperty([TYPE], { psetName: 'P' }, { psetName: 'Q' });
  view.setPositionalAttribute(TYPE, 5, ['#35']);
  if (edited) view.deleteProperty(TYPE, 'P', 'Reference');
  const { P, Q } = saved();
  expect(Q).toEqual({ globalId: FIRST, description: "'First'",
    members: [LAYERS, RANGE, "IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('old'),$)"].sort() });
  expect(P).toEqual({ globalId: LATER, description: "'Later'",
    members: [SPAN, ...(edited ? [] : ["IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('new'),$)"])].sort() });
});

it('rebinds a replayed rename when the same id and name belong to another set (#15377)', async () => {
  const { view } = await open(WALL);
  view.renameProperty([WALL], { psetName: 'P', propName: 'Range' }, { psetName: 'X', propName: 'Limits' });
  view.deletePropertySet(WALL, 'P');
  attach(view, WALL);
  view.deleteProperty(WALL, 'P', 'Reference');
  const target = source(WALL).replace('#41,#42', '#41,#40')
    .replace('#42=' + RANGE, `#40=${RANGE};\n#42=${RANGE.replace('9.', '99.')};\n#39=IFCPROPERTYSET('0other0000000000000001',$,'Other',$,(#42))`);
  const replay = await open(WALL, target);
  // The original overlay still points at #42. Only importing onto the
  // target may rebind that reference to its own Range member (#40).
  expect(() => replay.saved(view)).toThrow(/Cannot recover source record for "X.Limits"/);
  replay.view.importMutations(view.exportMutations());
  expect(replay.saved().X.members).toEqual([RANGE.replace("'Range'", "'Limits'")]);
});
