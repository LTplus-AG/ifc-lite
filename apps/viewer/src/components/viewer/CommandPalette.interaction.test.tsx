/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { BimContext } from '@ifc-lite/sdk';
import { BimReactContext } from '@/sdk/BimProvider.js';
import { getLocale, setLocale } from '@/i18n';
import { createLocaleActivator } from '@/i18n/locale-activation';
import { posthog } from '@/lib/analytics';
import { useViewerStore } from '@/store';
import { advance, cleanup, click, press, render, type as typeInto } from '@/test/render.js';
import { CommandPalette } from './CommandPalette.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { SURFACE_COMMANDS } from './surface-commands.js';
import { registerMountedFileHost } from './toolbar/mounted-file-host';
import { retryWebGPU } from '@/hooks/useWebGPU';
import { RECENT_KEY } from './commandPaletteSearch.js';

const originalState = useViewerStore.getState();
beforeEach(() => {
  setLocale('en');
  localStorage.clear();
  useViewerStore.setState({ collabRole: null, cesiumAvailable: true });
});
afterEach(() => {
  cleanup();
  mock.restoreAll();
  localStorage.clear();
  useViewerStore.setState(originalState);
});

function mount(onOpenChange: (open: boolean) => void = () => {}) {
  render(<BimReactContext.Provider value={{} as BimContext}>
    <CommandPalette open onOpenChange={onOpenChange} />
  </BimReactContext.Provider>);
  const input = document.querySelector<HTMLInputElement>('input');
  assert.ok(input);
  input.focus();
  return input;
}

function rows() {
  return [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
}

function active(input: HTMLInputElement) {
  const id = input.getAttribute('aria-activedescendant');
  assert.ok(id, 'a nonempty list has an active descendant');
  const row = document.getElementById(id);
  assert.ok(row, 'the active descendant is mounted');
  assert.equal(row.getAttribute('role'), 'option');
  assert.equal(row.getAttribute('aria-selected'), 'true');
  assert.equal(rows().filter(row => row.getAttribute('aria-selected') === 'true').length, 1);
  return row;
}

function hover(row: HTMLElement) {
  act(() => row.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true })));
}

test('combobox owns stable unique options, including recents, and retains focus (#8946)', () => {
  localStorage.setItem(RECENT_KEY, JSON.stringify(['view:home']));
  const input = mount();
  assert.equal(input.getAttribute('role'), 'combobox');
  assert.equal(input.getAttribute('aria-expanded'), 'true');
  assert.equal(input.getAttribute('aria-autocomplete'), 'list');
  const list = document.getElementById(input.getAttribute('aria-controls') ?? '');
  assert.equal(list?.getAttribute('role'), 'listbox');
  const initialRows = rows();
  assert.equal(new Set(initialRows.map(row => row.id)).size, initialRows.length);
  assert.ok(initialRows.every(row => row.id && row.tabIndex === -1));
  // Native Tab traversal is verified in the browser scenario; Happy DOM does
  // not perform the browser's default traversal after a dispatched keydown.
  const homes = initialRows.filter(row => row.dataset.commandId === 'view:home');
  assert.equal(homes.length, 2, 'recent and category occurrences both render');
  assert.notEqual(homes[0].id, homes[1].id);
  const categoryHomeId = homes[1].id;
  assert.equal(active(input).id, initialRows[0].id, 'opening selects the first recent command');
  press(input, 'ArrowDown');
  assert.equal(active(input).id, initialRows[1].id);
  assert.equal(document.activeElement, input);
  hover(homes[1]);
  assert.equal(active(input), homes[1]);
  act(() => {
    const proceed = homes[1].dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    // Model the browser's focus default, which Happy DOM does not perform.
    if (proceed) homes[1].focus();
  });
  assert.equal(document.activeElement, input, 'pointer selection keeps typing in the search');
  typeInto(input, 'Home');
  assert.equal(rows().find(row => row.dataset.commandId === 'view:home')?.id, categoryHomeId);
  typeInto(input, '');
  assert.equal(rows().find(row => row.id === categoryHomeId)?.dataset.commandId, 'view:home');
});

