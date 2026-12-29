/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { createAnnotationsSlice, type AnnotationsSlice } from './annotationsSlice.js';

const STORAGE_KEY = 'ifc-lite:annotations:v1';

interface MockStorage extends Storage {
  setItemOverride: ((key: string, value: string) => void) | null;
}

function makeMockStorage(): MockStorage {
  const store = new Map<string, string>();
  const mock: MockStorage = {
    setItemOverride: null,
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      if (mock.setItemOverride) {
        mock.setItemOverride(key, value);
        return;
      }
      store.set(key, String(value));
    },
  };
  return mock;
}

function createTabSlice(): { get: () => AnnotationsSlice } {
  let state: AnnotationsSlice;
  const set = (partial: Partial<AnnotationsSlice> | ((s: AnnotationsSlice) => Partial<AnnotationsSlice>)) => {
    const patch = typeof partial === 'function' ? partial(state) : partial;
    state = { ...state, ...patch };
  };
  const get = () => state;
  state = createAnnotationsSlice(set as never, get as never, {} as never);
  return { get };
}

function clearToasts(): void {
  for (const item of getToasts()) dismiss(item.id);
}

describe('annotationsSlice multi-tab & persistence safety (#15622)', () => {
  const originalLocalStorage = globalThis.localStorage;
  let mockStorage: MockStorage;

  beforeEach(() => {
    mockStorage = makeMockStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: mockStorage,
      configurable: true,
      writable: true,
    });
    clearToasts();
  });

  afterEach(() => {
    clearToasts();
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it('#15622 saving a pin in a second stale tab preserves pins saved in the first tab', () => {
    const tabA = createTabSlice();
    const tabB = createTabSlice();
    assert.equal(tabA.get().annotations.size, 0);
    assert.equal(tabB.get().annotations.size, 0);

    tabA.get().beginDraft({ x: 1, y: 2, z: 3 }, 10, 'm1');
    const idA = tabA.get().commitDraft('check door');
    assert.ok(idA);

    // Tab B still has an empty baseline before saving its own pin.
    tabB.get().beginDraft({ x: 4, y: 5, z: 6 }, 20, 'm1');
    const idB = tabB.get().commitDraft('check duct');
    assert.ok(idB);

    // Reloading Tab A sees both pins.
    const reloadedA = createTabSlice();
    assert.equal(reloadedA.get().annotations.get(idA)?.note, 'check door');
    assert.equal(reloadedA.get().annotations.get(idB)?.note, 'check duct');
    assert.equal(reloadedA.get().annotations.size, 2);
  });

  it('#15622 editing a pin in a stale tab does not resurrect a pin deleted in another tab', () => {
    const seedTab = createTabSlice();
    seedTab.get().beginDraft({ x: 0, y: 0, z: 0 }, 1, 'm1');
    const idDoor = seedTab.get().commitDraft('check door')!;
    seedTab.get().beginDraft({ x: 1, y: 0, z: 0 }, 2, 'm1');
    const idDuct = seedTab.get().commitDraft('check duct')!;

    const tabA = createTabSlice();
    const tabB = createTabSlice();
    tabB.get().selectAnnotation(idDoor);

    // Tab A deletes idDoor.
    tabA.get().removeAnnotation(idDoor);

    // Stale Tab B edits the OTHER pin idDuct — idDoor must stay deleted.
    tabB.get().updateAnnotation(idDuct, 'check duct updated');

    const reloaded = createTabSlice();
    assert.equal(reloaded.get().annotations.has(idDoor), false, 'deleted pin must not resurrect');
    assert.equal(reloaded.get().annotations.get(idDuct)?.note, 'check duct updated');
    assert.equal(tabB.get().selectedAnnotationId, null, 'selection of deleted pin is cleared');
  });

  it('#15622 unreadable storage is left untouched and surfaces a persistence failure toast', () => {
    const corrupt = '{not-valid-json';
    mockStorage.setItem(STORAGE_KEY, corrupt);

    const tab = createTabSlice();
    assert.equal(tab.get().annotations.size, 0);
    assert.equal(mockStorage.getItem(STORAGE_KEY), corrupt);

    tab.get().beginDraft({ x: 1, y: 1, z: 1 }, null, null);
    tab.get().commitDraft('must not clobber corrupt storage');

    assert.equal(mockStorage.getItem(STORAGE_KEY), corrupt, 'unreadable storage must not be overwritten');
    assert.ok(
      getToasts().some((t) => t.type === 'error' && /could not be read/i.test(t.message)),
      `expected unreadable-storage error toast, got ${JSON.stringify(getToasts())}`,
    );

    clearToasts();
    tab.get().clearAllAnnotations();
    assert.equal(mockStorage.getItem(STORAGE_KEY), corrupt, 'clearAllAnnotations must not clobber unreadable storage');
    assert.ok(getToasts().some((t) => t.type === 'error'));
  });

  it('#15622 quota errors (Error and DOMException) surface a storage-full toast instead of failing silently', () => {
    const tab = createTabSlice();
    mockStorage.setItemOverride = () => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    };

    tab.get().beginDraft({ x: 2, y: 3, z: 4 }, null, null);
    tab.get().commitDraft('too large');

    assert.ok(
      getToasts().some((t) => t.type === 'error' && /storage is full/i.test(t.message)),
      `expected quota error toast for DOMException, got ${JSON.stringify(getToasts())}`,
    );

    clearToasts();
    mockStorage.setItemOverride = () => {
      const err = new Error('Quota exceeded');
      err.name = 'NS_ERROR_DOM_QUOTA_REACHED';
      throw err;
    };
    tab.get().beginDraft({ x: 5, y: 6, z: 7 }, null, null);
    tab.get().commitDraft('still too large');
    assert.ok(
      getToasts().some((t) => t.type === 'error' && /storage is full/i.test(t.message)),
      `expected quota error toast for legacy Error, got ${JSON.stringify(getToasts())}`,
    );
  });

  it('#15622 deleting an old pin after a quota failure flushes the unsaved pin instead of dropping it', () => {
    const tab = createTabSlice();
    tab.get().beginDraft({ x: 0, y: 0, z: 0 }, 1, 'm1');
    const idOld = tab.get().commitDraft('old pin Q')!;

    mockStorage.setItemOverride = () => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    };
    tab.get().beginDraft({ x: 9, y: 8, z: 7 }, 2, 'm1');
    const idUnsaved = tab.get().commitDraft('unsaved pin P')!;
    assert.equal(tab.get().annotations.get(idUnsaved)?.note, 'unsaved pin P');

    // User frees room by deleting Q; writes succeed again and must persist P.
    mockStorage.setItemOverride = null;
    tab.get().removeAnnotation(idOld);

    assert.equal(tab.get().annotations.has(idOld), false);
    assert.equal(tab.get().annotations.get(idUnsaved)?.note, 'unsaved pin P');

    const reloaded = createTabSlice();
    assert.equal(reloaded.get().annotations.has(idOld), false, 'deleted old pin stays deleted');
    assert.equal(reloaded.get().annotations.get(idUnsaved)?.note, 'unsaved pin P', 'unsaved pin persisted on retry');
  });

  it('#15622 a failed note edit on an existing pin survives sync and persists on the next successful save', () => {
    const tab = createTabSlice();
    tab.get().beginDraft({ x: 1, y: 2, z: 3 }, 10, 'm1');
    const idExisting = tab.get().commitDraft('original note')!;

    mockStorage.setItemOverride = () => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    };
    tab.get().updateAnnotation(idExisting, 'edited note');
    assert.equal(tab.get().annotations.get(idExisting)?.note, 'edited note');

    // Storage still has 'original note'; another tab adds a pin and syncs.
    mockStorage.setItemOverride = null;
    const tabB = createTabSlice();
    tabB.get().beginDraft({ x: 4, y: 5, z: 6 }, 20, 'm1');
    const idFromB = tabB.get().commitDraft('from tab B')!;

    tab.get().syncAnnotationsFromStorage();
    assert.equal(tab.get().annotations.get(idExisting)?.note, 'edited note', 'unsaved edit preserved across sync');
    assert.equal(tab.get().annotations.get(idFromB)?.note, 'from tab B', 'remote-tab pin merged on sync');

    // Next local save succeeds and flushes the previously failed edit too.
    tab.get().beginDraft({ x: 7, y: 8, z: 9 }, 30, 'm1');
    const idSmall = tab.get().commitDraft('small pin')!;

    assert.equal(tab.get().annotations.get(idExisting)?.note, 'edited note');
    assert.equal(tab.get().annotations.get(idSmall)?.note, 'small pin');

    const reloaded = createTabSlice();
    assert.equal(reloaded.get().annotations.get(idExisting)?.note, 'edited note');
    assert.equal(reloaded.get().annotations.get(idFromB)?.note, 'from tab B');
    assert.equal(reloaded.get().annotations.get(idSmall)?.note, 'small pin');
  });

  it('#15622 blocked localStorage getter and unknown array entries do not throw or block valid saves', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Storage blocked', 'SecurityError');
      },
    });

    const blockedTab = createTabSlice();
    assert.equal(blockedTab.get().annotations.size, 0);
    blockedTab.get().beginDraft({ x: 1, y: 1, z: 1 }, null, null);
    const idOffline = blockedTab.get().commitDraft('offline pin');
    assert.ok(idOffline);
    assert.equal(blockedTab.get().annotations.get(idOffline)?.note, 'offline pin');
    assert.ok(getToasts().some((t) => t.type === 'error' && /unavailable/i.test(t.message)));

    // Restore mock storage containing one valid pin alongside one unknown future-schema entry.
    clearToasts();
    Object.defineProperty(globalThis, 'localStorage', {
      value: mockStorage,
      configurable: true,
      writable: true,
    });
    const validPin = {
      id: 'ann_existing',
      position: { x: 1, y: 2, z: 3 },
      note: 'valid pin',
      entityExpressId: null,
      modelId: null,
      createdAt: 1000,
      updatedAt: 1000,
    };
    const unknownEntry = { version: 99, futurePayload: 'keep-me' };
    mockStorage.setItem(STORAGE_KEY, JSON.stringify([validPin, unknownEntry]));

    const tab = createTabSlice();
    assert.equal(tab.get().annotations.get('ann_existing')?.note, 'valid pin');
    tab.get().beginDraft({ x: 3, y: 4, z: 5 }, null, null);
    const idNew = tab.get().commitDraft('new pin alongside unknown');
    assert.ok(idNew);

    const storedRaw = JSON.parse(mockStorage.getItem(STORAGE_KEY) ?? '[]') as Array<Record<string, unknown>>;
    assert.equal(storedRaw.some((e) => e.id === 'ann_existing'), true);
    assert.equal(storedRaw.some((e) => e.id === idNew), true);
    assert.equal(storedRaw.some((e) => e.futurePayload === 'keep-me'), true, 'unknown array entry preserved');
  });
});
