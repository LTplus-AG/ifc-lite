/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { click, cleanup, mouseDown, press, render, waitFor } from '@/test/render.js';
import { resolve } from '@/i18n/registry';
import { posthog } from '@/lib/analytics';
import { setCollabEnabledOverride } from '@/lib/collab/config';
import { onViewSaved } from '@/lib/host-view/host-view-bridge';
import { fixtureDataStore, fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore, type RibbonTabId } from '@/store';
import { SURFACE_COMMANDS, type SurfaceCommandDefinition } from '../surface-commands.js';
import { EXPORT_COMMANDS } from '../toolbar/export-commands.js';
import type { FileCommands } from '../toolbar/useFileCommands.js';
import { PersistentToolHosts } from '../PersistentToolHosts';
import { RibbonToolbar } from './RibbonToolbar.js';
import { FileTab } from './tabs/FileTab.js';

const TABS: RibbonTabId[] = ['file', 'home', 'view', 'elements', 'analyze', 'author'];
const initialState = useViewerStore.getState();

afterEach(() => {
  mock.restoreAll();
  cleanup();
  setCollabEnabledOverride(null);
  act(() => useViewerStore.setState(initialState));
});

it('#6604 federation setup stays compact beside the prominent IFC export and Save dispatches once', async (t) => {
  setCollabEnabledOverride(false);
  act(() => useViewerStore.setState({ ribbonTab: 'file', ribbonCollapsed: false }));
  const container = render(<RibbonToolbar />);
  await waitFor(
    () => !!container.querySelector('button[data-command-id="file:save-federation-setup"]'),
    'the lazy File tab mounts federation setup controls',
  );
  const setupIds = ['file:save-federation-setup', 'file:open-federation-setup', 'file:model-tags'];
  const setupButtons = setupIds.map((id) => {
    const button = container.querySelector<HTMLButtonElement>(`button[data-command-id="${id}"]`);
    assert.ok(button, `${id} is mounted`);
    return button;
  });
  const [save, open, tags] = setupButtons;
  assert.ok(save && open && tags);
  assert.ok(save.parentElement);
  assert.ok(save.parentElement === open.parentElement, 'Save and Open Setup share the compact stack');
  assert.deepEqual([...save.parentElement.querySelectorAll('[data-command-id]')]
    .map((button) => button.getAttribute('data-command-id')), setupIds.slice(0, 2));
  for (const button of setupButtons) {
    assert.ok(button.classList.contains('h-6'), 'compact setup rows keep the 24px target minimum');
    const icon = button.querySelector('svg');
    assert.ok(icon);
    assert.ok(icon.classList.contains('h-4'), 'setup icons use the small ribbon size');
    assert.ok(icon.classList.contains('w-4'));
  }
  assert.ok(save.querySelector('svg[data-testid="icon-stub"]'),
    'Save uses the viewer collection rather than the Lucide fallback');
  assert.equal(save.querySelector('span')?.textContent,
    resolve('commandPalette.file.saveFederationSetup.label'), 'the compact row displays the full label');
  // No model: the export cluster is one folded headline control (#8802 R1).
  const exportIcon = container.querySelector('[data-export-folded] svg');
  assert.ok(exportIcon);
  assert.ok(exportIcon.classList.contains('h-5'), 'the export control keeps the headline icon size');
  assert.ok(exportIcon.classList.contains('w-5'));

  let saves = 0;
  const onSave = () => { saves++; };
  window.addEventListener('ifc-lite:save-federation-setup', onSave);
  t.after(() => window.removeEventListener('ifc-lite:save-federation-setup', onSave));
  click(save);
  assert.equal(saves, 1, 'the compact Save control invokes the registered action exactly once');
});

it('#5878 File Share invokes its mounted host once through the registry', () => {
  setCollabEnabledOverride(true);
  let shareOpens = 0;
  const fileCommands: FileCommands = {
    fileInputs: null, openShareDialog: () => { shareOpens++; },
    handleOpenClick: async () => {}, handleAddModelClick: async () => {},
    handleRefresh: async () => {}, canRefresh: false, hasModelsLoaded: true,
  };
  const capture = mock.method(posthog, 'capture', () => undefined);
  const container = render(<FileTab fileCommands={fileCommands} />);
  const share = container.querySelector<HTMLButtonElement>('button[data-command-id="file:share"]');
  assert.ok(share, 'Share is mounted when collaboration is enabled');
  click(share);
  assert.equal(shareOpens, 1, 'Share reaches the live file host exactly once');
  assert.deepEqual(capture.mock.calls.filter((call) => call.arguments[0] === 'command_executed')
    .map((call) => call.arguments), [
    ['command_executed', { command_id: 'file:share', surface: 'ribbon' }],
  ]);
});