test('empty results recover safely and whitespace browses categories (#8946)', () => {
  let closes = 0;
  const input = mount(() => { closes++; });
  const browseIds = rows().map(row => row.id);
  typeInto(input, 'zzzzzzzzzzzzzzzzzzzzzzzzzzzz');
  assert.equal(rows().length, 0);
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter']) press(input, key);
  assert.equal(input.hasAttribute('aria-activedescendant'), false);
  assert.equal(closes, 0);
  typeInto(input, ' \t  ');
  assert.deepEqual(rows().map(row => row.id), browseIds);
  assert.ok(document.querySelector('[data-command-category="File"]'));
  assert.equal(active(input), rows()[0]);
  press(input, 'ArrowUp');
  assert.equal(active(input), rows()[0]);
  hover(rows().at(-1)!);
  press(input, 'ArrowDown');
  assert.equal(active(input), rows().at(-1));
});

test('live command changes preserve surviving selection and recover a removed selection (#8946)', () => {
  const input = mount();
  const lighting = rows().find(row => row.dataset.commandId === 'view:lighting');
  const world = rows().find(row => row.dataset.commandId === 'view:world');
  assert.ok(lighting && world);
  hover(lighting);
  act(() => useViewerStore.setState({ cesiumAvailable: false }));
  assert.equal(active(input).id, lighting.id, 'removing an earlier command does not shift selection');
  act(() => useViewerStore.setState({ cesiumAvailable: true }));
  hover(document.getElementById(world.id)!);
  act(() => useViewerStore.setState({ cesiumAvailable: false }));
  assert.equal(active(input), rows()[0], 'a removed command falls back to the first valid item');
  act(() => useViewerStore.setState({ cesiumAvailable: true }));
  assert.equal(active(input), rows()[0], 'reappearing commands do not steal selection');
});

test('IME confirmation cannot run commands; ordinary Enter and click keep file activation synchronous (#8946)', async () => {
  let opened = 0;
  let closes = 0;
  const onFiles = () => { opened++; };
  const gpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter: async () => ({}) } });
  await act(async () => { await retryWebGPU(); });
  const retire = registerMountedFileHost({
    openFiles: () => window.dispatchEvent(new CustomEvent('ifc-lite:open-files')),
    addModel() {}, async refreshModels() {},
  });
  window.addEventListener('ifc-lite:open-files', onFiles);
  try {
    const input = mount(() => { closes++; });
    hover(rows().find(row => row.dataset.commandId === 'file:open')!);
    press(input, 'Enter', { isComposing: true });
    press(input, 'Enter', { keyCode: 229 });
    assert.equal(opened, 0);
    assert.equal(closes, 0);
    press(input, 'Enter');
    assert.equal(opened, 1, 'file picker opens before the key handler returns');
    assert.equal(closes, 1);
    assert.equal(JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')[0], 'file:open');
    click(rows().find(row => row.dataset.commandId === 'file:open')!);
    assert.equal(opened, 2, 'pointer activation is synchronous too');
  } finally {
    window.removeEventListener('ifc-lite:open-files', onFiles);
    act(retire);
    if (gpu) Object.defineProperty(navigator, 'gpu', gpu);
    else Reflect.deleteProperty(navigator, 'gpu');
  }
});


test('whitespace preserves the resolved selection when a recent command appears (#8946)', () => {
  localStorage.setItem(RECENT_KEY, JSON.stringify(['view:world', 'view:lighting']));
  useViewerStore.setState({ cesiumAvailable: false });
  const input = mount();
  const initial = active(input).id;
  typeInto(input, ' ');
  assert.equal(active(input).id, initial);
  act(() => useViewerStore.setState({ cesiumAvailable: true }));
  assert.equal(active(input).id, initial);
});

