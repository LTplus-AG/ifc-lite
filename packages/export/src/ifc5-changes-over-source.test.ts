/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14869: a changes-only IFCX file, laid over its real source with our reader, gives the tree a full export has. */

import { describe, expect, it } from 'vitest';
import { RelationshipType } from '@ifc-lite/data';
import { parseFederatedIfcx } from '@ifc-lite/ifcx';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { buildIfcxDataStore, IfcParser, parseIfcx, type IfcDataStore } from '@ifc-lite/parser';
import { Ifc5Exporter } from './ifc5-exporter.js';
import type { Ifc5ExportOptions } from './ifc5-types.js';

const guid = (n: number): string => `0${String(n).padStart(21, '0')}`;
const ROOT = '00000000-0000-4000-8000-000000000000';
const bytesOf = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;

/** Sites one and two below the project, `moved` and `Wall` (20, 21) in one, `Wall` (22) in two, `loose` nowhere, and a type named like it. */
const STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('o','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#2=IFCSITE('${guid(2)}',$,'one',$,$,$,$,$,$,$,$,$,$,$);
#3=IFCSITE('${guid(3)}',$,'two',$,$,$,$,$,$,$,$,$,$,$);
#4=IFCRELAGGREGATES('${guid(4)}',$,$,$,#1,(#2,#3));
#20=IFCWALL('${guid(20)}',$,'moved',$,$,$,$,$,$);
#21=IFCWALL('${guid(21)}',$,'Wall',$,$,$,$,$,$);
#22=IFCWALL('${guid(22)}',$,'Wall',$,$,$,$,$,$);
#23=IFCWALL('${guid(23)}',$,'loose',$,$,$,$,$,$);
#24=IFCWALLTYPE('${guid(24)}',$,'loose',$,$,$,$,$,$,.STANDARD.);
#25=IFCWALLTYPE('${guid(25)}',$,'other type',$,$,$,$,$,$,.STANDARD.);
#30=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(30)}',$,$,$,(#20),#2);
#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(31)}',$,$,$,(#21),#2);
#32=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(32)}',$,$,$,(#22),#3);
ENDSEC;
END-ISO-10303-21;`;

interface Source { text: string; store: IfcDataStore }
async function readIfcx(text: string): Promise<IfcDataStore> {
  const buffer = bytesOf(text);
  return buildIfcxDataStore(await parseIfcx(buffer), buffer);
}
async function fromStep(options: Ifc5ExportOptions, step = STEP): Promise<Source> {
  const store = await new IfcParser().parseColumnar(bytesOf(step), { disableWorkerScan: true });
  return { store, text: new Ifc5Exporter(store).export(options).content };
}
async function fromIfcx(options: Ifc5ExportOptions): Promise<Source> {
  const { text } = await fromStep(options);
  return { text, store: await readIfcx(text) };
}
type Children = Record<string, string>;
const node = (path: string, code: string, children: Children = {}, name = path) => ({
  path, children, attributes: { 'bsi::ifc::class': { code, uri: 'x' }, 'bsi::ifc::prop::Name': name },
});
/** Project > one, two, three; the wall is where `places` lists it. */
const ifcxFile = (places: Record<string, Children>, ...more: object[]) => async (): Promise<Source> => {
  const text = JSON.stringify({
    header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {},
    data: [node('Project', 'IfcProject', { one: 'one', two: 'two', three: 'three' }),
      ...['one', 'two', 'three'].map((site) => node(site, 'IfcSite', places[site])), node('wall', 'IfcWall'), ...more],
  });
  return { text, store: await readIfcx(text) };
};

/** An edit session on a source, by GlobalId. */
class Session {
  readonly view: MutablePropertyView;
  readonly changed = new Set<number>();
  constructor(readonly store: IfcDataStore) {
    this.view = new MutablePropertyView(store.properties, 'm');
    this.view.setExpressIdWatermark(100);
  }
  id(globalId: string): number {
    return Array.from(this.store.entities.expressId).find((id) => this.store.entities.getGlobalId(id) === globalId)!;
  }
  /** Take `id` out of the STEP relation that contains it. An IFCX source has no such record: a new relation replaces the place there. */
  leave(relation: number): void {
    if (this.store.schemaVersion !== 'IFC5') this.view.deleteEntity(relation);
  }
  put(id: number, parent: number): number {
    this.changed.add(id);
    return this.view.createEntity('IFCRELCONTAINEDINSPATIALSTRUCTURE', [guid(900 + parent + id), null, null, null, [`#${id}`], `#${parent}`]).expressId;
  }
  add(type: string, n: number, name: string): number {
    const { expressId } = this.view.createEntity(type, [guid(n), null, name, null, null, null, null, null, null]);
    this.changed.add(expressId);
    return expressId;
  }
  set(id: number, attribute: string, value: string): void {
    this.changed.add(id);
    this.view.setAttribute(id, attribute, value);
  }
  export(options: Ifc5ExportOptions) { return new Ifc5Exporter(this.store, null, this.view).export(options); }
  changesOnly(options: Ifc5ExportOptions = {}) { return this.export({ ...options, changesOnly: true, visibleOnly: true, isolatedEntityIds: this.changed }); }
}

