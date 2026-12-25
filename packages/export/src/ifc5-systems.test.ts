/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14922: the elements of a system are the same after an IFCX export, and groups IFCX has no attribute for are named. */

import { describe, expect, it } from 'vitest';
import { RelationshipType } from '@ifc-lite/data';
import { parseFederatedIfcx } from '@ifc-lite/ifcx';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { buildIfcxDataStore, IfcParser, parseIfcx, type IfcDataStore } from '@ifc-lite/parser';
import { Ifc5Exporter } from './ifc5-exporter.js';
import type { Ifc5ExportOptions } from './ifc5-types.js';

type Store = Pick<IfcDataStore, 'entities' | 'relationships'>;
const guid = (n: number): string => `0${String(n).padStart(21, '0')}`;
const bytesOf = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const readIfcx = async (text: string): Promise<IfcDataStore> => buildIfcxDataStore(await parseIfcx(bytesOf(text)), bytesOf(text));
const rooted = (id: number, type: string, name: string, count: number): string => `#${id}=${type}('${guid(id)}',$,'${name}'${',$'.repeat(count - 3)});`;
const assigns = (id: number, group: number, ...members: number[]): string =>
  `#${id}=IFCRELASSIGNSTOGROUP('${guid(id)}',$,$,$,(${members.map((m) => `#${m}`)}),$,#${group});`;

