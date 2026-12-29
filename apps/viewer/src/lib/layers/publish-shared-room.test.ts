/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What everybody has of a member that a session in a shared room deleted
 * (#14827), after its edits were published, also more than once: gone, if
 * anybody had it from the file, from the room or from an earlier layer.
 * Otherwise only this session ever had it, and the value of others stays.
 */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createCollabSession, createEntity, deleteAttribute, setAttribute } from '@ifc-lite/collab';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { computeLayerId, type IfcxFile } from '@ifc-lite/ifcx';
import { extractStackState } from '@ifc-lite/merge';
import { MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import { BrowserLayerStore } from './browser-store.js';
import { publishCollabDraft, publishViewerDraft } from './publish.js';

const V5A = 'bsi::ifc::v5a::', WALL = 'wall-guid-1', ID = 7, { Real } = PropertyValueType, { Count } = QuantityType;
const PSET = 'Pset_WallCommon', QSET = 'Qto_WallBaseQuantities', NAMES = ['A', 'B'];
const KEYS = [PSET, QSET].flatMap(set => NAMES.map(name => `${set}::${name}`));
type Values = Record<string, number>;
let models = 0, publishes = 0;
const open: Array<{ dispose(): void }> = [];
// An open session keeps the test process alive.
afterEach(() => { for (const session of open.splice(0)) session.dispose(); });

function layer(values: Values): IfcxFile {
  const attributes = { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, ...Object.fromEntries(Object.entries(values).map(([key, value]) => [V5A + key, value])) };
  const file: IfcxFile = {
    header: { id: '', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'colleague', timestamp: '2026-07-11T00:00:00Z' },
    imports: [], schemas: {}, data: [{ path: WALL, attributes }],
  };
  return { ...file, header: { ...file.header, id: computeLayerId(file) } };
}

/** `inFile` is in the loaded stack. `others` gave their values elsewhere, and nobody here has seen them. No layer of this session loads. */
async function room(inFile: Values = {}, others: Values = {}) {
  const base = layer(inFile), store = await BrowserLayerStore.open(), modelId = `room-${models += 1}`;
  store.storeLayer(base);
  const rowsOf = (set: string) => Object.entries(inFile).filter(([key]) => key.startsWith(`${set}::`)).map(([key, value]) => ({ name: key.slice(set.length + 2), value }));
  const view = new MutablePropertyView(null, modelId), pending: Mutation[] = [];
  view.setOnDemandExtractor(id => (id === ID && rowsOf(PSET).length > 0 ? [{ name: PSET, globalId: 'g', properties: rowsOf(PSET).map(row => ({ ...row, type: Real })) }] : []));
  view.setQuantityExtractor(id => (id === ID && rowsOf(QSET).length > 0 ? [{ name: QSET, quantities: rowsOf(QSET).map(row => ({ ...row, type: Count })) }] : []));
  const session = await createCollabSession({ roomId: modelId, user: { id: 'u', name: 'u' }, provider: 'memory' });
  open.push(session);
  createEntity(session.doc, WALL, { ifcClass: 'IfcWall' });
  for (const [key, value] of Object.entries(inFile)) setAttribute(session.doc, WALL, V5A + key, value);
  const baseline = session.captureDocState();
  const listed = (): Values => Object.fromEntries([
    ...view.getForEntity(ID).flatMap(set => set.properties.map(row => [`${set.name}::${row.name}`, row.value as number])),
    ...view.getQuantitiesForEntity(ID).flatMap(set => set.quantities.map(row => [`${set.name}::${row.name}`, row.value])),
  ]);
  /** Members that others have, or may have, from here. The reference: it knows no records. */
  const given = new Set(Object.keys(inFile)), fromRoom: Values = {};
  let inRoom = listed();
  const mirror = () => {
    const now = listed();
    for (const key of Object.keys(inRoom)) if (!(key in now)) deleteAttribute(session.doc, WALL, V5A + key);
    for (const [key, value] of Object.entries(now)) if (inRoom[key] !== value) setAttribute(session.doc, WALL, V5A + key, value);
    inRoom = now;
  };
  const common = () => ({ store, stackFiles: [base], authorPrincipal: 'me', refName: 'local', intent: `edit ${publishes += 1}` });
  return {
    view, pending, listed,
    edit(record: Mutation | null) { if (record) pending.push(record); mirror(); },
    write(key: string, value: number) {
      const [set, name] = key.split('::');
      this.edit(set === PSET ? view.setProperty(ID, set, name, value, Real) : view.setQuantity(ID, set, name, value, Count));
    },
    remove(key: string) {
      const [set, name] = key.split('::');
      this.edit(set === PSET ? view.deleteProperty(ID, set, name) : view.deleteQuantity(ID, set, name));
    },
    create(set: string, values: Values) {
      const rows = Object.entries(values);
      this.edit(set === PSET ? view.createPropertySet(ID, set, rows.map(([name, value]) => ({ name, value, type: Real })))
        : view.createQuantitySet(ID, set, rows.map(([name, value]) => ({ name, value, quantityType: Count }))));
    },
    drop(set: string) { this.edit(set === PSET ? view.deletePropertySet(ID, set) : view.deleteQuantitySet(ID, set)); },
    /** Somebody else in the room writes it: this view shows it, and no record says so. */
    receive(key: string, value: number) {
      const [set, name] = key.split('::');
      if (set === PSET) view.setProperty(ID, set, name, value, Real, undefined, true); else view.setQuantity(ID, set, name, value, Count, undefined, true);
      given.add(key); fromRoom[key] = value; mirror();
    },
    publish() {
      publishViewerDraft({ ...common(), mutations: pending, pathOf: id => (id === ID ? WALL : undefined) });
      for (const key of Object.keys(listed())) given.add(key);
    },
    async publishSession() {
      await publishCollabDraft({ ...common(), doc: session.doc, baseline, hybrid: true, modelIds: [modelId] });
      for (const key of Object.keys(listed())) given.add(key);
    },
    /** `[what everybody has, what they should have]` of the members that this session does not show. */
    absent(): [Record<string, unknown>, Record<string, unknown>] {
      const mine = (store.getRef('local')?.layers ?? []).map(id => store.loadLayer(id));
      const all: Record<string, unknown> = Object.assign({}, ...(extractStackState([base, layer({ ...others, ...fromRoom }), ...mine]).get(WALL)?.components.values() ?? []));
      const keys = KEYS.filter(key => !(key in listed()));
      return [Object.fromEntries(keys.map(key => [key, all[V5A + key]])), Object.fromEntries(keys.map(key => [key, given.has(key) ? undefined : others[key]]))];
    },
    /** One more edit, so that the last publish has something to say. */
    mark() { this.edit(view.setProperty(ID, 'Pset_Other', 'Mark', 1, Real)); },
  };
}

const [P, Q] = [KEYS[0], KEYS[2]];

describe('a session in a shared room that publishes deleted members (#14827)', () => {
  it('deletes a value of the room that it deleted, wrote again and deleted again', async () => {
    for (const key of [P, Q]) for (const again of ['write', 'create'] as const) for (const first of ['remove', 'drop'] as const) {
      const [set, name] = key.split('::'), mine = await room();
      mine.receive(key, 60);
      if (first === 'remove') mine.remove(key); else mine.drop(set);
      if (again === 'write') mine.write(key, 90); else mine.create(set, { [name]: 90 });
      mine.remove(key); mine.mark(); mine.publish();
      const [everybody, expected] = mine.absent();
      assert.deepEqual(everybody, expected, `${key}, ${first}, ${again}`);
    }
  });

  it('deletes a value of the room under the name that a renamed property had for a while', async () => {
    const mine = await room(), rename = (from: string, to: string) => {
      const known = mine.view.getMutations().length;
      mine.view.renameProperty([ID], { psetName: PSET, propName: from }, { psetName: PSET, propName: to });
      for (const record of mine.view.getMutations().slice(known)) mine.edit(record);
    };
    mine.receive(P, 60); mine.remove(P);
    mine.write(`${PSET}::B`, 90); rename('B', 'A'); rename('A', 'C');
    mine.mark(); mine.publish();
    assert.equal(mine.absent()[0][P], undefined);
  });

  it('deletes a value that a session layer has which was stored but not loaded', async () => {
    for (const key of [P, Q]) {
      const mine = await room({}, { [key]: 30 });
      mine.write(key, 90); await mine.publishSession();
      mine.remove(key); mine.mark(); mine.publish();
      assert.equal(mine.absent()[0][key], undefined, key);
    }
  });

  it('gives everybody what the reference says after random edits, room edits and publishes', async () => {
    let seed = 20261226;
    const next = (count: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % count; };
    let value = 100;
    for (let index = 0; index < 600; index++) {
      const some = (chance: number): Values => Object.fromEntries(KEYS.filter(() => next(chance) === 0).map(key => [key, value += 1]));
      const inFile = some(4), mine = await room(inFile, some(2)), steps = [`sequence ${index}, file ${JSON.stringify(inFile)}`];
      for (let left = 2 + next(7); left > 0; left--) {
        const key = KEYS[next(4)], set = key.split('::')[0], step = next(14);
        if (step < 4) { steps.push(`write ${key}`); mine.write(key, value += 1); }
        else if (step < 8) { steps.push(`remove ${key}`); mine.remove(key); }
        else if (step < 10) { steps.push(`receive ${key}`); mine.receive(key, value += 1); }
        else if (step === 10) { steps.push(`create ${key}`); mine.create(set, { [key.split('::')[1]]: value += 1 }); }
        else if (step === 11) { steps.push(`drop ${set}`); mine.drop(set); }
        else { steps.push(step === 12 ? 'publish' : 'publish session'); mine.mark(); if (step === 12) mine.publish(); else await mine.publishSession(); }
      }
      mine.mark(); mine.publish();
      const [everybody, expected] = mine.absent();
      assert.deepEqual(everybody, expected, steps.join(', '));
    }
  });
});