/** One line per element with all of its parents. Relation records, which an export of all rows holds too, are no elements. */
function tree({ entities, relationships }: Pick<IfcDataStore, 'entities' | 'relationships'>): string[] {
  return Array.from(entities.expressId).slice(0, entities.count).map((id) => {
    const parents = [RelationshipType.ContainsElements, RelationshipType.Aggregates].flatMap((type) => relationships.getRelated(id, type, 'inverse'));
    return `${entities.getTypeName(id)} ${entities.getName(id)} in ${parents.map((parent) => entities.getName(parent)).sort().join(' and ') || 'nothing'}`;
  }).filter((line) => !line.startsWith('IfcRel')).sort();
}
const laidOver = async (source: string, changes: string): Promise<string[]> =>
  tree(await parseFederatedIfcx([{ name: 'source.ifcx', buffer: bytesOf(source) }, { name: 'changes.ifcx', buffer: bytesOf(changes) }]));

/** Names of what the root node lists, over all layers. It has no class, so the reader does not count it as a parent. */
function rootOf(...layers: string[]): string[] {
  const nodes = layers.flatMap((text) => (JSON.parse(text) as { data: Array<{ path: string; children?: Children; attributes?: Record<string, unknown> }> }).data);
  const listed = new Map(nodes.filter(({ path }) => path === ROOT).flatMap(({ children }) => Object.entries(children ?? {})));
  return [...listed.values()].filter((path) => path !== null)
    .map((path) => String(nodes.find((entry) => entry.path === path)?.attributes?.['bsi::ifc::prop::Name'])).sort();
}

