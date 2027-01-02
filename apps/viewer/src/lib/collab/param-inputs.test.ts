/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { fixtureModel } from '../../test/store-fixture.js';
import { registerEntityMaps } from './entity-paths.js';
import { roomSlotRef } from './model-slot-ref.js';
import type { RoomEntityTarget } from './mutation-bridge.js';
import * as remote from './remote-apply.js';
import { collabAttemptApis } from './session-attempt.js';

const diameter = 'ifcxparam::value::org.example::test.valve::diameter';
const length = 'ifcxparam::value::org.example::test.valve::length';
const material = 'ifcxparam::value::org.example::test.valve::material';
const name = 'bsi::ifc::prop::Name';
const target = { modelId: 'valves', path: 'valve', expressId: 1 };
const result = (attributes: Record<string, unknown>) => ({
  applied: [{ op: 'set_inputs' as const, path: target.path }],
  nodes: [
    { path: 'other', attributes: { [diameter]: 999 } },
    { path: target.path, attributes, children: { Body: 'baked' } },
    { path: 'baked', attributes: { 'usd::usdgeom::mesh': {} } },
  ],
});

async function room(t: TestContext) {
  const session = await collab.createCollabSession({ roomId: 'test', user: { id: 'a', name: 'A' }, provider: 'memory' });
  t.after(() => session.dispose());
  const slots = new Map([['valves', roomSlotRef(0)], ['other', roomSlotRef(1)]]);
  const models = new Map<string, ReturnType<typeof fixtureModel>>();
  const owners = new Map<string, RoomEntityTarget>();
  for (const [id, slot] of slots) {
    const model = fixtureModel(id);
    const store = model.ifcDataStore!;
    const path = collab.prefixPathForSlot(slot, target.path);
    collab.createEntity(session.doc, path, { attributes: { [diameter]: 0.16 } });
    registerEntityMaps(store, new Map([[1, path]]), new Map([[path, 1]]));
    models.set(id, model);
    owners.set(path, { modelId: id, store });
  }
  const state = { models, mutationViews: new Map(), collabRoomModels: slots, collabRoomId: session.roomId,
    collabSession: session, collabDraftBaseline: session.captureDocState(), canCollabEdit: () => true };
  const branch = await collab.forkSession(session, { name: 'peer' });
  t.after(() => branch.session.dispose());
  const generic: unknown[] = [];
  const detach = remote.attachRemoteApply(collabAttemptApis(collab).doc, session, path => owners.get(path) ?? null, {
    onAttribute: (model, id, key, value) => generic.push([model, id, key, value]),
    onProperty: () => assert.fail(), onPropertyDelete: () => assert.fail(),
    isLocallyDeleted: () => false, onRejectedWrite: reason => assert.fail(reason),
  });
  t.after(detach);
  const frames: remote.RoomInputSnapshot[] = [];
  assert.equal(typeof remote.attachRoomInputs, 'function');
  const binding = remote.attachRoomInputs(collab, () => state, target, [diameter, length, material], frame => frames.push(frame));
  assert.ok(binding);
  t.after(binding.dispose);
  return { binding, session, state, generic, frames, peer: branch.session.doc, send: () => collab.mergeBranch(session, branch) };
}

it('projects only explicit raw opinions as one room undo step, including local undo and redo snapshots', async t => {
  const { binding, session, state, frames } = await room(t);
  const edit = binding.capture([diameter], () => true)!;
  assert.ok(edit.install(result({ [diameter]: 0.21, [length]: 9, [name]: 'ignore', 'ifcxparam::derived': {} })));
  assert.equal(edit.install(result({ [diameter]: 0.99 })), false);
  await Promise.resolve();
  assert.deepEqual(collab.extractMinimalLayer(session.doc, state.collabDraftBaseline).data,
    [{ path: '/m0/valve', attributes: { [diameter]: 0.21 } }]);
  const next = binding.capture([diameter, length], () => true)!;
  assert.ok(next.install(result({ [diameter]: 0.22, [length]: 0.4 })));
  await Promise.resolve();
  assert.equal(frames[0].isCurrent(), false);
  assert.ok(session.undo());
  await Promise.resolve();
  assert.ok(session.redo());
  await Promise.resolve();
  assert.deepEqual(frames.map(frame => frame.opinions), [
    { [diameter]: 0.21 }, { [diameter]: 0.22, [length]: 0.4 },
    { [diameter]: 0.21 }, { [diameter]: 0.22, [length]: 0.4 },
  ]);
});

