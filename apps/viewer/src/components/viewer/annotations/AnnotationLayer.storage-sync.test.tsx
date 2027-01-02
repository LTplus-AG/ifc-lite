/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { act } from 'react';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { AnnotationLayerHost } from '../ViewportLazyHosts.js';

const STORAGE_KEY = 'ifc-lite:annotations:v1';
const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.getState().clearAllAnnotations();
  localStorage.clear();
  for (const item of getToasts()) dismiss(item.id);
  useViewerStore.setState(originalState, true);
});

it('#15622 cross-tab storage events sync into a mounted AnnotationLayerHost that starts empty', () => {
  useViewerStore.setState({ annotations: new Map(), draft: null, selectedAnnotationId: null });
  render(<AnnotationLayerHost />);

  const remoteTabPin = {
    id: 'ann_other_tab',
    position: { x: 1, y: 2, z: 3 },
    note: 'saved in tab A',
    entityExpressId: 10,
    modelId: 'm1',
    createdAt: 1000,
    updatedAt: 1000,
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify([remoteTabPin]));
  act(() => {
    window.dispatchEvent(new window.StorageEvent('storage', { key: STORAGE_KEY, storageArea: localStorage }));
  });

  assert.equal(useViewerStore.getState().annotations.get('ann_other_tab')?.note, 'saved in tab A');

  // Selecting the pin then deleting it in the other tab clears both the pin and stale selection.
  act(() => {
    useViewerStore.getState().selectAnnotation('ann_other_tab');
  });
  localStorage.setItem(STORAGE_KEY, JSON.stringify([]));
  act(() => {
    window.dispatchEvent(new window.StorageEvent('storage', { key: STORAGE_KEY, storageArea: localStorage }));
  });

  assert.equal(useViewerStore.getState().annotations.size, 0);
  assert.equal(useViewerStore.getState().selectedAnnotationId, null);
});

it('#15622 an unsaved pin survives a cross-tab storage sync after a quota failure', (t) => {
  useViewerStore.setState({ annotations: new Map(), draft: null, selectedAnnotationId: null });
  render(<AnnotationLayerHost />);

  const denied = t.mock.method(localStorage, 'setItem', () => {
    throw new DOMException('Quota exceeded', 'QuotaExceededError');
  });
  let unsavedId: string | null = null;
  try {
    act(() => {
      useViewerStore.getState().beginDraft({ x: 5, y: 6, z: 7 }, null, null);
      unsavedId = useViewerStore.getState().commitDraft('unsaved after quota');
    });
  } finally {
    denied.mock.restore();
  }
  assert.ok(unsavedId);

  const otherTabPin = {
    id: 'ann_from_tab_b',
    position: { x: 2, y: 3, z: 4 },
    note: 'from tab B',
    entityExpressId: null,
    modelId: null,
    createdAt: 2000,
    updatedAt: 2000,
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify([otherTabPin]));
  act(() => {
    window.dispatchEvent(new window.StorageEvent('storage', { key: STORAGE_KEY, storageArea: localStorage }));
  });

  assert.equal(useViewerStore.getState().annotations.get(unsavedId)?.note, 'unsaved after quota');
  assert.equal(useViewerStore.getState().annotations.get('ann_from_tab_b')?.note, 'from tab B');
});

it('#15622 one storage event syncs once, whether the pin layer is unmounted or was remounted', () => {
  let syncs = 0;
  useViewerStore.setState({ syncAnnotationsFromStorage: () => { syncs += 1; } });
  const send = (key: string) => act(() => {
    window.dispatchEvent(new window.StorageEvent('storage', { key, storageArea: localStorage }));
  });

  send(STORAGE_KEY);
  assert.equal(syncs, 1, 'no pin layer mounted');

  render(<AnnotationLayerHost />);
  cleanup();
  render(<AnnotationLayerHost />);
  send(STORAGE_KEY);
  assert.equal(syncs, 2, 'remounting adds no listener');

  send('ifc-lite:some-other-key');
  assert.equal(syncs, 2, 'other keys are ignored');
});