test('Escape cancels IME composition without dismissing the palette (#8946)', () => {
  let closes = 0;
  const input = mount(() => { closes++; });
  press(input, 'Escape', { isComposing: true });
  press(input, 'Escape', { keyCode: 229 });
  assert.equal(closes, 0);
  press(input, 'Escape');
  assert.equal(closes, 1);
});


test('unloaded and property-only selection remain discoverable but cannot hide (#8947)', async () => {
  let closes = 0;
  const input = mount(() => { closes++; });
  typeInto(input, 'Hide Selection');
  const hide = () => rows().find(row => row.dataset.commandId === 'vis:hide')!;
  assert.equal(hide().getAttribute('aria-disabled'), 'true');
  assert.match(hide().textContent ?? '', /Load a model first/);
  assert.ok(document.getElementById(hide().getAttribute('aria-describedby')!));
  click(hide());
  press(input, 'Enter');
  assert.equal(closes, 0);
  assert.equal(localStorage.getItem(RECENT_KEY), null);
  act(() => useViewerStore.setState({
    ...fixtureModels(fixtureModel('m')),
    selectedEntity: { modelId: 'm', expressId: 262 },
    selectedEntityId: null, selectedEntityIds: new Set(),
  }));
  assert.equal(hide().getAttribute('aria-disabled'), 'true', 'property ref is not renderer selection');
  assert.match(hide().textContent ?? '', /Select elements in the viewer first/);
  act(() => useViewerStore.setState({ selectedEntityId: 262 }));
  assert.equal(hide().getAttribute('aria-disabled'), null, 'scalar renderer selection is sufficient');
  click(hide());
  await advance(30);
  assert.equal(useViewerStore.getState().hiddenEntities.has(262), true, 'canonical Hide consumes scalar selection');
});

test('role-blocked rows update live without losing the inspected row (#8947)', () => {
  useViewerStore.setState({ collabRole: 'viewer', ...fixtureModels(fixtureModel('m')) });
  let closes = 0;
  const input = mount(() => { closes++; });
  typeInto(input, 'Toggle Edit Mode');
  const edit = rows().find(row => row.dataset.commandId === 'tool:edit-mode')!;
  hover(edit);
  const selected = active(input).id;
  assert.equal(edit.getAttribute('aria-disabled'), 'true');
  assert.match(edit.textContent ?? '', /Requires editor access/);
  click(edit);
  press(input, 'Enter');
  assert.equal(closes, 0);
  assert.equal(localStorage.getItem(RECENT_KEY), null);
  act(() => useViewerStore.setState({ collabRole: 'editor' }));
  assert.equal(active(input).id, selected);
  assert.equal(active(input).getAttribute('aria-disabled'), null);
  act(() => useViewerStore.setState({ collabRole: 'commenter' }));
  assert.equal(active(input).getAttribute('aria-disabled'), 'true');
});

test('deferred camera activation rechecks unload and records no refused usage (#8947)', () => {
  const executions: string[] = [];
  mock.method(posthog, 'capture', (event: string) => { if (event === 'command_executed') executions.push(event); });
  let calls = 0;
  useViewerStore.setState({ ...fixtureModels(fixtureModel('m')),
    cameraCallbacks: {} });
  const input = mount();
  typeInto(input, 'Home');
  const home = rows().find(row => row.dataset.commandId === 'view:home')!;
  hover(home);
  assert.equal(home.getAttribute('aria-disabled'), 'true');
  assert.match(home.textContent ?? '', /Wait for the viewer camera/);
  act(() => useViewerStore.setState({ cameraCallbacks: { home: () => { calls++; } } }));
  assert.equal(home.getAttribute('aria-disabled'), null);
  const originalFrame = globalThis.requestAnimationFrame;
  const frames: FrameRequestCallback[] = [];
  globalThis.requestAnimationFrame = callback => { frames.push(callback); return frames.length; };
  try {
    press(input, 'Enter');
    act(() => useViewerStore.setState({ models: new Map(), geometryResult: null, ifcDataStore: null }));
    act(() => { for (const frame of frames) frame(0); });
    assert.equal(calls, 0);
    assert.deepEqual(executions, []);
    assert.equal(localStorage.getItem(RECENT_KEY), null);
  } finally {
    globalThis.requestAnimationFrame = originalFrame;
  }
});

