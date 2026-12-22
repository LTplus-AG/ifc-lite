/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act, useLayoutEffect } from 'react';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render.js';
import { useLoadErrorCard, type LoadErrorCardState } from './useLoadErrorCard';

const message = 'Could not load the model';

function reportFailure(retry: () => void) {
  const { setError, setLastLoadRetry } = useViewerStore.getState();
  setError(message);
  setLastLoadRetry(retry);
}

function Probe({ onCommit }: { onCommit: (card: LoadErrorCardState) => void }) {
  const card = useLoadErrorCard();
  useLayoutEffect(() => {
    onCommit(card);
  }, [card, onCommit]);
  return null;
}

afterEach(() => {
  cleanup();
  useViewerStore.getState().setError(null);
});

for (const action of ['retry', 'dismiss'] as const) {
  it(`#13381 a rendered card cannot ${action} a replacement with the same message`, (t) => {
    const firstRetry = t.mock.fn();
    const nextRetry = t.mock.fn();
    reportFailure(firstRetry);

    const first = useViewerStore.getState();
    // Zustand's hook reads through its internal store API. Simulate a newer
    // failure arriving before a separate imperative read in the same render.
    const readLiveState = t.mock.method(useViewerStore, 'getState', () => ({
      ...first, loadErrorSeq: first.loadErrorSeq + 1, lastLoadRetry: nextRetry,
    }));
    const commits: LoadErrorCardState[] = [];
    try {
      render(<Probe onCommit={(card) => commits.push(card)} />);
    } finally {
      readLiveState.mock.restore();
    }

    const oldCard = commits.at(-1);
    assert.ok(oldCard);
    assert.equal(oldCard.error, message);
    assert.equal(oldCard.canRetry, true);
    act(() => reportFailure(nextRetry));
    const currentCard = commits.at(-1);
    assert.ok(currentCard);
    assert.equal(currentCard.error, message);
    assert.equal(currentCard.canRetry, true);

    act(() => oldCard[action]());
    assert.equal(firstRetry.mock.callCount(), 0);
    assert.equal(nextRetry.mock.callCount(), 0);
    assert.equal(useViewerStore.getState().error, message);

    act(() => {
      currentCard.retry();
      currentCard.retry();
    });
    assert.equal(firstRetry.mock.callCount(), 0);
    assert.equal(nextRetry.mock.callCount(), 1);
    assert.equal(useViewerStore.getState().error, null);
  });
}