it('routes registered changes and deletes, preserving ordinary keys, other slots and unbound consumers', async t => {
  const { binding, peer, send, generic, frames } = await room(t);
  const unbound = 'ifcxparam::value::org.example::test.valve::other';
  collab.setAttribute(peer, '/m0/valve', length, 0.45);
  collab.setAttribute(peer, '/m0/valve', unbound, 0.7);
  collab.setAttribute(peer, '/m0/valve', name, 'Valve A');
  collab.setAttribute(peer, '/m1/valve', length, 0.8);
  send();
  await Promise.resolve();
  assert.deepEqual(frames.map(f => f.opinions), [{ [diameter]: 0.16, [length]: 0.45 }]);
  assert.deepEqual(generic, [
    ['valves', 1, unbound, 0.7], ['valves', 1, name, 'Valve A'], ['other', 1, length, 0.8],
  ]);
  const stale = binding.capture([diameter], () => true)!;
  collab.deleteAttribute(peer, '/m0/valve', length);
  send();
  assert.equal(stale.install(result({ [diameter]: 7 })), false);
  await Promise.resolve();
  assert.deepEqual(frames[1].opinions, { [diameter]: 0.16 });
  binding.dispose();
  assert.equal(frames[1].isCurrent(), false);
  collab.setAttribute(peer, '/m0/valve', diameter, 0.3);
  send();
  await Promise.resolve();
  assert.equal(frames.length, 2);
  assert.deepEqual(generic.at(-1), ['valves', 1, diameter, 0.3]);
});

it('rejects partial invalid batches, stale owners and stale drafts', async t => {
  const { binding, state, session, frames, generic, peer, send } = await room(t);
  const original = session.captureDocState();
  assert.equal(binding.capture([name], () => true), null);
  const invalid = binding.capture([diameter, length], () => true)!;
  assert.throws(() => invalid.install(result({ [diameter]: 0.25, [length]: NaN })), /Invalid input/);
  assert.deepEqual(session.captureDocState(), original);
  let current = true;
  const stale = binding.capture([diameter], () => current)!;
  current = false;
  assert.equal(stale.install(result({ [diameter]: 0.31 })), false);
  const beforePublish = binding.snapshot();
  state.collabDraftBaseline = session.captureDocState();
  assert.equal(beforePublish.isCurrent(), false);
  const edit = binding.capture([diameter], () => true)!;
  state.models.set('valves', fixtureModel('valves'));
  assert.equal(edit.install(result({ [diameter]: 0.31 })), false);
  assert.deepEqual(session.captureDocState(), original);
  collab.setAttribute(peer, '/m0/valve', length, 0.6);
  send();
  await Promise.resolve();
  assert.deepEqual(generic, [['valves', 1, length, 0.6]]);
  assert.equal(frames.length, 0);
});

it('cancels a pending rebake when the room is disposed', async t => {
  const { binding, session, frames } = await room(t);
  assert.ok(binding.capture([diameter], () => true)!.install(result({ [diameter]: 0.23 })));
  session.dispose();
  await Promise.resolve();
  assert.equal(frames.length, 0);
  assert.equal(binding.snapshot().isCurrent(), false);
});

it('refuses the whole batch if a material reference would point outside the room draft', async t => {
  const { binding, session, frames } = await room(t);
  const original = session.captureDocState();
  const edit = binding.capture([diameter, material], () => true)!;
  const batch = result({ [diameter]: 0.23, [material]: { ref: 'new-finish' } });
  const nodes = [...batch.nodes, { path: 'new-finish', attributes: { 'bsi::ifc::material': { code: 'Copper' } } }];
  assert.throws(() => edit.install({ ...batch, nodes }), /material/i);
  await Promise.resolve();
  assert.deepEqual(session.captureDocState(), original);
  assert.equal(frames.length, 0);
});

it('#15910 checks material references in the edited slot before writing any inputs', async t => {
  const { binding, session, frames, peer, send } = await room(t);
  const attributes = { 'bsi::ifc::material': { code: 'Copper' } };
  collab.createEntity(peer, '/m0/finish', { attributes });
  collab.createEntity(peer, '/m1/finish', { attributes });
  send();
  const keys = [diameter, material];
  const batch = result({ [diameter]: 0.23, [material]: { ref: 'finish' } });
  // A same-path node in the local delta would not be shared with peers.
  const staged = { ...batch, nodes: [...batch.nodes, { path: 'finish', attributes }] };
  assert.throws(() => binding.capture(keys, () => true)!.install(staged), /material/i);
  assert.ok(binding.capture(keys, () => true)!.install(batch));
  await Promise.resolve();
  assert.equal(frames.length, 1);
  assert.ok(session.undo());
  await Promise.resolve();
  assert.ok(collab.deleteEntity(peer, '/m0/finish'));
  send();
  assert.ok(collab.getEntity(session.doc, '/m1/finish'));
  const original = session.captureDocState();
  const edit = binding.capture(keys, () => true)!;
  assert.throws(() => edit.install(batch), /material/i);
  await Promise.resolve();
  assert.deepEqual(session.captureDocState(), original);
  assert.equal(frames.length, 2);

  collab.createEntity(peer, '/m0/finish', { attributes: { [name]: 'Replacement' } });
  send();
  assert.ok(collab.getEntity(session.doc, '/m0/finish'));
  assert.throws(() => binding.capture(keys, () => true)!.install(batch), /material/i);
});