it('#5870/#5878 mounts every ribbon command with its registry name across the header and all tabs', async (t) => {
  setCollabEnabledOverride(true);
  // A host listening for saved views: the View tab mounts Save view only then.
  const offViewSaved = onViewSaved(() => {});
  t.after(offViewSaved);
  act(() => useViewerStore.setState({
    ribbonTab: 'home', ribbonCollapsed: false,
    selectedEntityId: 11, selectedEntityIds: new Set([11]),
    cesiumAvailable: true, cesiumEnabled: true, editEnabled: true,
  }));
  const container = render(<RibbonToolbar />);
  assert.equal(container.querySelectorAll('[role="tab"]').length, TABS.length,
    'the guard visits every ribbon tab');
  const rawByTab: Record<string, number> = {};
  const renderedIds = new Set<string>();
  // #5857: Settings lives in the persistent header, outside every tab band.
  // Header commands have the same registry and accessible-name contract.
  for (const button of container.querySelectorAll<HTMLButtonElement>('button[data-command-id]')) {
    if (button.closest('[role="tabpanel"]')) continue;
    const id = button.dataset.commandId;
    const command: SurfaceCommandDefinition | undefined = SURFACE_COMMANDS.find((item) => item.id === id);
    assert.ok(command, `header: ${id} is registered`);
    assert.ok(command.surfaces.includes('ribbon'), `header: ${id} declares the ribbon surface`);
    assert.equal(button.dataset.ribbonContentSource, 'registered');
    assert.equal(button.dataset.ribbonContentId, command.id);
    assert.equal(button.getAttribute('aria-label'), resolve(command.ribbonLabelKey ?? command.labelKey));
    renderedIds.add(command.id);
  }
  for (const tab of TABS) {
    const trigger = container.querySelectorAll('[role="tab"]')[TABS.indexOf(tab)];
    assert.ok(trigger, `${tab} tab is mounted`);
    mouseDown(trigger, { button: 0 });
    if (tab === 'view') {
      await waitFor(
        () => !!container.querySelector('[role="tabpanel"] button[data-command-id="view:save-host-view"]'),
        'the lazy View tab mounts its Save view command',
      );
    } else if (tab !== 'home') {
      await waitFor(
        () => !!container.querySelector('[role="tabpanel"] button'),
        `the lazy ${tab} tab mounts its commands`,
      );
    }
    const band = container.querySelector('[role="tabpanel"]');
    assert.ok(band, `${tab} band is mounted`);
    const buttons = [...band.querySelectorAll<HTMLButtonElement>('button')];
    assert.ok(buttons.length > 0, `${tab} has command controls`);
    let raw = 0;
    let panelBrowsers = 0;
    for (const button of buttons) {
      if (button.dataset.ribbonContent === 'panel-browser') {
        assert.equal(tab, 'analyze', 'the panel browser belongs to Analyze');
        assert.equal(button.dataset.ribbonContentSource, 'panel-browser');
        assert.equal(button.dataset.ribbonContentId, 'panel-browser');
        assert.equal(button.getAttribute('aria-label'), resolve('shellChrome.panelGroups.browse'));
        panelBrowsers++;
        continue;
      }
      // No model: the export cluster's one disabled placeholder (#8802 R1).
      // It runs nothing, so it carries the export owner and no command id.
      if (button.dataset.exportFolded !== undefined) {
        assert.equal(tab, 'file', 'the folded export control belongs to File');
        assert.equal(button.dataset.ribbonContentSource, 'export');
        assert.equal(button.getAttribute('aria-disabled'), 'true', 'the folded export control is inert');
        assert.equal(button.getAttribute('aria-label'), resolve('ribbon.file.exportGroup'));
        const reason = document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent ?? '';
        assert.equal(reason, resolve('ribbon.file.exportFoldedTooltip'), 'the folded control describes why it is inert');
        continue;
      }
      const exportId = button.dataset.exportCommand;
      if (exportId) {
        assert.equal(button.dataset.ribbonContentSource, 'export', `${tab}: ${exportId} declares its export owner`);
        assert.equal(button.dataset.ribbonContentId, exportId, `${tab}: ${exportId} carries its export registry id`);
        const exportCommand = EXPORT_COMMANDS.find((item) => item.id === exportId);
        assert.ok(exportCommand, `${tab}: ${exportId} is a registered export`);
        assert.equal(button.getAttribute('aria-label'), resolve(exportCommand.tooltipKey),
          `${tab}: ${exportId} announces its export registry tooltip`);
        continue;
      }
      const extensionId = button.dataset.exportExtension ?? button.dataset.ribbonExtension;
      if (extensionId) {
        assert.equal(button.dataset.ribbonContentSource, 'extension', `${tab}: ${extensionId} declares its extension owner`);
        assert.equal(button.dataset.ribbonContentId, extensionId, `${tab}: ${extensionId} carries its contribution id`);
        continue;
      }
      const id = button.dataset.commandId;
      if (!id) { raw++; continue; }
      assert.equal(button.dataset.ribbonContentSource, 'registered', `${tab}: ${id} is a registered button`);
      assert.equal(button.dataset.ribbonContentId, id, `${tab}: ${id} matches its typed command id`);
      renderedIds.add(id);
      const command: SurfaceCommandDefinition | undefined = SURFACE_COMMANDS.find((item) => item.id === id);
      assert.ok(command, `${tab}: ${id} is registered`);
      assert.ok(command.surfaces.includes('ribbon'), `${tab}: ${id} declares the ribbon surface`);
      assert.equal(button.getAttribute('aria-label'), resolve(command.ribbonLabelKey ?? command.labelKey),
        `${tab}: ${id} announces its registry label`);
    }
    assert.equal(panelBrowsers, tab === 'analyze' ? 1 : 0, `${tab}: panel browser trigger count`);
    rawByTab[tab] = raw;
  }
  // The remaining raw controls are a strict migration ratchet: a newly
  // hand-labelled command fails this mounted guard even before its tab is
  // converted to typed IDs. Drop each count to zero with that tab's migration.
  assert.deepEqual(rawByTab, {
    file: 0, home: 0, view: 0, elements: 0, analyze: 0, author: 0,
  });
  assert.deepEqual(renderedIds,
    new Set(SURFACE_COMMANDS.filter((command) => command.surfaces.includes('ribbon'))
      .map((command) => command.id)),
    'every ribbon-declared command is mounted in the header or one of its six tabs');
});

