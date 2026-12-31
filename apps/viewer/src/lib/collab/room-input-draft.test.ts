/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import { it, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import * as collab from '@ifc-lite/collab';
import type { IfcxFile, ParamWriterHost } from '@ifc-lite/ifcx';
import { fixtureModel } from '../../test/store-fixture.js';
import { registerEntityMaps } from './entity-paths.js';
import { LEGACY_ROOM_SLOT } from './model-slot-ref.js';
import * as remote from './remote-apply.js';

const length = 'ifcxparam::value::org.example::hardware.lever-handle::leverLength';
const projection = 'ifcxparam::value::org.example::hardware.lever-handle::projection';

// The public writer still resolves the pinned sample, checks inputs and creates its layer.
// Give the geometry and value stages a shared stamp and a measurable triangle.
function host(): ParamWriterHost {
  const sourceHash = 'sha256-' + '1'.repeat(64);
  return {
    id: 'fixture@1.0.0',
    values: async () => ({ status: 'ok', sourceHash, derived: {}, properties: {} }),
    evaluator: {
      async evaluate({ valuesJson }) {
        const values: { leverLength: number; projection: number } = JSON.parse(valuesJson);
        return {
          status: 'ok', sourceHash, records: { representations: { Body: [{}] } },
          meshes: [{ name: 'Body', indices: new Uint32Array([0, 1, 2]),
            positions: new Float64Array([0, 0, 0, values.leverLength, 0, 0, 0, values.projection, 0]) }],
        };
      },
    },
  };
}

async function fixture(t: TestContext) {
  const file: IfcxFile = JSON.parse(readFileSync(new URL('../../../public/samples/param-slice.ifcx', import.meta.url), 'utf8'));
  const path = file.data.find(node => node.attributes?.[length] !== undefined)!.path;
  const session = await collab.createCollabSession({ roomId: 'handles', user: { id: 'a', name: 'A' }, provider: 'memory' });
  t.after(() => session.dispose());
  session.seed(file);
  const peer = await collab.forkSession(session, { name: 'peer' });
  t.after(() => peer.session.dispose());
  const model = fixtureModel('model');
  registerEntityMaps(model.ifcDataStore!, new Map([[1, path]]), new Map([[path, 1]]));
  const baseline = session.captureDocState();
  return { file, path, session, peer, model, baseline };
}

it('keeps a peer edit during local undo, refuses an obsolete edit and never shares a generated body', async t => {
  const { file, path, session, peer, model, baseline } = await fixture(t);
  let allowed = true, currentStack = true;
  const state = { collabSession: session, collabRoomId: session.roomId, collabDraftBaseline: baseline,
    collabRoomModels: new Map([[model.id, LEGACY_ROOM_SLOT]]), models: new Map([[model.id, model]]),
    mutationViews: new Map(), canCollabEdit: () => allowed };
  const events = new EventEmitter();
  const next = () => once(events, 'bake', { signal: AbortSignal.timeout(5000) });
  const initial = next();
  let liveHosts = 0;
  assert.equal(typeof remote.createRoomInputDraft, 'function');
  const room = remote.createRoomInputDraft(collab, () => state, { modelId: model.id, expressId: 1, path },
    [length, projection], {
      stack: [file], isStackCurrent: () => currentStack,
      createHost() {
        liveHosts++;
        return { ...host(), dispose() { liveHosts--; } };
      },
      onBake(snapshot, { layer }) {
        assert.ok(snapshot.isCurrent());
        const mesh = layer.find(node => node.attributes?.['usd::usdgeom::mesh']);
        events.emit('bake', mesh?.attributes?.['usd::usdgeom::mesh']);
      },
      onError: error => events.emit('error', error),
    });
  assert.ok(room);
  t.after(room.dispose);
  const [before] = await initial;
  assert.ok(before);
  const changed = next();
  assert.ok(await room.beginEdit(() => true).apply({ leverLength: { q: '150', u: 'mm' } }));
  const [longer] = await changed;
  assert.notDeepEqual(longer, before);
  const stale = room.beginEdit(() => true);
  const received = next();
  collab.setAttribute(peer.session.doc, path, projection, 0.085);
  collab.mergeBranch(session, peer);
  const [merged] = await received;
  assert.notDeepEqual(merged, longer);
  assert.equal(await stale.apply({ projection: 0.09 }), false);
  assert.deepEqual(collab.extractMinimalLayer(session.doc, baseline).data,
    [{ path, attributes: { [length]: 0.15, [projection]: 0.085 } }]);
  const undone = next();
  assert.ok(session.undo());
  const [shorter] = await undone;
  assert.notDeepEqual(shorter, before);
  assert.notDeepEqual(shorter, merged);
  assert.deepEqual(collab.extractMinimalLayer(session.doc, baseline).data, [{ path, attributes: { [projection]: 0.085 } }]);
  const redone = next();
  assert.ok(session.redo());
  assert.deepEqual(await redone, [merged]);
  const edit = room.beginEdit(() => true);
  allowed = false;
  assert.equal(await edit.apply({ leverLength: 0.25 }), false);
  assert.equal(collab.getAttribute(session.doc, path, length), 0.15);
  allowed = true;
  const oldStack = room.beginEdit(() => true);
  currentStack = false;
  assert.equal(oldStack.isCurrent(), false);
  assert.equal(await oldStack.apply({ leverLength: 0.25 }), false);
  assert.equal(liveHosts, 0);
});

it('#14706 refreshes a peer edit held across a failed reload without accepting a stale write', async t => {
  const { file, path, session, peer, model, baseline } = await fixture(t);
  const state = { collabSession: session, collabRoomId: session.roomId, collabDraftBaseline: baseline,
    collabRoomModels: new Map([[model.id, LEGACY_ROOM_SLOT]]), models: new Map([[model.id, model]]),
    mutationViews: new Map(), canCollabEdit: () => true };
  const events = new EventEmitter();
  const initial = once(events, 'bake', { signal: AbortSignal.timeout(5000) });
  const frames: unknown[] = [];
  const room = remote.createRoomInputDraft(collab, () => state, { modelId: model.id, expressId: 1, path },
    [length, projection], {
      stack: [file], isStackCurrent: () => true,
      createHost() {
        const worker = host();
        return {
          ...worker,
          async values(request) {
            if (request.values.projection === 0.085) {
              const resume = once(events, 'resume', { signal: AbortSignal.timeout(5000) });
              events.emit('held');
              await resume;
            }
            return worker.values(request);
          },
          dispose() { events.emit('done'); },
        };
      },
      onBake(snapshot) {
        frames.push(snapshot.opinions[projection]);
        events.emit('bake');
      },
      onError: error => events.emit('error', error),
    });
  assert.ok(room);
  t.after(room.dispose);
  await initial;

  collab.setAttribute(session.doc, path, 'bsi::ifc::prop::Name', 'Handle');
  const published = collab.publishLayer(session.doc, {
    baseline, intent: 'Rename', base: null, author: { kind: 'human', principal: 'A' },
  });
  assert.equal(published.opCount, 1);
  state.collabDraftBaseline = session.captureDocState();
  const held = once(events, 'held', { signal: AbortSignal.timeout(5000) });
  collab.setAttribute(peer.session.doc, path, projection, 0.085);
  collab.mergeBranch(session, peer);
  await held;
  const edit = room.beginEdit(() => true);
  // draft-workflow.ts restores the old fork when the load fails before replacing the scene.
  state.collabDraftBaseline = baseline;
  const done = once(events, 'done', { signal: AbortSignal.timeout(5000) });
  events.emit('resume');
  await done;
  await setImmediate(); // allow the writer's completion callback to run
  assert.equal(collab.getAttribute(session.doc, path, projection), 0.085);
  assert.equal(await edit.apply({ projection: 0.09 }), false);
  assert.deepEqual(frames, [0.065, 0.085]);
});

it('#15910 rejects a stack material deleted by a peer before the edit started', async t => {
  const { file, path, session, peer, model, baseline } = await fixture(t);
  const material = 'ifcxparam::value::org.example::hardware.lever-handle::material';
  const ref = file.data.find(n => {
    const value = n.attributes?.['bsi::ifc::material'];
    return value && typeof value === 'object' && 'code' in value && value.code === 'CERAMIC';
  })!.path;
  const state = { collabSession: session, collabRoomId: session.roomId, collabDraftBaseline: baseline,
    collabRoomModels: new Map([[model.id, LEGACY_ROOM_SLOT]]), models: new Map([[model.id, model]]),
    mutationViews: new Map(), canCollabEdit: () => true };
  const room = remote.createRoomInputDraft(collab, () => state, { modelId: model.id, expressId: 1, path },
    [length, material], {
      stack: [file], isStackCurrent: () => true,
      createHost: () => ({ ...host(), dispose() {} }),
      onBake() {}, onError: error => assert.fail(String(error)),
    });
  assert.ok(room);
  t.after(room.dispose);
  assert.ok(collab.deleteEntity(peer.session.doc, ref));
  collab.mergeBranch(session, peer);
  assert.equal(collab.getEntity(session.doc, ref), undefined);
  const before = session.captureDocState();
  await assert.rejects(room.beginEdit(() => true).apply({ leverLength: 0.15, material: { ref } }), /existing material/);
  assert.deepEqual(session.captureDocState(), before);
});