interface Case { name: string; edit: (session: Session) => void; options?: Ifc5ExportOptions; sources?: Record<string, (options: Ifc5ExportOptions) => Promise<Source>> }
const cases: Case[] = [
  { name: 'moved', edit: (s) => { s.leave(30); s.put(s.id(guid(20)), s.id(guid(3))); } },
  { name: 'moved, and moved back', edit: (s) => {
    s.leave(30);
    s.view.deleteEntity(s.put(s.id(guid(20)), s.id(guid(3))));
    s.put(s.id(guid(20)), s.id(guid(2)));
  } },
  { name: 'moved to where an element of its name is', edit: (s) => { s.leave(31); s.put(s.id(guid(21)), s.id(guid(3))); } },
  { name: 'a loose element gets a place', edit: (s) => s.put(s.id(guid(23)), s.id(guid(2))) },
  { name: 'a loose element named like a type gets a place, with all rows in the file', options: { onlyTreeEntities: false },
    edit: (s) => s.put(s.id(guid(23)), s.id(guid(2))) },
  { name: 'new below new', edit: (s) => { const site = s.add('IFCSITE', 95, 'new site'); s.put(site, s.id(guid(1))); s.put(s.add('IFCWALL', 96, 'moved'), site); } },
  { name: 'edited GlobalId', edit: (s) => s.set(s.id(guid(20)), 'GlobalId', guid(99)) },
  { name: 'edited GlobalId, and moved', edit: (s) => { s.set(s.id(guid(20)), 'GlobalId', guid(99)); s.leave(30); s.put(s.id(guid(20)), s.id(guid(3))); } },
  { name: 'edited GlobalId of a parent, and a new element below it',
    edit: (s) => { s.set(s.id(guid(2)), 'GlobalId', guid(99)); s.put(s.add('IFCWALL', 96, 'new'), s.id(guid(2))); } },
  { name: 'a type turned into a wall gets a place', options: { onlyTreeEntities: false },
    edit: (s) => { s.view.setEntityType(s.id(guid(24)), 'IfcWall'); s.put(s.id(guid(24)), s.id(guid(2))); } },
  ...(['one', 'two', 'three'] as const).map((target): Case => ({
    name: `listed in one and two, placed in ${target}`, edit: (s) => s.put(s.id('wall'), s.id(target)),
    sources: { IFCX: ifcxFile({ one: { wall: 'wall' }, two: { wall_wall: 'wall' } }) }, // `wall_wall` is the name the exporter gives a new entry
  })),
  { name: 'below a node without a class, placed where it is', edit: (s) => s.put(s.id('wall'), s.id('one')),
    sources: { IFCX: ifcxFile({ one: { xform: 'xform' } }, { path: 'xform', children: { wall: 'wall' } }) } },
  // The names the exporter gives new entries are taken in the source, in the node itself and in what it inherits.
  ...(['itself', 'a template'] as const).flatMap((where): Case[] => {
    const taken = { Wall_w: 'first', [`Wall_${guid(96)}`]: 'second' };
    const [own, template] = where === 'itself' ? [taken, {}] : [{}, taken];
    const sources = { IFCX: ifcxFile({ three: { Wall: 'w' } }, node('w', 'IfcWall', {}, 'Wall'), node('first', 'IfcWall'), node('second', 'IfcWall'),
      { path: 'two', children: own, inherits: { template: 'template' } }, { path: 'template', children: template }) };
    return [
      { name: `moved to where ${where} has a child of that name`, edit: (s) => s.put(s.id('w'), s.id('two')), sources },
      { name: `new where ${where} has a child of that name`, edit: (s) => s.put(s.add('IFCWALL', 96, 'Wall'), s.id('two')), sources },
    ];
  }),
];