async function step(schema: string, ...records: string[]): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(bytesOf(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('o','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${rooted(1, 'IFCPROJECT', 'Project', 9)}
${records.join('\n')}
ENDSEC;
END-ISO-10303-21;`), { disableWorkerScan: true });
}

/** Two walls, a loose one, a system, a zone, a plain group; relation 40 puts both walls into the system. */
const model = (schema: string): Promise<IfcDataStore> => step(schema,
  ...[20, 21, 22].map((id) => rooted(id, 'IFCWALL', `wall${id}`, schema === 'IFC2X3' ? 8 : 9)),
  rooted(30, 'IFCSYSTEM', 'system', 5), rooted(31, 'IFCZONE', 'zone', schema === 'IFC2X3' ? 5 : 6), rooted(32, 'IFCGROUP', 'group', 5),
  assigns(40, 30, 20, 21), assigns(41, 31, 21), assigns(42, 32, 20));

/** `group: members` for every group that has some. */
function groups({ entities, relationships }: Store): string[] {
  return Array.from(entities.expressId).slice(0, entities.count).flatMap((id) => {
    const members = relationships.getRelated(id, RelationshipType.AssignsToGroup, 'forward').map((member) => entities.getName(member)).sort();
    return members.length ? [`${entities.getName(id)}: ${members.join(' ')}`] : [];
  }).sort();
}
const idOf = (store: IfcDataStore, name: string): number => Array.from(store.entities.expressId).find((id) => store.entities.getName(id) === name)!;
function viewOf(store: IfcDataStore): MutablePropertyView {
  const view = new MutablePropertyView(store.properties, 'm');
  view.setExpressIdWatermark(100);
  return view;
}
const assign = (view: MutablePropertyView, n: number, group: number, ...members: number[]): number =>
  view.createEntity('IFCRELASSIGNSTOGROUP', [guid(n), null, null, null, members.map((id) => `#${id}`), null, `#${group}`]).expressId;
const names = (left: { name: string }[]): string[] => left.map(({ name }) => name);

describe('the elements of a system in an IFCX export (#14922)', () => {
  for (const schema of ['IFC2X3', 'IFC4', 'IFC4X3_ADD2']) {
    it(`${schema}: systems and zones keep theirs, a plain group is named`, async () => {
      const { content, stats } = new Ifc5Exporter(await model(schema)).export();
      expect(groups(await readIfcx(content))).toEqual(['system: wall20 wall21', 'zone: wall21']);
      expect(stats.groupMembersLeftOut).toEqual([{ entityId: 32, type: 'IFCGROUP', name: 'group' }]);
      expect(content).toContain('/ifc/core/ifc@v5a.ifcx');
    });
  }

  it('IFCX: what the file states stays, also of a plain group, and once more after the next export', async () => {
    const node = (path: string, code: string, ...of: string[]) => ({
      path, attributes: { 'bsi::ifc::class': { code, uri: '' }, 'bsi::ifc::prop::Name': path, ...(of.length ? { 'bsi::ifc::system::partofsystem': of.map((ref) => ({ ref })) } : {}) },
    });
    const store = await readIfcx(JSON.stringify({ header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {},
      data: [node('Project', 'IfcProject'), node('duct', 'IfcDuctSegment', 'air', 'group'), node('air', 'IfcSystem'), node('group', 'IfcGroup')] }));
    const first = new Ifc5Exporter(store).export({ onlyTreeEntities: false });
    expect(groups(await readIfcx(first.content))).toEqual(['air: duct', 'group: duct']);
    expect(first.stats.groupMembersLeftOut).toEqual([]);
    expect(groups(await readIfcx(new Ifc5Exporter(await readIfcx(first.content)).export().content))).toEqual(['air: duct', 'group: duct']);
    const view = viewOf(store);
    assign(view, 90, idOf(store, 'air'), idOf(store, 'Project'));
    assign(view, 91, idOf(store, 'group'), idOf(store, 'Project'));
    const edited = new Ifc5Exporter(store, null, view).export();
    expect(groups(await readIfcx(edited.content))).toEqual(['air: Project duct', 'group: duct']);
    expect(names(edited.stats.groupMembersLeftOut)).toEqual(['group']);
  });

  it('no reference leads to a system that is not in the file', async () => {
    const { content, stats } = new Ifc5Exporter(await model('IFC4')).export({ visibleOnly: true, isolatedEntityIds: new Set([20, 21, 31]) });
    expect(content.match(/partofsystem/g)).toHaveLength(1);
    expect(groups(await readIfcx(content))).toEqual(['zone: wall21']);
    expect(stats.groupMembersLeftOut).toEqual([]); // the filter took the group out
  });

  const edits: [string, (view: MutablePropertyView) => void, string[]][] = [
    ['nothing', () => {}, ['system: wall20 wall21', 'zone: wall21']],
    ['one more element', (view) => { assign(view, 90, 30, 22); }, ['system: wall20 wall21 wall22', 'zone: wall21']],
    ['the relation deleted', (view) => { view.deleteEntity(40); }, ['zone: wall21']],
    ['the relation holds other elements', (view) => { view.setAttribute(40, 'RelatedObjects', '(#22)'); view.setPositionalAttribute(40, 4, ['#22']); }, ['system: wall22', 'zone: wall21']],
    ['the relation points at the zone', (view) => { view.setPositionalAttribute(40, 6, '#31'); }, ['zone: wall20 wall21']],
    ['an element deleted', (view) => { view.deleteEntity(21); }, ['system: wall20']],
    ['a new system', (view) => { assign(view, 91, view.createEntity('IFCSYSTEM', [guid(92), null, 'new', null, null]).expressId, 20); },
      ['new: wall20', 'system: wall20 wall21', 'zone: wall21']],
    ['a relation added and taken back', (view) => { view.deleteEntity(assign(view, 90, 30, 22)); }, ['system: wall20 wall21', 'zone: wall21']],
  ];
  for (const [name, edit, expected] of edits) {
    it(`edited, ${name}: in a full export, and in a changes-only file over the source`, async () => {
      const store = await model('IFC4');
      const view = viewOf(store);
      edit(view);
      const run = (options: Ifc5ExportOptions) => new Ifc5Exporter(store, null, view).export(options);
      expect(groups(await readIfcx(run({}).content))).toEqual(expected);
      expect(groups(await readIfcx(run({ applyMutations: false }).content))).toEqual(edits[0][2]);

      const source = new Ifc5Exporter(store).export().content;
      const created = view.getNewEntities().map(({ expressId }) => expressId);
      const changes = run({ changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set(created) });
      const over = await parseFederatedIfcx([{ name: 'source', buffer: bytesOf(source) }, { name: 'changes', buffer: bytesOf(changes.content) }]);
      // The deletion is outside the selection of created elements, so no tombstone is written for it (#14757).
      expect(groups(over)).toEqual(name === 'an element deleted' ? edits[0][2] : expected);
      expect(changes.stats.groupMembersLeftOut).toEqual([]);
    });
  }

  it('changes only: an opening or a type in a system gets no node, and the result names it', async () => {
    const store = await step('IFC4', rooted(20, 'IFCWALL', 'wall', 9), rooted(23, 'IFCOPENINGELEMENT', 'opening', 9), rooted(24, 'IFCWALLTYPE', 'type', 10),
      rooted(30, 'IFCSYSTEM', 'system', 5));
    const view = viewOf(store);
    const relation = assign(view, 90, 30, 20, 23, 24);
    const { content, stats } = new Ifc5Exporter(store, null, view).export({ changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([relation]) });
    const { data } = JSON.parse(content) as { data: { path?: string; attributes?: Record<string, unknown> }[] };
    expect(data.filter(({ path }) => typeof path !== 'string')).toEqual([]);
    expect(data.filter(({ attributes }) => attributes?.['bsi::ifc::system::partofsystem'])).toHaveLength(1);
    const source = new Ifc5Exporter(store).export().content;
    expect(groups(await parseFederatedIfcx([{ name: 'source', buffer: bytesOf(source) }, { name: 'changes', buffer: bytesOf(content) }]))).toEqual(['system: wall']);
    expect(stats.leftOutElements).toEqual([
      { entityId: 23, type: 'IFCOPENINGELEMENT', name: 'opening', reason: 'opening' }, { entityId: 24, type: 'IFCWALLTYPE', name: 'type', reason: 'changed-type' }]);
  });

  it('changes only: names a plain group whose members changed, and no other', async () => {
    const store = await model('IFC4');
    const view = viewOf(store);
    view.setAttribute(20, 'Description', 'edited');
    const run = () => new Ifc5Exporter(store, null, view).export({ changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([20]) }).stats.groupMembersLeftOut;
    expect(run()).toEqual([]);
    assign(view, 90, 32, 22);
    expect(names(run())).toEqual(['group']);
  });
});