it('#5878 enabled collaboration File controls use registered names', async () => {
  setCollabEnabledOverride(true);
  act(() => useViewerStore.setState({ ribbonTab: 'file', ribbonCollapsed: false }));
  const container = render(<RibbonToolbar />);
  await waitFor(
    () => !!container.querySelector('[role="tabpanel"] button[data-command-id="file:share"]'),
    'the lazy File tab mounts collaboration controls',
  );
  const band = container.querySelector('[role="tabpanel"]');
  assert.ok(band);
  const buttons = [...band.querySelectorAll<HTMLButtonElement>('button')];
  const commandIds = buttons.map((button) => button.dataset.commandId);
  assert.ok(commandIds.includes('file:share'));
  assert.ok(commandIds.includes('panel:collab'));
  for (const button of buttons) {
    if (button.dataset.exportExtension) continue;
    if (button.dataset.exportFolded !== undefined) continue;
    if (button.dataset.exportCommand) {
      const exportCommand = EXPORT_COMMANDS.find((item) => item.id === button.dataset.exportCommand);
      assert.ok(exportCommand);
      assert.equal(button.getAttribute('aria-label'), resolve(exportCommand.tooltipKey));
      continue;
    }
    const id = button.dataset.commandId;
    assert.ok(id, 'collaboration adds no raw File command controls');
    const command: SurfaceCommandDefinition | undefined = SURFACE_COMMANDS.find((item) => item.id === id);
    assert.ok(command);
    assert.ok(command.surfaces.includes('ribbon'));
    assert.equal(button.getAttribute('aria-label'), resolve(command.ribbonLabelKey ?? command.labelKey));
  }
});

it('#5878 Elements commands act through the mounted ribbon and class filter opens its menu', async () => {
  act(() => useViewerStore.setState({
    ribbonTab: 'elements', ribbonCollapsed: false,
    hierarchyMode: 'spatial', leftPanelCollapsed: true,
    hoverTooltipsEnabled: false, searchModalOpen: false, searchModalTab: 'filter',
  }));
  const container = render(<RibbonToolbar />);
  await waitFor(
    () => !!container.querySelector('button[data-command-id="elements:type"]'),
    'the lazy Elements tab mounts its commands',
  );
  const control = (id: string): HTMLButtonElement => {
    const button = container.querySelector<HTMLButtonElement>(`button[data-command-id="${id}"]`);
    assert.ok(button, `${id} is mounted`);
    return button;
  };

  click(control('elements:type'));
  assert.equal(useViewerStore.getState().hierarchyMode, 'ifc-type');
  assert.equal(useViewerStore.getState().leftPanelCollapsed, false);
  click(control('pref:tooltips'));
  assert.equal(useViewerStore.getState().hoverTooltipsEnabled, true);
  click(control('elements:search'));
  assert.equal(useViewerStore.getState().searchModalOpen, true);
  assert.equal(useViewerStore.getState().searchModalTab, 'search');

  const filter = control('elements:class-filter');
  assert.equal(filter.dataset.commandTrigger, 'true');
  assert.equal(filter.getAttribute('aria-haspopup'), 'menu');
  const capture = mock.method(posthog, 'capture', () => undefined);
  act(() => filter.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true })));
  click(filter);
  assert.equal(filter.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(capture.mock.calls.filter((call) => call.arguments[0] === 'command_executed')
    .map((call) => call.arguments), [
    ['command_executed', { command_id: 'elements:class-filter', surface: 'ribbon' }],
  ]);
});

