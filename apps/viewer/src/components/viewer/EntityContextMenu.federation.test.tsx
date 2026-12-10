/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `EntityContextMenu`'s "Select all <Type>" and "Select same storey" items
 * read `activeDataStore.entities` / `spatialHierarchy`, both model-space
 * (the right-clicked entity's OWN store), but must write their result into
 * `selectedEntityIds` — the renderer-space, offset-per-model channel every
 * other consumer (picking, `resolveEntityRef`, the renderer) treats as a
 * `globalId`. With a non-zero federation offset, writing the raw model-space
 * ids selects the WRONG entities (or none) once a second model is loaded.
 *
 * Uses the same federated single-model-with-offset fixture as
 * `EntityContextMenu.anonymized-export.test.tsx`.
 */

import '@/test/setup-dom.js';
import { describe, it, beforeEach, after, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IfcParser } from '@ifc-lite/parser';
import { useViewerStore } from '@/store/index.js';
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { FederatedModel } from '@/store/types.js';
import { EntityContextMenu } from './EntityContextMenu.js';
import { ElementsTab } from './ribbon/tabs/ElementsTab.js';
import { TooltipProvider } from '@/components/ui/tooltip.js';
import { settle } from '@/test/render.js';
import { surfaceCommand, SURFACE_COMMANDS } from './surface-commands.js';
import { DUPLICATE_CONTEXT_DIRECTIONS } from './surface-commands-context.js';
import { ELEMENT_OPACITY_PERCENTS } from '@/store/elementOpacity.js';
import { resolveEnglish } from '@/i18n/registry.js';
import { posthog } from '@/lib/analytics.js';
import {
  parseFixtureModel,
  FIXTURE_WALL_A,
  FIXTURE_WALL_B,
  FIXTURE_WALL_C,
  FIXTURE_WINDOW,
  FIXTURE_BUILDING,
  FIXTURE_STOREY_1,
  FIXTURE_REL_CONTAINED_2,
  guid,
} from './anonymized-export/anonymized-export-fixture.test-support.js';

const ID_OFFSET = 1_000_000;
const globalId = (localId: number): number => localId + ID_OFFSET;

function federatedModel(id: string, ifcDataStore: FederatedModel['ifcDataStore'], idOffset = ID_OFFSET): FederatedModel {
  return {
    id,
    name: `${id}.ifc`,
    ifcDataStore,
    geometryResult: null,
    visible: true,
    collapsed: false,
    schemaVersion: 'IFC4',
    loadedAt: 1,
    fileSize: 0,
    idOffset,
    maxExpressId: 100_000,
  } as FederatedModel;
}

const mounted: Array<{ root: Root; container: HTMLElement }> = [];
function render(withRibbon = false): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(<TooltipProvider>{withRibbon && <ElementsTab />}<EntityContextMenu /></TooltipProvider>); });
  mounted.push({ root, container });
  return container;
}
function unmountAll(): void {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
}
after(unmountAll);
afterEach(() => mock.restoreAll());

/** The Radix menu portals to `document.body` (and its submenu to a sibling
 *  portal), so menu rows live outside the render container. Scope lookups to
 *  the open menus so a ribbon button with the same label never matches. */
function menuButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLElement>('[role="menu"]')]
    .flatMap((menu) => [...menu.querySelectorAll<HTMLButtonElement>('button')]);
}

function menuItem(label: string): HTMLButtonElement {
  const btn = menuButtons().find((b) =>
    b.getAttribute('aria-label') === label || b.textContent?.trim() === label);
  assert.ok(btn, `no menu item labelled "${label}"`);
  return btn as HTMLButtonElement;
}

function openRibbonEntityActions(container: HTMLElement, selectedId: number): void {
  const button = container.querySelector<HTMLButtonElement>('[data-command-id="elements:entity-actions"]');
  assert.ok(button, 'the Elements ribbon exposes selected-entity actions');
  assert.equal(button.getAttribute('aria-label'),
    resolveEnglish(surfaceCommand('elements:entity-actions', 'ribbon').ribbonLabelKey ?? surfaceCommand('elements:entity-actions', 'ribbon').labelKey),
    'the ribbon announces the registered command name');
  assert.ok(button.querySelector('svg'), 'the ribbon renders its entity-actions icon');
  assert.equal(button.disabled, false);
  act(() => { button.click(); });
  assert.equal(useViewerStore.getState().contextMenu.entityId, selectedId,
    'the ribbon opens the existing entity menu for the selected global ID');
  assert.ok(document.querySelector('[role="menu"]'), 'the shared menu is visible');
}