describe('a changes-only file over its source gives the tree of a full export (#14869)', () => {
  for (const { name, edit, options = {}, sources = { STEP: fromStep, IFCX: fromIfcx } } of cases) {
    for (const [from, open] of Object.entries(sources)) {
      it(`${from}: ${name}`, async () => {
        const { store, text } = await open(options);
        const session = new Session(store);
        edit(session);
        const changes = session.changesOnly(options).content;
        const full = session.export(options).content;
        expect(await laidOver(text, changes)).toEqual(tree(await readIfcx(full)));
        if (text.includes(ROOT)) expect(rootOf(text, changes)).toEqual(rootOf(full));
      });
    }
  }

  describe('an element whose parent the session removed or retyped', () => {
    const parentsIn = async (source: string, session: Session, selected: number[], name = 'moved'): Promise<string[]> => {
      const { content } = session.export({ changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set(selected) });
      const lines = [await laidOver(source, content), tree(await readIfcx(session.export({}).content))];
      return lines.map((all) => all.find((line) => line.startsWith(`IfcWall ${name} in`)) ?? 'missing');
    };

    for (const [from, open] of Object.entries({ STEP: fromStep, IFCX: fromIfcx })) {
      it(`${from}: moves to where a full export has it`, async () => {
        const { store, text } = await open({});
        const session = new Session(store);
        const site = session.id(guid(2));
        session.view.deleteEntity(site);
        expect(await parentsIn(text, session, [site])).toEqual(['IfcWall moved in Project', 'IfcWall moved in Project']);
        // Two sites have a `Wall`; only the one of the deleted site moves.
        const walls = (lines: string[]) => lines.filter((line) => line.startsWith('IfcWall Wall'));
        const { content } = session.export({ changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([site]) });
        expect(walls(await laidOver(text, content))).toEqual(['IfcWall Wall in Project', 'IfcWall Wall in two']);
      });

      it(`${from}: stays when the deletion is not selected`, async () => {
        const { store, text } = await open({});
        const session = new Session(store);
        session.view.deleteEntity(session.id(guid(2)));
        session.set(session.id(guid(22)), 'Description', 'edited');
        expect((await parentsIn(text, session, [session.id(guid(22))]))[0]).toBe('IfcWall moved in one');
      });
    }

    it('IFCX: a door listed below an opening keeps that entry, until the wall of the opening is deleted', async () => {
      const { store } = await ifcxFile({ one: { wall: 'wall' } }, { path: 'wall', children: { hole: 'hole' } },
        node('hole', 'IfcOpeningElement', { door: 'door' }), node('door', 'IfcDoor'))();
      const session = new Session(store);
      const holders = (): string[] => {
        const { data } = JSON.parse(session.changesOnly().content) as { data: { path: string; children?: Record<string, string | null> }[] };
        return data.flatMap(({ path, children }) => Object.entries(children ?? {}).map(([, child]) => `${path}: ${child}`)).sort();
      };
      session.set(session.id('door'), 'Description', 'edited');
      expect(holders()).toEqual([]);
      session.view.deleteEntity(session.id('wall'));
      session.changed.add(session.id('wall'));
      expect(holders()).toEqual(['hole: null', 'one: door']);
    });

    it('IFCX: a wall below an opening that the session turned into a wall moves there', async () => {
      const { store } = await ifcxFile({ one: { wall: 'wall' } }, { path: 'wall', children: { hole: 'hole' } },
        node('hole', 'IfcOpeningElement', { door: 'door' }), node('door', 'IfcDoor'))();
      const session = new Session(store);
      session.view.setEntityType(session.id('hole'), 'IfcWall');
      session.changed.add(session.id('hole'));
      const { data } = JSON.parse(session.changesOnly().content) as { data: { path: string; children?: object }[] };
      expect(data.filter(({ children }) => children)).toEqual([]); // the source lists the door there already
    });
  });

  describe('an element goes below the closest parent that the file or its source has', () => {
    // Wall `moved` > opening `outer` > opening `inner` > door. A full export holds no openings and lists the door at the wall.
    const OPENINGS = STEP.replace('ENDSEC;\nEND-ISO', `#40=IFCOPENINGELEMENT('${guid(40)}',$,'outer',$,$,$,$,$,$);
#41=IFCOPENINGELEMENT('${guid(41)}',$,'inner',$,$,$,$,$,$);
#42=IFCDOOR('${guid(42)}',$,'door',$,$,$,$,$,$,$,$,$,$);
#43=IFCRELAGGREGATES('${guid(43)}',$,$,$,#20,(#40));
#44=IFCRELAGGREGATES('${guid(44)}',$,$,$,#40,(#41));
#45=IFCRELAGGREGATES('${guid(45)}',$,$,$,#41,(#42));
ENDSEC;\nEND-ISO`);
    it.each([
      ['the door', [42], ['IfcDoor door in moved']],
      ['the door and the inner wall', [42, 41], ['IfcDoor door in inner', 'IfcWall inner in moved']],
      ['the door and the outer wall', [42, 40], ['IfcDoor door in outer', 'IfcWall outer in moved']],
      ['all three', [42, 41, 40], ['IfcDoor door in inner', 'IfcWall inner in outer', 'IfcWall outer in moved']],
    ] as const)('STEP: openings turned into walls, with %s selected', async (_, selected, expected) => {
      const { store, text } = await fromStep({}, OPENINGS);
      expect(await laidOver(text, text)).toContain('IfcDoor door in moved');
      const session = new Session(store);
      for (const id of [40, 41]) session.view.setEntityType(id, 'IfcWall');
      const { content } = session.export({ changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set(selected) });
      expect((await laidOver(text, content)).filter((line) => /^\S+ (door|inner|outer) /.test(line))).toEqual(expected);
    });

    for (const [from, open] of Object.entries({ STEP: fromStep, IFCX: fromIfcx })) {
      it(`${from}: a new wall in a new site that is not selected`, async () => {
        const { store, text } = await open({});
        const session = new Session(store);
        const site = session.add('IFCSITE', 95, 'new site');
        session.put(site, session.id(guid(1)));
        const wall = session.add('IFCWALL', 96, 'new');
        session.put(wall, site);
        const { content } = session.export({ changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wall]) });
        expect(await laidOver(text, content)).toContain('IfcWall new in Project');
      });
    }
  });

  describe('a move is in the file only when the selection names it', () => {
    for (const [from, open] of Object.entries({ STEP: fromStep, IFCX: fromIfcx })) {
      it.each(['the other element', 'the moved element', 'the new relation', 'nothing in particular'] as const)(`${from}: %s`, async (selected) => {
        const { store, text } = await open({});
        const session = new Session(store);
        const [moved, other] = [session.id(guid(20)), session.id(guid(22))];
        session.leave(30);
        const relation = session.put(moved, session.id(guid(3)));
        session.set(other, 'Description', 'edited');
        const isolatedEntityIds = { 'the other element': new Set([other]), 'the moved element': new Set([moved]),
          'the new relation': new Set([other, relation]), 'nothing in particular': undefined }[selected];
        const { content } = session.export({ changesOnly: true, visibleOnly: true, isolatedEntityIds });
        expect(await laidOver(text, content)).toContain(`IfcWall moved in ${selected === 'the other element' ? 'one' : 'two'}`);
      });
    }

    it('STEP: the relation that was edited or deleted names it too', async () => {
      const { store, text } = await fromStep({});
      const retarget = new Session(store);
      retarget.view.setPositionalAttribute(30, 5, '#3');
      const edited = retarget.export({ changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([30]) }).content;
      expect(await laidOver(text, edited)).toContain('IfcWall moved in two');
      const remove = new Session(store);
      remove.leave(30);
      const deleted = remove.export({ changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([30]) }).content;
      expect(await laidOver(text, deleted)).toContain('IfcWall moved in nothing');
    });

    it('a hidden element does not move', async () => {
      const { store, text } = await fromStep({});
      const session = new Session(store);
      session.leave(30);
      session.put(20, 3);
      const { content } = session.export({ changesOnly: true, visibleOnly: true, hiddenEntityIds: new Set([20]) });
      expect(await laidOver(text, content)).toContain('IfcWall moved in one');
    });
  });

  it.each([['with a node there', { path: ROOT, attributes: { note: 'transform' } }], ['with no node there', { path: 'unused' }]])(
    'a new loose element does not get into a storey that lists the path of the root, %s (#14869)', async (_, extra) => {
      const { store, text } = await ifcxFile({ one: { xform: ROOT, wall: 'wall' } }, extra)();
      const session = new Session(store);
      session.add('IFCWALL', 96, 'new');
      const changes = session.changesOnly().content;
      const over = await laidOver(text, changes);
      expect(over).toContain('IfcWall new in nothing');
      expect(over).toContain('IfcWall wall in one');
      const { data } = JSON.parse(changes) as { data: { path: string; children?: Children }[] };
      expect(data.filter(({ children }) => children).map(({ path }) => path)).not.toContain(ROOT);
      expect(data.some(({ children }) => Object.values(children ?? {}).includes(guid(96)))).toBe(true);
    });

  it('a new element does not take the path of a node without a class', async () => {
    const { store, text } = await ifcxFile({ one: { xform: guid(96) } }, { path: guid(96), children: { wall: 'wall' } })();
    const session = new Session(store);
    session.put(session.add('IFCWALL', 96, 'new'), session.id('two'));
    const over = await laidOver(text, session.changesOnly().content);
    expect(over).toContain('IfcWall new in two');
    expect(over).toContain('IfcWall wall in one');
  });

  it('an element with two parents that is edited, not placed, keeps both', async () => {
    const { store, text } = await ifcxFile({ one: { wall: 'wall' }, two: { wall: 'wall' } })();
    const session = new Session(store);
    session.set(session.id('wall'), 'Description', 'edited');
    const changes = session.changesOnly().content;
    expect(await laidOver(text, changes)).toEqual(await laidOver(text, text));
    expect(await laidOver(text, changes)).toContain('IfcWall wall in one and two');
  });

  it('names the elements whose new GlobalId is not in the file; a full export has it', async () => {
    const { store } = await fromStep({});
    const session = new Session(store);
    session.set(20, 'GlobalId', guid(99));
    session.set(21, 'GlobalId', guid(21)); // the value it has
    session.add('IFCWALL', 96, 'new');
    const changes = session.changesOnly();
    expect(changes.stats.globalIdsLeftOut).toEqual([{ entityId: 20, type: 'IFCWALL', name: 'moved' }]);
    expect(changes.content).not.toContain(guid(99));
    const full = session.export({});
    expect(full.stats.globalIdsLeftOut).toEqual([]);
    expect(full.content).toContain(guid(99));
  });

  it('refuses to put the STEP source into a changes-only file', async () => {
    const { store } = await fromStep({});
    expect(() => new Ifc5Exporter(store).export({ changesOnly: true, isolatedEntityIds: new Set([20]), preserveStep: true }))
      .toThrow('preserveStep cannot be combined with changesOnly');
  });

  it('IFCX: a type the session turned into a wall is written as one', async () => {
    const text = JSON.stringify({
      header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {},
      data: [node('Project', 'IfcProject', { wall: 'wall' }), node('type', 'IfcWall'), { ...node('wall', 'IfcWall'), inherits: { wallType: 'type' } }],
    });
    const session = new Session(await readIfcx(text));
    expect(session.export({}).content).not.toContain('"path": "type"');
    session.view.setEntityType(session.id('type'), 'IfcWall');
    const { content, stats } = session.export({});
    expect(content).toContain('"path": "type"');
    expect(stats.leftOutElements).toEqual([]);
  });

  it('asks only for the changes of types the session edited', async () => {
    const { store } = await fromStep({});
    const session = new Session(store);
    const asked: number[] = [];
    const { view } = session;
    const original = view.getEffectiveChanges.bind(view);
    view.getEffectiveChanges = (id) => { asked.push(id!); return original(id); };
    view.setAttribute(24, 'Description', 'edited');
    view.setAttribute(20, 'Description', 'edited');
    expect(session.export({}).stats.leftOutElements.map(({ entityId }) => entityId)).toEqual([24]);
    expect(asked).toEqual([24]);
  });

  it('an element named __proto__ keeps its parent when the file is read', async () => {
    const { store } = await fromStep({});
    const session = new Session(store);
    session.set(20, 'Name', '__proto__');
    const { content } = session.export({});
    expect(tree(await readIfcx(content))).toContain('IfcWall __proto__ in one');
    expect(await laidOver(content, content)).toContain('IfcWall __proto__ in one');
  });
});
