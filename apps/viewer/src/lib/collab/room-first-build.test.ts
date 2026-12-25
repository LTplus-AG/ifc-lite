/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14858: when the first build of a joined room's model failed, nothing was shown, nothing was said, and no later
 * change was followed. The first describe joins through the viewer's own `startCollab`.
 */

import 'fake-indexeddb/auto';
import { register } from 'node:module';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

register('../../test/collab-session-race-hook.mjs', import.meta.url);

import * as collab from '@ifc-lite/collab';
import type { CollabSession } from '@ifc-lite/collab';
import { useViewerStore } from '@/store';
import { joiner, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { createCoalescingRunner } from './coalescing-runner.js';

const hook = globalThis as { __collabSessionCreated?: (session: CollabSession) => void };
const initial = useViewerStore.getState();
const state = () => useViewerStore.getState();
const wall = (name: string) => `/IfcWall/${name}`;

function roomWith(...walls: string[]): RoomDoc {
  const doc: RoomDoc = collab.createCollabDoc();
  for (const name of walls) collab.createEntity(doc, wall(name), { ifcClass: 'IfcWall' });
  return doc;
}
async function until(done: () => boolean, what: string): Promise<void> {
  for (const end = Date.now() + 20_000; !done();) {
    assert.ok(Date.now() < end, what);
    await new Promise((next) => setTimeout(next, 20));
  }
}

describe('joining a room whose content cannot be read (#14858)', () => {
  afterEach(() => { state().stopCollab(); delete hook.__collabSessionCreated; useViewerStore.setState(initial, true); });

  it('says so, and shows the model with the first change that can be read', async (t) => {
    t.mock.method(console, 'error', () => {});
    let doc!: RoomDoc;
    hook.__collabSessionCreated = (session) => {
      doc = session.doc as RoomDoc;
      roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(roomWith('a')));
      doc.getMap('entities').set('/unreadable', 5 as never);
    };
    await state().startCollab({ roomId: 'first-build', role: 'editor' });
    assert.equal(state().models.size, 0);
    assert.match(String(state().collabGeometryNotice), /^The model of this room could not be shown: .+ tried again with the next change/);
    doc.getMap('entities').delete('/unreadable');
    await until(() => state().models.size === 1, 'the model came with the next change');
    const [model] = state().models.values();
    assert.ok(model.ifcDataStore!.entities.count > 0);
  });
});

describe('a change that arrives during the first build (#14858)', () => {
  /** A joiner whose first build stops in its parse until `go`, following the room as `startCollab` does. */
  async function building(outcome: 'reads' | 'fails') {
    const doc = roomWith('a');
    let go!: () => void, reached!: () => void;
    const parsing = new Promise<void>((resolve) => { reached = resolve; }), held = new Promise<void>((resolve) => { go = resolve; });
    let parses = 0;
    const person = joiner(doc, new collab.MemoryBlobStore(), 'during', { beforeParse: async (call) => {
      parses = call;
      if (call > 1) return;
      reached();
      await held;
      if (outcome === 'fails') throw new Error('unreadable');
    } });
    person.reconstructor.attachLive();
    const first = person.reconstructor.refresh();
    await parsing;
    collab.createEntity(doc, wall('b'), { ifcClass: 'IfcWall' });
    /** How often each of the two walls is in the model on screen. */
    const walls = () => {
      const [model] = person.store.get().models.values(), found = [0, 0];
      for (let id = 0; model && id <= model.maxExpressId; id++) {
        const at = ['a', 'b'].findIndex((name) => model.ifcDataStore!.entities.getGlobalId(id) === wall(name));
        if (at >= 0) found[at]++;
      }
      return found.join();
    };
    return { person, doc, go, first, walls, parses: () => parses };
  }

  for (const outcome of ['reads', 'fails'] as const) {
    it(`is there afterwards, once, when that build ${outcome}`, async (t) => {
      t.mock.method(console, 'error', () => {});
      const { person, go, first, walls, parses } = await building(outcome);
      go();
      await first;
      await until(() => walls() === '1,1', 'both walls are there');
      assert.equal(person.store.get().models.size, 1);
      const settled = parses();
      await new Promise((next) => setTimeout(next, 1000));
      assert.equal(parses(), settled, 'it is not built again without a change');
      person.reconstructor.teardown();
    });
  }

  it('is there also when it was due before that build failed, and nothing is said then', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { person, go, first, walls } = await building('fails');
    // The wait after a change runs out while the first build still runs.
    await new Promise((next) => setTimeout(next, 1000));
    go();
    await first;
    assert.equal(walls(), '1,1');
    assert.deepEqual(person.notices, []);
    person.reconstructor.teardown();
  });

  it('brings nothing back into a room that was left meanwhile, even when it is joined again', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { person, go, first } = await building('reads');
    person.reconstructor.teardown();
    go();
    await first;
    assert.equal(person.store.get().models.size, 0);
  });
});

describe('a file that never could be read (#14858)', () => {
  it('is said not to be shown, and not that its changes are not', async (t) => {
    t.mock.method(console, 'error', () => {});
    const person = joiner(roomWith('a'), new collab.MemoryBlobStore(), 'never', { beforeParse: async () => { throw new Error('unreadable'); } });
    await person.reconstructor.refresh();
    assert.equal(person.store.get().models.size, 0);
    assert.equal(person.notices.length, 1);
    assert.match(person.notices[0], /^The model of this room could not be shown/);
    person.reconstructor.teardown();
  });
});

describe('a runner whose pass fails (#14858)', () => {
  it('throws, but not when a newer pass was asked for and went well', async () => {
    let passes = 0;
    const run = createCoalescingRunner(() => true, async () => { if (++passes % 2 === 1) throw new Error('old'); });
    const first = run();
    assert.equal(await run(), false);
    assert.equal(await first, true);
    assert.equal(passes, 2);
    await assert.rejects(run(), /old/);
  });
});