beforeEach(async () => {
  unmountAll();
  const store = await parseFixtureModel();
  useViewerStore.setState({
    models: new Map([['m1', federatedModel('m1', store)]]),
    mutationViews: new Map(),
    selectedEntityIds: new Set<number>(),
    anonymizedExportRequested: false,
    storeEditors: new Map(),
    undoStacks: new Map(),
    dirtyModels: new Set(),
    collabRole: null,
    editEnabled: false,
  });
});


/**
 * The newest undo step: the top mutation and every older one sharing its batch
 * tag, which undo replays together. A duplicate is one such batch; inside it the
 * created entities come first and a typed source's IfcRelDefinesByType
 * extension is written once at the end, so assert on the batch, not its last entry.
 */
function lastUndoBatch(modelId: string) {
  const state = useViewerStore.getState();
  const stack = state.undoStacks.get(modelId) ?? [];
  const tag = stack.length > 0 ? state.mutationBatchTags.get(stack[stack.length - 1].id) : undefined;
  if (tag === undefined) return stack.slice(-1);
  let start = stack.length;
  while (start > 0 && state.mutationBatchTags.get(stack[start - 1].id) === tag) start--;
  return stack.slice(start);
}

describe('EntityContextMenu — federation-space selection', () => {
  for (const twoModels of [false, true]) {
    it(`opens context-only selection commands from the ribbon in ${twoModels ? 'two-model' : 'one-model'} mode (#5870)`, async () => {
      if (twoModels) {
        const store = await parseFixtureModel();
        useViewerStore.setState({ models: new Map([
          ['m0', federatedModel('m0', store, 0)],
          ['m1', federatedModel('m1', store)],
        ]) });
      }
      const selectedId = globalId(FIXTURE_WALL_B);
      act(() => { useViewerStore.setState({ selectedEntityId: null, selectedEntityIds: new Set([selectedId]) }); });
      const container = render(true);
      openRibbonEntityActions(container, selectedId);
      assert.ok(menuItem('Select all IfcWall'));
      assert.ok(menuItem('Select same storey'));
      assert.ok(menuItem('Duplicate'));
      assert.ok(menuItem('Delete entity'));

      act(() => { menuItem('Select all IfcWall').click(); });
      assert.deepEqual(useViewerStore.getState().selectedEntityIds,
        new Set([globalId(FIXTURE_WALL_A), globalId(FIXTURE_WALL_B), globalId(FIXTURE_WALL_C)]));
      act(() => { useViewerStore.setState({ selectedEntityId: null, selectedEntityIds: new Set([selectedId]) }); });
      openRibbonEntityActions(container, selectedId);
      act(() => { menuItem('Select same storey').click(); });
      assert.deepEqual(useViewerStore.getState().selectedEntityIds,
        new Set([globalId(FIXTURE_WALL_B), globalId(FIXTURE_WALL_C)]));
      if (twoModels) assert.ok(!useViewerStore.getState().selectedEntityIds.has(FIXTURE_WALL_A));
    });

    it(`routes ribbon Duplicate and Delete through the existing ${twoModels ? 'two-model' : 'one-model'} IFC menu (#5870)`, async () => {
      const bytes = await readFile(new URL('../../../public/samples/hello-wall.ifc', import.meta.url));
      const targetStore = await new IfcParser().parseColumnar(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        { disableWorkerScan: true },
      );
      const otherStore = useViewerStore.getState().models.get('m1')!.ifcDataStore;
      useViewerStore.setState({
        models: twoModels
          ? new Map([['m0', federatedModel('m0', otherStore, 0)], ['m1', federatedModel('m1', targetStore)]])
          : new Map([['m1', federatedModel('m1', targetStore)]]),
      });
      const selectedId = globalId(1222);
      useViewerStore.setState({ selectedEntityId: selectedId, selectedEntityIds: new Set([selectedId]) });
      const container = render(true);
      openRibbonEntityActions(container, selectedId);
      assert.equal(menuItem('Duplicate').disabled, true);
      assert.equal(menuItem('Delete entity').disabled, true);
      act(() => { useViewerStore.setState({ editEnabled: true }); });
      assert.equal(menuItem('Duplicate').disabled, false);
      const { screenX, screenY } = useViewerStore.getState().contextMenu;
      // #11143: close and reopen at the same anchor in one settled publication.
      act(() => {
        menuItem('Duplicate').click();
        useViewerStore.getState().openContextMenu(selectedId, screenX, screenY);
      });
      assert.ok(lastUndoBatch('m1').some((m) => m.type === 'CREATE_ENTITY'));
      if (twoModels) assert.equal(useViewerStore.getState().undoStacks.has('m0'), false);

      await settle();
      assert.ok(document.querySelector('[role="menu"] [role="menuitem"][aria-haspopup="menu"]'),
        'the directional Duplicate trigger returns when the menu is reopened at the same point');

      act(() => { useViewerStore.setState({ selectedEntityId: selectedId, selectedEntityIds: new Set([selectedId]) }); });
      openRibbonEntityActions(container, selectedId);
      act(() => { menuItem('Delete entity').click(); });
      assert.equal(useViewerStore.getState().mutationViews.get('m1')?.isDeleted(1222), true);
      if (twoModels) assert.equal(useViewerStore.getState().mutationViews.has('m0'), false);
    });
  }

  it('renders the literal entity and canvas context registry matrix (#5870)', () => {
    useViewerStore.setState({ editEnabled: true });
    act(() => { useViewerStore.getState().openContextMenu(globalId(FIXTURE_WALL_A), 10, 10); });
    render();
    const directions = new Set<string>(DUPLICATE_CONTEXT_DIRECTIONS.map((item) => item.id));
    // #13179: the opacity presets and their reset live in the Opacity submenu.
    const opacityRows = new Set<string>([...ELEMENT_OPACITY_PERCENTS.map((percent) => `vis:opacity-${percent}`), 'vis:reset-transparency']);
    const entityIds = SURFACE_COMMANDS.filter((command) =>
      command.surfaces.some((surface) => surface === 'context')
      && command.id !== 'vis:show' && !directions.has(command.id) && !opacityRows.has(command.id)).map((command) => command.id);
    const rows = menuButtons().filter((row) => row.dataset.commandId);
    assert.deepEqual(new Set(rows.map((row) => row.dataset.commandId)), new Set(entityIds),
      'every entity-context declaration is mounted, without an extra undeclared row');
    for (const id of entityIds) {
      const definition = surfaceCommand(id, 'context');
      const row = rows.find((item) => item.dataset.commandId === id);
      assert.ok(row, `${id} has a mounted context-menu action`);
      assert.equal(row.getAttribute('aria-label'), resolveEnglish(definition.contextLabelKey ?? definition.labelKey,
        definition.contextLabelParams?.({ canEditInSession: false, contextEntityType: 'IfcWall' })),
      `${id} uses its registered label`);
    }

    const directionTrigger = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')]
      .find((item) => item.textContent?.includes(resolveEnglish('entityContextMenu.duplicateDirectionLabel')));
    assert.ok(directionTrigger);
    act(() => { directionTrigger.click(); });
    const directionRows = [...document.querySelectorAll<HTMLButtonElement>('[data-command-id^="context:duplicate-"]')];
    assert.deepEqual(new Set(directionRows.map((row) => row.dataset.commandId)), directions,
      'the directional submenu renders every registered direction');
    for (const row of directionRows) {
      const definition = SURFACE_COMMANDS.find((command) => command.id === row.dataset.commandId);
      assert.ok(definition);
      assert.equal(row.getAttribute('aria-label'), resolveEnglish(definition.labelKey));
    }

    const opacityTrigger = document.querySelector<HTMLElement>('[role="menu"] [data-command-disclosure="vis:opacity"]');
    assert.ok(opacityTrigger);
    act(() => { opacityTrigger.click(); });
    const opacityMounted = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')]
      .filter((row) => opacityRows.has(row.dataset.commandId ?? ''));
    assert.deepEqual(new Set(opacityMounted.map((row) => row.dataset.commandId)), opacityRows,
      'the Opacity submenu renders every preset and the reset');

    act(() => { useViewerStore.getState().closeContextMenu(); });
    act(() => { useViewerStore.getState().openContextMenu(null, 10, 10); });
    const canvasRows = menuButtons().filter((row) => row.dataset.commandId);
    assert.deepEqual(new Set(canvasRows.map((row) => row.dataset.commandId)), new Set(['vis:show']),
      'the canvas context renders its one registered command');
    assert.equal(canvasRows[0]?.getAttribute('aria-label'), resolveEnglish(surfaceCommand('vis:show', 'context').labelKey));
  });

  for (const twoModels of [false, true]) {
    it(`disables Delete and Duplicate until Edit mode is on, then deletes only the target ${twoModels ? 'federated' : 'single'} model (#5901)`, async () => {
      if (twoModels) {
        const store = await parseFixtureModel();
        useViewerStore.setState({ models: new Map([
          ['m0', federatedModel('m0', store, 0)],
          ['m1', federatedModel('m1', store)],
        ]) });
      }
      act(() => { useViewerStore.getState().openContextMenu(globalId(FIXTURE_WALL_A), 10, 10); });
      render();
      const deleteButton = menuItem('Delete entity');
      const duplicateButton = menuItem('Duplicate');
      assert.equal(deleteButton.disabled, true);
      assert.equal(duplicateButton.disabled, true);
      assert.match(deleteButton.title, /Turn on Edit mode/);
      assert.equal(useViewerStore.getState().mutationViews.size, 0);

      act(() => { useViewerStore.setState({ editEnabled: true }); });
      assert.equal(menuItem('Delete entity').disabled, false);
      assert.equal(menuItem('Duplicate').disabled, false);
      assert.ok(useViewerStore.getState().mutationViews.has('m1'));
      act(() => { menuItem('Delete entity').click(); });
      assert.equal(useViewerStore.getState().mutationViews.get('m1')?.isDeleted(FIXTURE_WALL_A), true);
      assert.equal(useViewerStore.getState().dirtyModels.has('m1'), true);
      if (twoModels) assert.equal(useViewerStore.getState().mutationViews.has('m0'), false);
    });

    it(`duplicates an authored IFC wall only after Edit mode is enabled in ${twoModels ? 'federated' : 'single'} mode (#5901)`, async () => {
      const bytes = await readFile(new URL('../../../public/samples/hello-wall.ifc', import.meta.url));
      const dataStore = await new IfcParser().parseColumnar(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        { disableWorkerScan: true },
      );
      const target = federatedModel('m1', dataStore);
      const otherStore = useViewerStore.getState().models.get('m1')!.ifcDataStore;
      const models = twoModels
        ? new Map([['m0', federatedModel('m0', otherStore, 0)], ['m1', target]])
        : new Map([['m1', target]]);
      useViewerStore.setState({ models, mutationViews: new Map(), undoStacks: new Map(), dirtyModels: new Set() });
      act(() => { useViewerStore.getState().openContextMenu(globalId(1222), 10, 10); });
      render();
      assert.equal(menuItem('Duplicate').disabled, true);
      assert.equal(useViewerStore.getState().undoStacks.size, 0);

      act(() => { useViewerStore.setState({ editEnabled: true }); });
      assert.equal(menuItem('Duplicate').disabled, false);
      act(() => { menuItem('Duplicate').click(); });
      const created = lastUndoBatch('m1').filter((m) => m.type === 'CREATE_ENTITY');
      assert.ok(created.length > 0, 'Duplicate must record a new entity through the menu');
      assert.ok(created.every((m) => m.entityId !== 1222));
      assert.equal(useViewerStore.getState().dirtyModels.has('m1'), true);
      if (twoModels) assert.equal(useViewerStore.getState().undoStacks.has('m0'), false);
    });
  }

  it('"Select all IfcWall" resolves through the model offset', () => {
    const events: Array<{ event: string; properties: Record<string, unknown> }> = [];
    mock.method(posthog, 'capture', (event: string, properties: Record<string, unknown>) => {
      events.push({ event, properties });
    });
    act(() => { useViewerStore.getState().openContextMenu(globalId(FIXTURE_WALL_A), 10, 10); });
    render();

    act(() => { menuItem('Select all IfcWall').click(); });

    const state = useViewerStore.getState();
    assert.deepEqual(
      state.selectedEntityIds,
      new Set([globalId(FIXTURE_WALL_A), globalId(FIXTURE_WALL_B), globalId(FIXTURE_WALL_C)]),
      'selectedEntityIds must carry renderer-space (offset) ids, not raw model-space expressIds',
    );
    assert.deepEqual(events.filter(({ event }) => event === 'command_executed'), [
      { event: 'command_executed', properties: { command_id: 'context:select-all-type', surface: 'context' } },
    ], 'the mounted context click emits one command event');
  });

  it('selects the live class after deletion, creation, and retype (#5249)', () => {
    const view = new MutablePropertyView(null, 'm1');
    view.setExpressIdWatermark(100_000); // authored IDs start above the model source max
    view.deleteEntity(FIXTURE_WALL_C);
    view.setEntityType(FIXTURE_WALL_B, 'IfcDoor');
    view.setEntityType(FIXTURE_WINDOW, 'IfcWall');
    const created = view.createEntity('IfcWall', [guid(89), null, 'New Wall', null, null, null, null, null]);
    useViewerStore.setState({ mutationViews: new Map([['m1', view]]) });

    act(() => { useViewerStore.getState().openContextMenu(globalId(FIXTURE_WALL_A), 10, 10); });
    render();
    act(() => { menuItem('Select all IfcWall').click(); });

    assert.deepEqual(useViewerStore.getState().selectedEntityIds,
      new Set([globalId(FIXTURE_WALL_A), globalId(FIXTURE_WINDOW), globalId(created.expressId)]));

    act(() => { useViewerStore.setState({ selectedEntityIds: new Set() }); });
    act(() => { useViewerStore.getState().openContextMenu(globalId(created.expressId), 10, 10); });
    act(() => { menuItem('Select all IfcWall').click(); });
    assert.deepEqual(useViewerStore.getState().selectedEntityIds,
      new Set([globalId(FIXTURE_WALL_A), globalId(FIXTURE_WINDOW), globalId(created.expressId)]));
  });

  it('reads the legacy mutation view when no federation model is registered (#5249)', () => {
    const store = useViewerStore.getState().models.get('m1')!.ifcDataStore!;
    const view = new MutablePropertyView(null, '__legacy__');
    view.setExpressIdWatermark(100_000); // authored IDs start above the model source max
    view.deleteEntity(FIXTURE_WALL_B);
    const created = view.createEntity('IfcWall', [guid(89), null, 'New Wall', null, null, null, null, null]);
    useViewerStore.setState({ models: new Map(), ifcDataStore: store,
      mutationViews: new Map([['__legacy__', view]]) });

    act(() => { useViewerStore.getState().openContextMenu(FIXTURE_WALL_A, 10, 10); });
    render();
    act(() => { menuItem('Select all IfcWall').click(); });
    assert.deepEqual(useViewerStore.getState().selectedEntityIds,
      new Set([FIXTURE_WALL_A, FIXTURE_WALL_C, created.expressId]));
  });

  it('"Select same storey" resolves through the model offset', () => {
    act(() => { useViewerStore.getState().openContextMenu(globalId(FIXTURE_WALL_B), 10, 10); });
    render();

    act(() => { menuItem('Select same storey').click(); });

    const state = useViewerStore.getState();
    assert.deepEqual(
      state.selectedEntityIds,
      new Set([globalId(FIXTURE_WALL_B), globalId(FIXTURE_WALL_C)]),
      'selectedEntityIds must carry renderer-space (offset) ids, not raw model-space expressIds',
    );
  });

  it('selects live containment after deleting an element and creating an element plus relationship (#5249)', () => {
    const view = new MutablePropertyView(null, 'm1');
    view.setExpressIdWatermark(100_000); // authored IDs start above the model source max
    view.deleteEntity(FIXTURE_WALL_B);
    const created = view.createEntity('IfcWall', [guid(89), null, 'New Wall', null, null, null, null, null]);
    view.createEntity('IfcRelContainedInSpatialStructure', [
      guid(90), null, null, null, [`#${created.expressId}`], '#5',
    ]);
    useViewerStore.setState({ mutationViews: new Map([['m1', view]]) });

    act(() => { useViewerStore.getState().openContextMenu(globalId(FIXTURE_WALL_C), 10, 10); });
    render();
    act(() => { menuItem('Select same storey').click(); });

    assert.deepEqual(useViewerStore.getState().selectedEntityIds,
      new Set([globalId(FIXTURE_WALL_C), globalId(created.expressId)]));
  });

  it('moves the selected set when a source containment relationship is retargeted (#5249)', () => {
    const view = new MutablePropertyView(null, 'm1');
    view.setAttribute(FIXTURE_REL_CONTAINED_2, 'RelatingStructure', `#${FIXTURE_STOREY_1}`);
    useViewerStore.setState({ mutationViews: new Map([['m1', view]]) });

    act(() => { useViewerStore.getState().openContextMenu(globalId(FIXTURE_WALL_B), 10, 10); });
    render();
    act(() => { menuItem('Select same storey').click(); });

    assert.deepEqual(useViewerStore.getState().selectedEntityIds,
      new Set([globalId(FIXTURE_WALL_A), globalId(FIXTURE_WALL_B), globalId(FIXTURE_WALL_C)]));
  });

  it('selects members of a source building retyped as a storey (#5249 review)', () => {
    const view = new MutablePropertyView(null, 'm1');
    view.setEntityType(FIXTURE_BUILDING, 'IfcBuildingStorey');
    view.setAttribute(FIXTURE_REL_CONTAINED_2, 'RelatingStructure', `#${FIXTURE_BUILDING}`);
    useViewerStore.setState({ mutationViews: new Map([['m1', view]]) });

    act(() => { useViewerStore.getState().openContextMenu(globalId(FIXTURE_WALL_B), 10, 10); });
    render();
    act(() => { menuItem('Select same storey').click(); });

    assert.deepEqual(useViewerStore.getState().selectedEntityIds,
      new Set([globalId(FIXTURE_WALL_B), globalId(FIXTURE_WALL_C)]));
  });

  it('finds the storey of an overlay-created aggregated part but selects direct members (#5249)', () => {
    const view = new MutablePropertyView(null, 'm1');
    view.setExpressIdWatermark(100_000); // authored IDs start above the model source max
    const part = view.createEntity('IfcBuildingElementPart', [guid(89), null, 'Part', null, null, null, null, null]);
    view.createEntity('IfcRelAggregates', [
      guid(90), null, null, null, `#${FIXTURE_WALL_B}`, [`#${part.expressId}`],
    ]);
    useViewerStore.setState({ mutationViews: new Map([['m1', view]]) });

    act(() => { useViewerStore.getState().openContextMenu(globalId(part.expressId), 10, 10); });
    render();
    act(() => { menuItem('Select same storey').click(); });

    assert.deepEqual(useViewerStore.getState().selectedEntityIds,
      new Set([globalId(FIXTURE_WALL_B), globalId(FIXTURE_WALL_C)]));
  });

  it('finds the storey through an overlay-created IfcRelNests edge (#5249 review)', () => {
    const view = new MutablePropertyView(null, 'm1');
    view.setExpressIdWatermark(100_000); // authored IDs start above the model source max
    const part = view.createEntity('IfcBuildingElementPart', [guid(89), null, 'Nested part', null, null, null, null, null]);
    view.createEntity('IfcRelNests', [
      guid(90), null, null, null, `#${FIXTURE_WALL_B}`, [`#${part.expressId}`],
    ]);
    useViewerStore.setState({ mutationViews: new Map([['m1', view]]) });

    act(() => { useViewerStore.getState().openContextMenu(globalId(part.expressId), 10, 10); });
    render();
    act(() => { menuItem('Select same storey').click(); });

    assert.deepEqual(useViewerStore.getState().selectedEntityIds,
      new Set([globalId(FIXTURE_WALL_B), globalId(FIXTURE_WALL_C)]));
  });

  it('does not select members from a deleted containment relationship (#5249)', () => {
    const view = new MutablePropertyView(null, 'm1');
    view.deleteEntity(FIXTURE_REL_CONTAINED_2);
    useViewerStore.setState({ mutationViews: new Map([['m1', view]]) });

    act(() => { useViewerStore.getState().openContextMenu(globalId(FIXTURE_WALL_B), 10, 10); });
    render();
    act(() => { menuItem('Select same storey').click(); });

    assert.deepEqual(useViewerStore.getState().selectedEntityIds, new Set());
  });
});