test('palette static registry is discoverable once and toggles expose live state (#8947)', () => {
  const input = mount();
  const searchOnlyWhenIdle = new Map([
    ['file:cancel-load', 'Cancel model load'],
    ['file:retry-load', 'Retry failed load'],
    ['file:dismiss-load-error', 'Dismiss load error'],
    ['vis:reset-filters', 'Reset visibility filters'],
  ]);
  const ids = rows().map(row => row.dataset.commandId).filter(Boolean);
  for (const definition of SURFACE_COMMANDS) {
    const declared = definition.surfaces.some(surface => surface === 'palette');
    if (!declared || definition.id === 'panel:collab') continue;
    if (definition.id === 'view:render') {
      assert.ok(!ids.includes(definition.id), 'Render requires a registered viewport host');
      continue;
    }
    const searchQuery = searchOnlyWhenIdle.get(definition.id);
    if (searchQuery) {
      assert.equal(ids.filter(id => id === definition.id).length, 0, 'inactive contextual action stays out of browse');
      typeInto(input, searchQuery);
      const matches = rows().filter(row => row.dataset.commandId === definition.id);
      assert.equal(matches.length, 1, `${definition.id} remains searchable once`);
      assert.equal(matches[0].getAttribute('aria-disabled'), 'true');
      typeInto(input, '');
    } else {
      assert.equal(ids.filter(id => id === definition.id).length, 1, definition.id);
    }
  }
  const tips = () => rows().find(row => row.dataset.commandId === 'pref:tooltips')!;
  act(() => useViewerStore.setState({ hoverTooltipsEnabled: true }));
  assert.match(tips().textContent ?? '', /On/);
  act(() => useViewerStore.setState({ hoverTooltipsEnabled: false }));
  assert.match(tips().textContent ?? '', /Off/);
});

test('Russian prerequisite reasons remain visible on unavailable registered rows (#8947)', async () => {
  // Match startup: setLocale alone deliberately falls back when no catalogue is registered.
  const locale = createLocaleActivator({ ru: () => import('@/i18n/locales/ru').then(module => module.default) });
  await locale.activate(['ru']);
  assert.equal(getLocale(), 'ru');
  const input = mount();
  typeInto(input, 'Hide Selection');
  const hide = rows().find(row => row.dataset.commandId === 'vis:hide')!;
  assert.equal(hide.getAttribute('aria-disabled'), 'true');
  assert.match(hide.textContent ?? '', /Сначала загрузите модель/);
});


test('modeling prerequisite is inspected without entering an invalid workspace (#8947)', () => {
  useViewerStore.setState({ ...fixtureModels(fixtureModel('m')), session: null, workspaceMode: 'view' });
  let closes = 0;
  const input = mount(() => { closes++; });
  typeInto(input, 'Draw walls');
  const wall = rows().find(row => row.dataset.commandId === 'tool:wall')!;
  assert.equal(wall.getAttribute('aria-disabled'), 'true');
  assert.match(wall.textContent ?? '', /Choose a valid modeling workplane/);
  click(wall);
  assert.equal(closes, 0);
  assert.equal(useViewerStore.getState().workspaceMode, 'view');
});

test('export prerequisite refusal leaves usage untouched (#8947)', () => {
  const input = mount();
  typeInto(input, 'Export JSON');
  const json = rows().find(row => row.dataset.commandId === 'export:json')!;
  assert.equal(json.getAttribute('aria-disabled'), 'true');
  click(json);
  assert.equal(localStorage.getItem(RECENT_KEY), null);
});