it('#5878 keyboard opening of the class filter emits one registered command event', async () => {
  act(() => useViewerStore.setState({ ribbonTab: 'elements', ribbonCollapsed: false }));
  const container = render(<RibbonToolbar />);
  await waitFor(
    () => !!container.querySelector('button[data-command-id="elements:class-filter"]'),
    'the lazy Elements tab mounts class filter',
  );
  const filter = container.querySelector<HTMLButtonElement>('button[data-command-id="elements:class-filter"]');
  assert.ok(filter);
  const capture = mock.method(posthog, 'capture', () => undefined);
  press(filter, 'Enter');
  assert.equal(filter.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(capture.mock.calls.filter((call) => call.arguments[0] === 'command_executed')
    .map((call) => call.arguments), [
    ['command_executed', { command_id: 'elements:class-filter', surface: 'ribbon' }],
  ]);
});

it('#5878 Author edit executes through a registered ribbon control; every kind is a Model command, so no free-standing create button remains (#6232)', async (t) => {
  // Edit mode is the Model workspace (#6232), which opens on a loaded model.
  act(() => useViewerStore.setState({
    ...fixtureModels(fixtureModel('m')),
    ribbonTab: 'author', ribbonCollapsed: false,
    editEnabled: false, activeTool: 'select', collabRole: null,
    // Edit mode is the Model workspace (#6232): it needs an editable model.
    ...fixtureModels(fixtureModel('m')),
  }));
  t.after(() => act(() => {
    useViewerStore.getState().exitModelWorkspace();
    useViewerStore.setState({ models: new Map(), activeModelId: null });
  }));
  const container = render(<PersistentToolHosts><RibbonToolbar /></PersistentToolHosts>);
  await waitFor(
    () => !!container.querySelector('button[data-command-id="author:bulk-properties"]'),
    'the lazy Author tab mounts its commands',
  );
  const control = (id: string): HTMLButtonElement => {
    const button = container.querySelector<HTMLButtonElement>(`button[data-command-id="${id}"]`);
    assert.ok(button, `${id} is mounted`);
    return button;
  };
  click(control('tool:edit-mode'));
  assert.equal(useViewerStore.getState().editEnabled, true);
  // The Model workspace's rail owns every kind: the ribbon's own author controls are only these.
  const authorControls = [...container.querySelectorAll<HTMLButtonElement>('button[data-command-id^="author:"]')]
    .map((b) => b.dataset.commandId).sort();
  assert.deepEqual(authorControls, ['author:bulk-properties', 'author:import-data', 'author:redo', 'author:undo']);
  assert.equal(control('author:bulk-properties').disabled, false, 'persistent bulk host is available');
  assert.equal(control('author:import-data').disabled, false, 'persistent CSV host is available');
});

it('#5878 Author dialog trigger opens once and records its registered command', async () => {
  act(() => useViewerStore.setState({
    ribbonTab: 'author', ribbonCollapsed: false, ifcDataStore: fixtureDataStore(),
  }));
  const container = render(<PersistentToolHosts><RibbonToolbar /></PersistentToolHosts>);
  await waitFor(
    () => !!container.querySelector('button[data-command-id="author:bulk-properties"]'),
    'the lazy Author tab mounts Bulk Property Editor trigger',
  );
  const trigger = container.querySelector<HTMLButtonElement>('button[data-command-id="author:bulk-properties"]');
  assert.ok(trigger);
  assert.equal(trigger.disabled, false);
  const capture = mock.method(posthog, 'capture', () => undefined);
  click(trigger);
  await waitFor(() => !!document.querySelector('button[aria-label="Target source"]'), 'real Bulk Property Editor body loads');
  assert.equal(document.querySelectorAll('[role="dialog"]').length, 1, 'one canonical author dialog opens');
  assert.deepEqual(capture.mock.calls.filter((call) => call.arguments[0] === 'command_executed')
    .map((call) => call.arguments), [
    ['command_executed', { command_id: 'author:bulk-properties', surface: 'ribbon' }],
  ]);
});
