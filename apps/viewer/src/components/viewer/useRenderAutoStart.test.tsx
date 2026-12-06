/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { after, afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import {
  __resetPhotorealStartForTests, notePhotorealPanelOpening, publishPhotorealStatus, photorealPanelOpening, photorealRequested, requestPhotorealStart, stopPhotorealLazily,
} from '@/lib/photoreal/photoreal-state';
import { useRenderAutoStart } from './useRenderAutoStart.js';

const originalState = useViewerStore.getState();
after(() => { useViewerStore.setState(originalState, true); });
afterEach(async () => {
  cleanup();
  // An unmounted panel stops rendering one tick later; let that land here,
  // not inside the next test.
  await new Promise((resolve) => setTimeout(resolve, 0));
  __resetPhotorealStartForTests();
});

function Probe({ available }: { available: boolean }) {
  useRenderAutoStart(available);
  return null;
}

describe('Render panel automatic start (#12386)', () => {
  it('waits for a model and a Render host before starting', () => {
    useViewerStore.setState({ models: new Map() });
    render(<Probe available />);
    assert.equal(photorealRequested(), false, 'no model: nothing to start');
    cleanup();
    useViewerStore.setState(fixtureModels(fixtureModel('m1')));
    render(<Probe available={false} />);
    assert.equal(photorealRequested(), false, 'no Render host: nothing to start');
  });

  it('starts when shown and stops when the panel goes away, however it closes', async () => {
    useViewerStore.setState(fixtureModels(fixtureModel('m1')));
    render(<Probe available />);
    assert.equal(photorealRequested(), true);
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(photorealRequested(), false);
  });

  it('starts itself when the ribbon opened it: the mount clears the opening mark first', () => {
    useViewerStore.setState(fixtureModels(fixtureModel('m1')));
    notePhotorealPanelOpening();
    render(<Probe available />);
    assert.equal(photorealPanelOpening(), false, 'the mount cleared the opening mark');
    // So this is the panel's own start request.
    assert.equal(photorealRequested(), true);
  });

  it('ends the automatic start once the panel button is used, even if that choice never rendered', async () => {
    useViewerStore.setState(fixtureModels(fixtureModel('m1')));
    const panel: { makeAvailable?: () => void; settle?: () => void } = {};
    function Switchable() {
      const [available, setAvailable] = useState(false);
      panel.makeAvailable = () => setAvailable(true);
      panel.settle = useRenderAutoStart(available);
      return null;
    }
    render(<Switchable />);
    // A manual Render then Stop while that start was loading: nothing rendered.
    panel.settle?.();
    act(() => { panel.makeAvailable?.(); });
    assert.equal(photorealRequested(), false, 'the automatic start does not come back');
  });

  it('still starts on its own in the same situation without a button press', async () => {
    useViewerStore.setState(fixtureModels(fixtureModel('m1')));
    const panel: { makeAvailable?: () => void } = {};
    function Switchable() {
      const [available, setAvailable] = useState(false);
      panel.makeAvailable = () => setAvailable(true);
      useRenderAutoStart(available);
      return null;
    }
    render(<Switchable />);
    act(() => { panel.makeAvailable?.(); });
    assert.equal(photorealRequested(), true);
  });

  it('starts an instanced-only model: readiness does not look at meshes', () => {
    // Server instancing publishes shared geometry with no flat meshes.
    const instancedOnly = { ...fixtureModel('m1'), geometryResult: { meshes: [], instancedGeometryAabbs: new Map([[7, {}]]) } };
    useViewerStore.setState({
      ...fixtureModels(instancedOnly as unknown as Parameters<typeof fixtureModels>[0]),
      geometryResult: (instancedOnly as { geometryResult: unknown }).geometryResult as never,
    });
    render(<Probe available />);
    assert.equal(photorealRequested(), true);
  });

  it('a panel re-docked while its start still loads takes the try over, so an empty reply still retries later', async () => {
    useViewerStore.setState({ ...fixtureModels(fixtureModel('m1')), hiddenEntities: new Set<number>() });
    const replies: ((outcome: 'empty') => void)[] = [];
    // Like the host: it reads as rendering while the session loads, before it knows the scene is empty.
    const slowEmptyStart = () => {
      publishPhotorealStatus(true, true);
      return new Promise<'empty'>((resolve) => { replies.push(resolve); });
    };
    function Panel() {
      useRenderAutoStart(true, slowEmptyStart);
      return null;
    }
    // Moving Render between pane slots remounts its panel, as a StrictMode replay does.
    const dock: { move?: () => void } = {};
    function Pane() {
      const [slot, setSlot] = useState('main');
      dock.move = () => setSlot('secondary');
      return <Panel key={slot} />;
    }
    const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    render(<Pane />);
    act(() => { dock.move?.(); });
    assert.equal(replies.length, 1, 'one start across the re-dock');
    await act(async () => {
      publishPhotorealStatus(true, false);
      replies[0]('empty');
    });
    await flush();
    act(() => { useViewerStore.setState({ hiddenEntities: new Set([1]) }); });
    await flush();
    assert.equal(replies.length, 2, 'the re-docked panel retried on the visibility change');
    await act(async () => {
      publishPhotorealStatus(true, false);
      replies[1]('empty');
    });
    await flush();
  });

  it('a panel closed and reopened before its start settles starts afresh instead of taking over the cancelled try', async () => {
    useViewerStore.setState(fixtureModels(fixtureModel('m1')));
    const replies: ((outcome: 'cancelled' | 'empty') => void)[] = [];
    const slowStart = () => {
      publishPhotorealStatus(true, true);
      return new Promise<'cancelled' | 'empty'>((resolve) => { replies.push(resolve); });
    };
    function Panel() {
      useRenderAutoStart(true, slowStart);
      return null;
    }
    const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    render(<Panel />);
    cleanup();
    await flush(); // the closed panel's stop lands and cancels its start
    publishPhotorealStatus(true, false);
    render(<Panel />);
    await flush();
    assert.equal(replies.length, 2, 'the reopened panel asked for its own start');
    await act(async () => {
      replies[0]('cancelled');
      publishPhotorealStatus(true, false);
      replies[1]('empty');
    });
    await flush();
  });

  it('a Stop survives re-docking the open panel; closing and reopening it starts afresh', async () => {
    useViewerStore.setState({ ...fixtureModels(fixtureModel('m1')), hiddenEntities: new Set<number>() });
    const tries: unknown[] = [];
    const emptyStart = async () => { tries.push(1); return 'empty' as const; };
    const panel: { press?: () => void } = {};
    function Panel() {
      const settle = useRenderAutoStart(true, emptyStart);
      panel.press = () => { settle(); stopPhotorealLazily(); };
      return null;
    }
    const dock: { move?: () => void } = {};
    function Pane() {
      const [slot, setSlot] = useState('main');
      dock.move = () => setSlot((current) => (current === 'main' ? 'secondary' : 'main'));
      return <Panel key={slot} />;
    }
    const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    render(<Pane />);
    await flush();
    assert.equal(tries.length, 1);
    act(() => { panel.press?.(); }); // Stop
    act(() => { dock.move?.(); });
    await flush();
    act(() => { useViewerStore.setState({ hiddenEntities: new Set([1]) }); });
    await flush();
    assert.equal(tries.length, 1, 'the re-docked panel kept the Stop');
    cleanup();
    await flush(); // closed: the next panel is a new session
    render(<Pane />);
    await flush();
    assert.equal(tries.length, 2, 'reopening starts afresh');
  });

  describe('after an empty start, through the panel button (component level)', () => {
    function setup() {
      useViewerStore.setState({ ...fixtureModels(fixtureModel('m1')), hiddenEntities: new Set<number>() });
      const tries: unknown[] = [];
      const emptyStart = async (options?: { quietWhenEmpty?: boolean }) => { tries.push(options); return 'empty' as const; };
      const panel: { press?: () => void } = {};
      // The Render panel's header button, as RenderPanel wires it.
      function Panel() {
        const settle = useRenderAutoStart(true, emptyStart);
        panel.press = () => {
          settle();
          if (photorealRequested()) stopPhotorealLazily(); else void requestPhotorealStart();
        };
        return null;
      }
      render(<Panel />);
      return { tries, panel };
    }
    const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    it('Render then Stop keeps rendering off when visibility changes later', async () => {
      const { tries, panel } = setup();
      await flush();
      assert.equal(tries.length, 1, 'the automatic start tried once and found nothing to trace');
      act(() => { panel.press?.(); }); // Render
      act(() => { panel.press?.(); }); // Stop
      await flush();
      act(() => { useViewerStore.setState({ hiddenEntities: new Set([1]) }); });
      await flush();
      assert.equal(tries.length, 1, 'no automatic retry after an explicit choice');
      assert.equal(photorealRequested(), false);
    });

    it('without a press, the empty start retries when visibility changes', async () => {
      const { tries } = setup();
      await flush();
      act(() => { useViewerStore.setState({ hiddenEntities: new Set([1]) }); });
      await flush();
      assert.equal(tries.length, 2);
    });
  });
});
