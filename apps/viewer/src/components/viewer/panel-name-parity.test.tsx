/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { BimContext } from '@ifc-lite/sdk';
import { registerLocale, setLocale, type TranslationKey } from '@/i18n';
import { BimReactContext } from '@/sdk/BimProvider.js';
import { WORKSPACE_PANELS } from '@/lib/panels/registry';
import { useViewerStore } from '@/store';
import { advance, cleanup, click, render, type as typeInto } from '@/test/render.js';
import { ActivityBar } from './sidebar/ActivityBar.js';
import { readRailSurface } from '@/test/rail-surface.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import type { FederatedModel } from '@/store/types';
import { AnalyzeTab } from './ribbon/tabs/AnalyzeTab.js';
import { CommandPalette } from './CommandPalette.js';

const TITLE = 'Unified validation panel';

afterEach(() => {
  cleanup();
  setLocale('en');
  useViewerStore.setState({ sidebarHiddenIds: [], sidebarCustomizing: false, floatingPanels: [], poppedOutIds: [], pointCloudAssetCount: 0, bcfPanelVisible: false, listPanelVisible: false });
});

describe('workspace panel name parity (#5858)', () => {
  it('renders each available registry panel with the same name across rail and palette', async () => {
    const titles = new Map(WORKSPACE_PANELS.map(({ id }) => [id, `Canonical ${id} panel`]));
    const translations: Partial<Record<TranslationKey, string>> = {};
    for (const panel of WORKSPACE_PANELS) translations[panel.titleKey] = titles.get(panel.id);
    registerLocale('panel-name-matrix-5858', translations);
    setLocale('panel-name-matrix-5858');
    useViewerStore.setState({
      sidebarOrder: WORKSPACE_PANELS.map((panel) => panel.id),
      sidebarHiddenIds: [], sidebarCustomizing: false, sidebarMode: 'expanded',
      pointCloudAssetCount: 1, floatingPanels: [], poppedOutIds: [],
    });

    // The rail offers every panel under its one name: as an icon, or as a row
    // of its More menu (on an empty viewer the panels that need a model wait
    // there, #8802 R6). Both states, so a name that differs in either fails.
    const states: Array<[string, Map<string, FederatedModel>]> = [
      ['empty viewer', new Map()],
      ['model loaded', fixtureModels(fixtureModel('m')).models],
    ];
    for (const [state, models] of states) {
      useViewerStore.setState({ models });
      render(<ActivityBar />);
      const rail = readRailSurface();
      for (const panel of WORKSPACE_PANELS) {
        // The Room rail entry is intentionally gated by the collaboration feature flag.
        if (panel.id === 'collab') continue;
        assert.equal(rail.names.get(panel.id), titles.get(panel.id), `${panel.id} rail name (${state})`);
        if (state === 'model loaded') assert.equal(rail.where.get(panel.id), 'icon', `${panel.id} is an icon with a model loaded`);
      }
      // Not vacuous: on the empty viewer the More rows are really read.
      if (state === 'empty viewer') assert.equal(rail.where.get('properties'), 'more', 'Properties waits in More on an empty viewer');
      cleanup();
    }
    useViewerStore.setState({ models: new Map() });

    render(<BimReactContext.Provider value={{} as BimContext}><CommandPalette open onOpenChange={() => {}} /></BimReactContext.Provider>);
    const search = document.querySelector('input') as HTMLInputElement;
    assert.ok(search, 'palette search is mounted');
    for (const panel of WORKSPACE_PANELS) {
      // Placement and Presentation have rail/ribbon entry points but no palette row.
      if (panel.id === 'collab' || panel.id === 'placement' || panel.id === 'presentation') continue;
      const title = titles.get(panel.id);
      assert.ok(title);
      typeInto(search, title);
      assert.ok([...document.querySelectorAll('[role="option"]')].some((option) => option.textContent?.includes(title)), `${panel.id} palette name`);
    }
    const changesTitle = titles.get('changes');
    assert.ok(changesTitle);
    typeInto(search, changesTitle);
    const changesOption = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((option) => option.textContent?.includes(changesTitle));
    assert.ok(changesOption, 'Changes uses the canonical palette title');
    click(changesOption);
    await advance(25);
    assert.equal(useViewerStore.getState().sidebarActivePanel, 'changes',
      'the palette command opens the Changes panel');
    cleanup();
  });

  it('opens the contextual Assistant through the palette (#6813)', async () => {
    setLocale('en');
    useViewerStore.setState({ sidebarActivePanel: 'properties', sidebarHiddenIds: [], floatingPanels: [], poppedOutIds: [] });
    render(<BimReactContext.Provider value={{} as BimContext}><CommandPalette open onOpenChange={() => {}} /></BimReactContext.Provider>);
    const search = document.querySelector('input') as HTMLInputElement;
    typeInto(search, 'Assistant');
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(row => row.textContent?.includes('Assistant'));
    assert.ok(option, 'Assistant is discoverable through the palette');
    click(option);
    await advance(25);
    assert.equal(useViewerStore.getState().sidebarActivePanel, 'assistant');
  });

  it('opens Linked records through its searchable palette command (#6643)', async () => {
    setLocale('en');
    useViewerStore.setState({ sidebarActivePanel: 'properties', sidebarHiddenIds: [], floatingPanels: [], poppedOutIds: [] });
    render(<BimReactContext.Provider value={{} as BimContext}><CommandPalette open onOpenChange={() => {}} /></BimReactContext.Provider>);
    const search = document.querySelector('input') as HTMLInputElement;
    assert.ok(search);
    typeInto(search, 'Linked records');
    const linkedRecords = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find(option => option.textContent?.includes('Linked records'));
    assert.ok(linkedRecords, 'Linked records is reachable through the command palette');
    click(linkedRecords);
    await advance(25);
    assert.equal(useViewerStore.getState().sidebarActivePanel, 'semantic', 'the command opens the semantic workspace panel');
  });

  it('renders the same localized validation name in the rail, ribbon and palette', () => {
    registerLocale('panel-name-parity-5858', { 'validationPanel.title': TITLE });
    setLocale('panel-name-parity-5858');
    useViewerStore.setState({
      sidebarOrder: WORKSPACE_PANELS.map((panel) => panel.id),
      sidebarHiddenIds: [],
      sidebarCustomizing: false,
      sidebarMode: 'expanded',
      sidebarActivePanel: 'properties',
      floatingPanels: [],
      poppedOutIds: [],
    });

    render(<ActivityBar />);
    assert.ok(document.querySelector(`button[aria-label="${TITLE}"]`), 'rail uses the panel title');
    cleanup();

    const ribbon = render(<AnalyzeTab />);
    const ribbonButton = [...ribbon.querySelectorAll('button')].find((button) => button.textContent?.includes(TITLE));
    assert.ok(ribbonButton, 'ribbon uses the panel title');
    assert.equal(ribbonButton.getAttribute('aria-label'), TITLE, 'ribbon announces the panel title, not its descriptive tooltip');
    const descriptionId = ribbonButton.getAttribute('aria-describedby');
    assert.ok(descriptionId, 'ribbon button links its descriptive tooltip');
    assert.equal(document.getElementById(descriptionId)?.textContent, 'IDS validation');
    cleanup();

    render(
      <BimReactContext.Provider value={{} as BimContext}>
        <CommandPalette open onOpenChange={() => {}} />
      </BimReactContext.Provider>,
    );
    const search = document.querySelector('input') as HTMLInputElement;
    assert.ok(search, 'palette search is mounted');
    typeInto(search, TITLE);
    assert.ok([...document.querySelectorAll('[role="option"]')].some((option) => option.textContent?.includes(TITLE)), 'palette uses the panel title');
    typeInto(search, 'IDS Validation');
    assert.ok([...document.querySelectorAll('[role="option"]')].some((option) => option.textContent?.includes(TITLE)), 'the former palette name still finds the panel');
    typeInto(search, 'Construction Schedule (Gantt)');
    assert.ok([...document.querySelectorAll('[role="option"]')].some((option) => option.textContent?.includes('Schedule (Gantt)')), 'the former schedule name still finds the panel');
    typeInto(search, 'Drawing (2D)');
    assert.ok([...document.querySelectorAll('[role="option"]')].some((option) => option.textContent?.includes('Drawing')), 'the former drawing name still finds the panel');
    cleanup();
  });

  it('renders Lists in the Analyze ribbon tab and toggles the Lists panel', () => {
    setLocale('en');
    useViewerStore.setState({ listPanelVisible: false });

    const ribbon = render(<AnalyzeTab />);
    const listsButton = ribbon.querySelector('button[data-command-id="panel:lists"]') as HTMLButtonElement | null;
    assert.ok(listsButton, 'Analyze tab renders the Lists ribbon button');
    assert.equal(listsButton.getAttribute('aria-label'), 'Lists');
    assert.ok(listsButton.querySelector('svg'), 'Lists ribbon button renders an SVG icon');
    const descriptionId = listsButton.getAttribute('aria-describedby');
    assert.ok(descriptionId, 'Lists ribbon button links its tooltip');
    assert.equal(document.getElementById(descriptionId)?.textContent, 'Entity lists');

    click(listsButton);
    assert.equal(useViewerStore.getState().listPanelVisible, true, 'clicking Lists opens the Lists panel');

    click(listsButton);
    assert.equal(useViewerStore.getState().listPanelVisible, false, 'clicking Lists again closes the Lists panel');
    cleanup();
  });

  it('renders BCF Topics in the Analyze ribbon tab (Check) and toggles the BCF panel (#13298)', () => {
    setLocale('en');
    useViewerStore.setState({ bcfPanelVisible: false });

    const ribbon = render(<AnalyzeTab />);
    const checkGroup = ribbon.querySelector('[role="group"][aria-label="Check"]');
    assert.equal(checkGroup !== null, true, 'Analyze tab renders the Check group');
    const bcfButton = checkGroup?.querySelector('button[data-command-id="panel:bcf"]') as HTMLButtonElement | null;
    assert.equal(bcfButton !== null, true, 'Check group renders the BCF Topics ribbon button');
    assert.equal(bcfButton?.getAttribute('aria-label'), 'BCF Topics');
    assert.equal(bcfButton?.getAttribute('aria-pressed'), 'false');
    assert.equal(bcfButton?.querySelector('svg') !== null, true, 'BCF Topics ribbon button renders an SVG icon');

    click(bcfButton!);
    assert.equal(useViewerStore.getState().bcfPanelVisible, true, 'clicking BCF Topics opens the BCF panel');
    assert.equal(bcfButton?.getAttribute('aria-pressed'), 'true', 'active BCF Topics ribbon button marks aria-pressed');

    click(bcfButton!);
    assert.equal(useViewerStore.getState().bcfPanelVisible, false, 'clicking BCF Topics again closes the BCF panel');
    assert.equal(bcfButton?.getAttribute('aria-pressed'), 'false', 'closed BCF Topics ribbon button clears aria-pressed');
    cleanup();
  });
});
