/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
Object.assign(globalThis, { __APP_VERSION__: '0.0.0-test' });
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, type ReactNode } from 'react';
import { createBimContext, type BimContext } from '@ifc-lite/sdk';
import { DEFAULT_FLAVOR_ID, packBundle, type AuthoringPlan, type Bundle, type DockContribution, type ExtensionManifest, type Flavor, type FlavorStorage, type SlotContribution } from '@ifc-lite/extensions';
import { BUILTIN_LENSES } from '@ifc-lite/lens';
import { useViewerStore } from '@/store';
import { resetFeaturesForTest } from '@/lib/features';
import { setLocale } from '@/i18n';
import { cleanup, click, render, renderCommits, settle, waitFor } from '@/test/render.js';
import { dismiss, getToasts } from '@/components/ui/toast-store.js';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog.js';
import { LocalBackend } from '@/sdk/local-backend';
import { createMainViewerToolHost } from '@/lib/agent-tools/main-viewer-host';
import { operationArtifacts } from '@/lib/agent-tools/operations/artifacts';
import type { ViewerOperationContext } from '@/lib/agent-tools/operations/contract';
import { coordinationFlavorOperations } from '@/lib/agent-tools/operations/coordination-flavors';
import { attachCoordinationExtensions } from '@/services/coordination-hosts';
import { ExtensionHostContext } from '@/sdk/ExtensionHostProvider.js';
import { ExtensionHostService } from '@/services/extensions/host.js';
import { captureNativeFlavor } from '@/services/extensions/flavor-capture.js';
import { FlavorService } from '@/services/extensions/flavor-service.js';
import { IdbFlavorStorage } from '@/services/extensions/idb-flavor-storage.js';
import { IdbLogStorage } from '@/services/extensions/idb-log-storage.js';
import { IdbExtensionStorage } from '@/services/extensions/idb-storage.js';
import { SLOT_PLACEMENTS } from '@/lib/extensions/slot-placements.js';
import { BrowsePanels } from '@/icons';
import { RibbonCommandLargeButton } from '@/components/viewer/ribbon/command-button.js';
import { AUTHOR_GROUPS } from '@/components/viewer/ribbon/ribbon-tabs.js';
import { anyRibbonCommandAvailable, isSurfaceCommandAvailable } from '@/components/viewer/surface-command-features.js';
import { surfaceCommand, SURFACE_COMMANDS } from '@/components/viewer/surface-command-registry.js';
import { ExtensionsPanel } from './ExtensionsPanel.js';
import { FlavorDialog } from './FlavorDialog.js';
import { FlavorIndicator } from './FlavorIndicator.js';
import { FlavorMergeDialog } from './FlavorMergeDialog.js';
import { PrivacyPanel } from './PrivacyPanel.js';
import { PlanCard } from './PlanCard.js';
import { ExtensionDockBody } from './ExtensionDockBody.js';
import { PromoteToolDialog } from './PromoteToolDialog.js';
import { SettingsDialog } from '@/components/viewer/settings/SettingsDialog.js';
import { ConversationLibrary } from '@/components/viewer/assistant/ConversationLibrary.js';
import { replaceEvidence, setConversationGenerationLanguage, useAssistant } from '@/lib/assistant/conversation.js';
import { setGenerationLanguagePreference } from '@/lib/assistant/language.js';
import { assistantLibrary, openConversation, useAssistantLibrary } from '@/lib/assistant/library.js';
import { decodeConversation } from '@/lib/assistant/persistence.js';
import { recipeRefusals, stepAvailability, type HostSnapshot } from '@/lib/assistant/reuse/recipe-availability.js';
import type { AssistantRecipe } from '@/lib/assistant/reuse/recipe.js';

const hosts: ExtensionHostService[] = [];

function createTestHost(): ExtensionHostService {
  const host = new ExtensionHostService({ sdk: {} as BimContext });
  hosts.push(host);
  return host;
}

function makeFlavor(id: string, name: string, overrides: Partial<Flavor> = {}): Flavor {
  return {
    schemaVersion: 1, id, name, description: `${name} description`,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    extensions: [], lenses: [], savedQueries: [], keybindings: [], layout: { state: {} }, settings: {},
    ...overrides,
  };
}

function renderHost(host: ExtensionHostService, ui: ReactNode): HTMLElement {
  return render(<ExtensionHostContext.Provider value={host}>{ui}</ExtensionHostContext.Provider>);
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

async function clearExtensionsDb(): Promise<void> {
  const logs = new IdbLogStorage();
  await Promise.all([new IdbExtensionStorage().clear(), new IdbFlavorStorage().clear(), logs.clearActions(), logs.clearAudit()]);
}

beforeEach(async () => {
  setLocale('en'); resetFeaturesForTest(); localStorage.clear(); await clearExtensionsDb();
  useViewerStore.getState().resetSidebarLayout();
  useViewerStore.setState({ flavorDialogRequested: false, ganttPanelVisible: false, scriptPanelVisible: false, extensionsPanelVisible: false });
});

afterEach(async () => {
  cleanup();
  while (hosts.length > 0) { const host = hosts.pop(); if (host) await host.dispose(); }
  resetFeaturesForTest(); localStorage.clear(); await clearExtensionsDb();
});

describe('Flavors & Extensions customization regressions (#13302)', () => {
  it('exposes extensions:flavors on ribbon+palette and shows profile pill in ExtensionsPanel', async () => {
    const cmd = SURFACE_COMMANDS.find((c) => c.id === 'extensions:flavors');
    assert.ok(cmd && cmd.surfaces.includes('ribbon') && cmd.surfaces.includes('palette'));

    const host = createTestHost();
    const ui = renderHost(host, <ExtensionsPanel />);
    await settle();
    const profileButton = ui.querySelector<HTMLButtonElement>('button[aria-label*="open the profile dialog"]');
    assert.ok(profileButton, 'ExtensionsPanel renders visible Profiles pill even before a custom flavor is active');
    click(profileButton);
    assert.equal(useViewerStore.getState().flavorDialogRequested, true);
  });

  it('captures enabled extensions, excludes untouched built-in lenses, allows snapshot/empty create & default layout reset', async () => {
    const host = createTestHost();
    await host.init();

    // Install one dummy extension bundle and capture into a new flavor.
    const manifest: ExtensionManifest = { manifestVersion: 1, id: 'com.example.capture-test', name: 'Capture Test', description: 'test', version: '1.0.0', engines: { ifcLiteSdk: '>=0.0.0' }, capabilities: ['model.read'], activation: ['onStartup'], contributes: {}, entry: {} };
    const files = new Map<string, { path: string; bytes: Uint8Array; text?: string }>();
    const mText = JSON.stringify(manifest); files.set('manifest.json', { path: 'manifest.json', bytes: new TextEncoder().encode(mText), text: mText });
    const installed = await host.installFromBytes(packBundle({ manifest, files, source: { kind: 'memory' } } satisfies Bundle), ['model.read']);
    assert.equal(installed.ok, true);

    const captured = captureNativeFlavor(makeFlavor('flv.empty', 'Empty'), [
      { id: manifest.id, version: manifest.version, source: 'local', bundleHash: installed.record.bundleHash, grantedCapabilities: ['model.read'], enabled: true },
    ]);
    assert.equal(captured.lenses.length, 0);
    assert.equal(captured.extensions.length, 1);

    useViewerStore.getState().setSidebarWidthPct(38);
    renderHost(host, <><ConfirmDialogHost /><FlavorDialog open onClose={() => {}} /></>);
    await settle();

    await waitFor(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.includes('New profile')), 'FlavorDialog New profile button renders in dialog portal');
    const newProfileBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('New profile'));
    assert.ok(newProfileBtn);
    click(newProfileBtn); await settle();
    const toggleModeBtn = document.querySelector<HTMLButtonElement>('button[title*="snapshot"], button[title*="empty"]');
    assert.ok(toggleModeBtn);
    assert.equal(toggleModeBtn.disabled, false, 'snapshot toggle works even when live custom lens count is 0');

    const resetBtn = document.querySelector<HTMLButtonElement>('button[title*="Recreate the Default baseline"]');
    assert.ok(resetBtn);
    click(resetBtn);
    await waitFor(() => [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].some((b) => b.textContent?.trim() === 'Confirm'), 'Confirm dialog opens on Reset');
    const confirmBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((b) => b.textContent?.trim() === 'Confirm');
    assert.ok(confirmBtn);
    click(confirmBtn);
    await waitFor(() => useViewerStore.getState().sidebarWidthPct !== 38, 'resetToDefaults invokes switchFlavor(DEFAULT_FLAVOR_ID) and resets sidebar layout');
  });

  it('three-way FlavorMergeDialog preserves ours settings and explicit ours extension choice when ancestor is absent', async () => {
    const host = createTestHost();
    await host.init();
    const oursFlavor = makeFlavor('flv.ours', 'Ours', {
      layout: { state: { sidebar: { widthPct: 30 } } }, settings: { clash: { rules: ['r1'] } }, keybindings: [{ command: 'dock.run', key: 'Ctrl+@', when: 'a' }],
      extensions: [{ id: 'com.example.ext', version: '1.0.0', source: 'local', bundleHash: 'h1', grantedCapabilities: ['model.read'], enabled: true }, { id: 'com.example.caps', version: '1.0.0', source: 'local', bundleHash: 'c1', grantedCapabilities: ['model.read', 'network.fetch:*'], enabled: true }],
    });
    const theirsFlavor = makeFlavor('flv.theirs', 'Theirs', {
      settings: { otherSetting: 42 }, keybindings: [{ command: 'dock.run', key: 'Ctrl+@', when: 'b' }],
      extensions: [{ id: 'com.example.ext', version: '2.0.0', source: 'registry', bundleHash: 'h2', grantedCapabilities: ['model.read'], enabled: true }, { id: 'com.example.caps', version: '1.0.0', source: 'local', bundleHash: 'c1', grantedCapabilities: ['model.read'], enabled: true }],
    });
    await host.flavors.put(oursFlavor, 'seed');
    await host.flavors.activate(oursFlavor.id);

    let mergedResult: Flavor | undefined;
    renderHost(host, <FlavorMergeDialog open theirs={theirsFlavor} onClose={() => {}} onMerged={(m) => { mergedResult = m; }} />);
    await waitFor(() => document.querySelectorAll('[role="radiogroup"]').length === 3, 'all three conflict radio groups mount');
    const findGroup = (needle: string) => [...document.querySelectorAll('[role="radiogroup"]')].find((el) => el.getAttribute('aria-label')?.includes(needle));
    const capsGroup = findGroup('com.example.caps');
    assert.ok(capsGroup && !capsGroup.querySelector('[aria-checked="true"]'), 'capability conflict starts unselected instead of pre-selecting ours');
    // Pick explicit "Ours" (1.0.0) on com.example.ext and "Theirs" on keybinding dock.run@Ctrl+@, leaving com.example.caps untouched.
    const oursRadio = [...(findGroup('com.example.ext')?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])].find((b) => b.getAttribute('aria-label')?.includes('Ours'));
    const theirsKbRadio = [...(findGroup('dock.run@Ctrl+@')?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])].find((b) => b.getAttribute('aria-label')?.includes('Theirs'));
    assert.ok(oursRadio && theirsKbRadio); click(oursRadio); click(theirsKbRadio); await settle();
    const saveBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Save merged profile'));
    assert.ok(saveBtn); click(saveBtn); await waitFor(() => !!mergedResult, 'merged flavor saved');
    assert.deepEqual([mergedResult!.layout, mergedResult!.settings.clash, mergedResult!.settings.otherSetting], [oursFlavor.layout, { rules: ['r1'] }, 42]);
    const ext = mergedResult!.extensions.find((e) => e.id === 'com.example.ext');
    assert.deepEqual([ext?.version, ext?.bundleHash, ext?.source], ['1.0.0', 'h1', 'local']);
    assert.deepEqual(mergedResult!.extensions.find((e) => e.id === 'com.example.caps')?.grantedCapabilities, ['model.read'], 'untouched capability conflict preserves restrictive intersection');
    assert.equal(mergedResult!.keybindings.find((k) => k.command === 'dock.run' && k.key === 'Ctrl+@')?.when, 'b', 'keybinding choice matches composite command@key literally when key contains @');
  });

  it('marks flowLibrary slot RENDERED, stops log clear debounce race, and gates PrivacyPanel/Settings', async () => {
    assert.equal(SLOT_PLACEMENTS.flowLibrary.status, 'rendered');

    const logStorage = new IdbLogStorage();
    logStorage.appendAction({ seq: 1, ts: '2026-01-01T00:00:00.000Z', intent: 'lens.apply', params: { id: 'l1' }, success: true });
    await logStorage.clearActions();
    await new Promise((r) => setTimeout(r, 300));
    const afterClear = await logStorage.loadActions();
    assert.equal(afterClear.length, 0, 'queued action before clearActions must not flush after IDB clear');

    const host = createTestHost();
    await host.init();
    const flvA = makeFlavor('flv.a', 'Alpha', { promptOverlay: { content: 'Alpha overlay', updatedAt: '2026-01-01T00:00:00.000Z' } });
    const flvB = makeFlavor('flv.b', 'Beta', { promptOverlay: { content: 'Beta overlay', updatedAt: '2026-01-01T00:00:00.000Z' } });
    await host.flavors.put(flvA, 'a'); await host.flavors.put(flvB, 'b'); await host.flavors.activate('flv.a');

    const privacyUi = renderHost(host, <PrivacyPanel />);
    const getTextarea = () => privacyUi.querySelector<HTMLTextAreaElement>('textarea');
    await waitFor(() => getTextarea()?.value === 'Alpha overlay', 'loads Alpha overlay');
    act(() => { setFieldValue(getTextarea()!, 'Unsaved Alpha edit'); });
    await act(async () => { await host.flavors.activate('flv.b'); });
    await waitFor(() => getTextarea()?.value === 'Beta overlay', 'switching active flavor resets dirty draft instead of leaking Alpha draft into Beta');

    cleanup();
    const defaultSettingsUi = renderHost(host, <SettingsDialog open section="general" onSectionChange={() => {}} onOpenChange={() => {}} />);
    await settle();
    assert.equal([...document.querySelectorAll('[role="tab"]')].some((el) => el.textContent?.toLowerCase().includes('privacy')), true, 'Privacy tab renders under default features');
    void defaultSettingsUi;
    cleanup();

    resetFeaturesForTest({ default: 'all', disable: ['privacy.analytics', 'automate.extensions'] });
    const settingsUi = renderHost(host, <SettingsDialog open section="general" onSectionChange={() => {}} onOpenChange={() => {}} />);
    await settle();
    assert.equal([...document.querySelectorAll('[role="tab"]')].some((el) => el.textContent?.toLowerCase().includes('privacy')), false, 'Privacy tab hides when both privacy.analytics and automate.extensions are disabled');
    void settingsUi;
  });

  it('fixes FlavorIndicator stale state, PlanCard capability uncheck/blank summary, ExtensionDockBody state, and PromoteToolDialog reset', async () => {
    const flavor: Flavor = makeFlavor('flv.custom', 'Custom Profile');
    assert.equal(DEFAULT_FLAVOR_ID, 'flv.default');
    const host = createTestHost();
    // Without active host and runtime, FlavorIndicator stays unmounted.
    const emptyIndicator = render(<FlavorIndicator />);
    assert.equal(emptyIndicator.textContent, '');
    cleanup();

    const plan: AuthoringPlan = { summary: 'My plan', rationale: 'Why', contributions: [], capabilities: ['model.read'], triggers: [], widgets: [], tests: [] };
    const planUi = render(<PlanCard plan={plan} onApprove={() => {}} onCancel={() => {}} />);
    const checkbox = planUi.querySelector<HTMLInputElement>('input[type="checkbox"]');
    assert.ok(checkbox);
    assert.equal(checkbox.checked, true);
    click(checkbox); await settle();
    const stillThere = planUi.querySelector<HTMLInputElement>('input[type="checkbox"]');
    assert.ok(stillThere, 'unchecking capability leaves checkbox mounted');
    assert.equal(stillThere.checked, false);

    const summaryInput = planUi.querySelector<HTMLInputElement>('input[aria-label="Plan summary"]');
    assert.ok(summaryInput);
    act(() => { setFieldValue(summaryInput, '   '); });
    const authorBtn = [...planUi.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Author it'));
    assert.ok(authorBtn);
    assert.equal(authorBtn.disabled, true, 'blank summary disables PlanCard submit');
    cleanup();

    const widgetJson = JSON.stringify({ type: 'Stack', direction: 'vertical', children: [{ type: 'Field', variant: 'text', label: 'Status', binding: 'status' }, { type: 'Button', label: 'Run dock cmd', command: 'dock.run' }] });
    const dockManifest: ExtensionManifest = { manifestVersion: 1, id: 'com.example.dock', name: 'Dock', description: 'dock', version: '1.0.0', engines: { ifcLiteSdk: '>=0.0.0' }, capabilities: ['model.read'], activation: ['onStartup'], contributes: {}, entry: {} };
    const dockFiles = new Map<string, { path: string; bytes: Uint8Array; text?: string }>([['widget.json', { path: 'widget.json', bytes: new TextEncoder().encode(widgetJson), text: widgetJson }]]);
    host.loader.getBundle = () => ({ manifest: dockManifest, files: dockFiles, source: { kind: 'memory' } });
    host.runCommand = async () => ({ value: { status: 'StateUpdated!' }, logs: [], durationMs: 1 });
    const contribution: SlotContribution<DockContribution> = { extensionId: 'com.example.dock', slot: 'dock.bottom', payload: { id: 'main', title: 'Main', widget: 'widget.json', slot: 'dock.bottom' } };
    host.slotRegistry.register('com.example.dock', [contribution]);
    const dockUi = renderHost(host, <ExtensionDockBody contribution={contribution} />);
    await waitFor(() => !!dockUi.querySelector('button'), 'widget button renders');
    click(dockUi.querySelector('button')!);
    await waitFor(() => dockUi.querySelector<HTMLInputElement>('input[aria-label="Status"]')?.value === 'StateUpdated!', 'runCommand return object updates ExtensionDockBody widget state');
    cleanup();

    const renderPromo = (open: boolean) => <ExtensionHostContext.Provider value={host}><PromoteToolDialog open={open} source="console.log(1)" onClose={() => {}} /></ExtensionHostContext.Provider>;
    const promo = renderCommits(renderPromo(true), () => document.querySelector<HTMLInputElement>('input[placeholder*="Ctrl"], input[placeholder*="e.g."]')?.value ?? '');
    const hotkeyInput = document.querySelector<HTMLInputElement>('input[placeholder*="Ctrl"], input[placeholder*="e.g."]');
    assert.ok(hotkeyInput, 'PromoteToolDialog hotkey input renders'); act(() => { setFieldValue(hotkeyInput, 'Alt+K'); }); assert.equal(hotkeyInput.value, 'Alt+K');
    promo.rerender(renderPromo(false)); promo.rerender(renderPromo(true));
    assert.equal(document.querySelector<HTMLInputElement>('input[placeholder*="Ctrl"], input[placeholder*="e.g."]')?.value, '', 'closing and reopening PromoteToolDialog clears prior hotkey');
    void flavor;
    cleanup();

    // Assistant language explicit selection: save + reopen preserves false vs true, plus disabled-panel recipe refusals.
    const prevChatModel = useViewerStore.getState().chatActiveModel;
    useViewerStore.setState({ chatActiveModel: 'openai/gpt-test' });
    await assistantLibrary.initialize();
    const capturedAt = '2026-01-01T00:00:00.000Z';
    const makeEv = (id: string) => ({ id, source: 'clash' as const, capturedAt, models: [], contextStamp: { mutationVersion: 0, geometryContentVersion: 0 }, reportStamp: null, sourceIdentity: null, payload: JSON.stringify({ source: 'clash', capturedAt, totalRows: 0, includedRows: 0, projectionTruncated: false }), totalRows: 0, includedRows: 0, projectionTruncated: false });
    try {
      act(() => { setGenerationLanguagePreference(null); replaceEvidence(makeEv('conv-default')); });
      assert.equal(useAssistant.getState().languageExplicit, false);
      const libUi = render(<ConversationLibrary />);
      const saveBtn = () => [...libUi.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Save conversation')!;
      click(saveBtn());
      await waitFor(() => useAssistantLibrary.getState().status.items['conv-default'] === 'saved' && !saveBtn().disabled, 'default conversation saved');
      const savedDefault = useAssistantLibrary.getState().entries.find((e) => e.id === 'conv-default')!;
      assert.ok(savedDefault.language); assert.equal(savedDefault.languageExplicit, false);
      act(() => { setConversationGenerationLanguage('fr'); });
      assert.equal(useAssistant.getState().languageExplicit, true);
      act(() => { openConversation(savedDefault); });
      assert.equal(useAssistant.getState().languageExplicit, false, 'reopening default-language conversation keeps languageExplicit false');

      act(() => { replaceEvidence(makeEv('conv-explicit')); setConversationGenerationLanguage('de'); });
      await settle();
      assert.equal(useAssistant.getState().language.generation, 'de'); assert.equal(useAssistant.getState().languageExplicit, true);
      click(saveBtn());
      await waitFor(() => useAssistantLibrary.getState().status.items['conv-explicit'] === 'saved' && !saveBtn().disabled, 'explicit conversation saved');
      const savedExplicit = useAssistantLibrary.getState().entries.find((e) => e.id === 'conv-explicit')!;
      assert.equal(savedExplicit.languageExplicit, true);
      assert.equal(savedExplicit.language?.generation, 'de');
      act(() => { replaceEvidence(makeEv('conv-next')); });
      assert.equal(useAssistant.getState().languageExplicit, true, 'new conversation preserves user default generation language');
      assert.equal(useAssistant.getState().language.generation, 'de');
      act(() => { setGenerationLanguagePreference(null); replaceEvidence(makeEv('conv-reset')); });
      assert.equal(useAssistant.getState().languageExplicit, false);
      act(() => { openConversation(savedExplicit); });
      assert.equal(useAssistant.getState().languageExplicit, true, 'reopening explicitly selected conversation keeps languageExplicit true');
      assert.equal(useAssistant.getState().language.generation, 'de');
      act(() => { openConversation({ ...savedExplicit, languageExplicit: undefined }); });
      assert.equal(useAssistant.getState().languageExplicit, false, 'legacy conversation without languageExplicit resets flag');
      assert.equal(decodeConversation({ ...savedExplicit, language: undefined, languageExplicit: true }), null);
      assert.equal(useAssistant.getState().messages.length, 0);
    } finally {
      await Promise.all([assistantLibrary.put('conv-default', null), assistantLibrary.put('conv-explicit', null)]);
      setGenerationLanguagePreference(null); useViewerStore.setState({ chatActiveModel: prevChatModel }); cleanup();
    }
    resetFeaturesForTest({ default: 'all', disable: ['check.bcf'] });
    const hostSnap: HostSnapshot = { modelCount: 1, readySources: new Set(), clashResult: false, validationReport: false, compareResult: false, flowGraph: false, assistantModel: true, bcfServer: true, savedFlowIds: new Set(), flowClean: true };
    const recipe: AssistantRecipe = { version: 1, id: 'bcf-rec', origin: 'conversation', revision: 1, title: 'Publish', description: '', createdAt: '2026-01-01T00:00:00.000Z', steps: [{ kind: 'publish', target: 'bcf' }] };
    assert.equal(stepAvailability(recipe.steps[0], hostSnap).available, false);
    assert.equal(recipeRefusals(recipe, hostSnap).length > 0, true);
  });

  it('clears PrivacyPanel dirty draft and FlavorIndicator chip across host switches even when flavor id matches', async () => {
    const hostA = createTestHost(), hostB = createTestHost();
    const flvHostA = makeFlavor(DEFAULT_FLAVOR_ID, 'Default', { promptOverlay: { content: 'hostA persisted', updatedAt: '2026-01-01T00:00:00.000Z' } });
    const flvHostB = makeFlavor(DEFAULT_FLAVOR_ID, 'Default', { promptOverlay: { content: 'hostB persisted', updatedAt: '2026-01-02T00:00:00.000Z' } });
    hostA.flavors.getActive = async () => flvHostA;
    hostB.flavors.getActive = async () => flvHostB;

    const privacy = renderCommits(<ExtensionHostContext.Provider value={hostA}><PrivacyPanel /></ExtensionHostContext.Provider>, (el) => el.querySelector<HTMLTextAreaElement>('textarea')?.value ?? '');
    const getTextarea = () => privacy.container.querySelector<HTMLTextAreaElement>('textarea');
    await waitFor(() => getTextarea()?.value === 'hostA persisted', 'loads hostA default flavor overlay');
    act(() => { setFieldValue(getTextarea()!, 'hostA dirty draft'); }); assert.equal(getTextarea()?.value, 'hostA dirty draft');
    privacy.rerender(<ExtensionHostContext.Provider value={hostB}><PrivacyPanel /></ExtensionHostContext.Provider>);
    await waitFor(() => getTextarea()?.value === 'hostB persisted', 'switching host resets dirty draft even when active flavor id matches');
    cleanup();
    const indHostA = createTestHost(), indHostB = createTestHost();
    indHostA.flavors.getActive = async () => makeFlavor('flv.custom', 'Custom Host A');
    indHostB.flavors.getActive = () => new Promise<Flavor | undefined>(() => {});
    const indicator = renderCommits(<ExtensionHostContext.Provider value={indHostA}><FlavorIndicator /></ExtensionHostContext.Provider>, (el) => el.querySelector('button') !== null);
    await waitFor(() => indicator.container.querySelector('button') !== null, 'FlavorIndicator renders custom flavor chip for first host');
    const commitsOnSwap = indicator.rerender(<ExtensionHostContext.Provider value={indHostB}><FlavorIndicator /></ExtensionHostContext.Provider>);
    assert.equal(commitsOnSwap.every((shown) => !shown), true, 'switching hosts clears prior host flavor chip immediately while new host resolves');
    assert.equal(indicator.container.querySelector('button'), null);
    indHostA.flavors.getActive = () => new Promise<Flavor | undefined>(() => {});
    indicator.rerender(<ExtensionHostContext.Provider value={null}><FlavorIndicator /></ExtensionHostContext.Provider>);
    indicator.rerender(<ExtensionHostContext.Provider value={indHostA}><FlavorIndicator /></ExtensionHostContext.Provider>);
    assert.equal(indicator.container.querySelector('button'), null, 'reattaching detached host clears cached profile until resolved');
  });

  it('disables extensions:flavors across ribbon, command availability, and run handler when automate.extensions is off', () => {
    const cmd = surfaceCommand('extensions:flavors', 'ribbon'); assert.equal(isSurfaceCommandAvailable(cmd), true);
    const enabledBtn = render(<RibbonCommandLargeButton commandId="extensions:flavors" icon={BrowsePanels} />);
    assert.ok(enabledBtn.querySelector('[data-command-id="extensions:flavors"]'));
    useViewerStore.setState({ flavorDialogRequested: false }); cmd.run({ surface: 'ribbon' });
    assert.equal(useViewerStore.getState().flavorDialogRequested, true, 'positive control: enabled run sets flavorDialogRequested');
    cleanup();
    resetFeaturesForTest({ default: 'all', disable: ['automate.extensions'] });
    assert.equal(isSurfaceCommandAvailable(cmd), false); assert.equal(anyRibbonCommandAvailable(AUTHOR_GROUPS.customize), false);
    const btnUi = render(<RibbonCommandLargeButton commandId="extensions:flavors" icon={BrowsePanels} />);
    assert.equal(btnUi.querySelector('[data-command-id="extensions:flavors"]'), null);
    useViewerStore.setState({ flavorDialogRequested: false }); cmd.run({ surface: 'ribbon' });
    assert.equal(useViewerStore.getState().flavorDialogRequested, false, 'run refuses to request FlavorDialog when automate.extensions is disabled');
  });

  it('recomputes PlanCard overall risk tier from checked draft capabilities', async () => {
    const plan: AuthoringPlan = { summary: 'Network check', rationale: 'Verify risk computation on unchecked capabilities', contributions: [], capabilities: ['model.read', 'network.fetch:*'], triggers: [], widgets: [], tests: [] };
    const approvals: AuthoringPlan[] = [], planUi = render(<PlanCard plan={plan} onApprove={(next) => approvals.push(next)} onCancel={() => {}} />);
    const card = planUi.firstElementChild as HTMLElement | null; assert.ok(card);
    assert.equal(card.className.includes('border-destructive/50'), true, 'red capability sets high-risk border initially');
    const netCheckbox = planUi.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label*="network.fetch:*"]');
    assert.ok(netCheckbox); assert.equal(netCheckbox.checked, true); click(netCheckbox); await settle();
    assert.equal(card.className.includes('border-destructive/50'), false, 'unchecking red capability clears high-risk card border');
    assert.ok(planUi.querySelector('input[type="checkbox"][aria-label*="network.fetch:*"]'), 'unchecked red capability stays visible for re-enabling');
    const authorBtn = [...planUi.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Author it'));
    assert.ok(authorBtn); click(authorBtn); assert.deepEqual(approvals[0]?.capabilities, ['model.read']);
  });

  it('detects lens drift symmetrically without legacy built-in false positives, gates partial switch toasts, and serializes saves', async () => {
    const host = createTestHost();
    await host.init();
    const flvBuiltIn = makeFlavor('flv.with-builtin', 'Built-in Lens Profile', { lenses: [{ id: 'builtin-fire', name: 'Fire', definition: {} }] });
    await host.flavors.put(flvBuiltIn, 'seed');
    await host.flavors.activate(flvBuiltIn.id);
    const prevLenses = useViewerStore.getState().savedLenses;
    const customLens = { ...BUILTIN_LENSES[0], id: 'custom-new', name: 'Custom New', builtin: false };
    useViewerStore.setState({ savedLenses: [customLens] });
    try {
      renderHost(host, <FlavorDialog open onClose={() => {}} />);
      await waitFor(() => document.body.textContent?.includes('2 uncaptured') ?? false, 'counts added custom lens and missing captured lens symmetrically');
      await act(async () => { await host.flavors.put(JSON.parse(JSON.stringify(captureNativeFlavor(flvBuiltIn))) as Flavor, 'capture'); });
      await waitFor(() => !(document.body.textContent?.includes('uncaptured') ?? false), 'clears uncaptured badge once live custom lens is captured');
      act(() => { useViewerStore.setState({ savedLenses: [{ ...customLens, name: 'Custom Edited' }] }); });
      await waitFor(() => document.body.textContent?.includes('1 uncaptured') ?? false, 'restores uncaptured badge when captured lens is edited while keeping its id');
      const modBuiltin = { ...BUILTIN_LENSES[0], name: 'Modified Built-in' };
      act(() => { useViewerStore.setState({ savedLenses: [modBuiltin] }); });
      await act(async () => { await host.flavors.put(JSON.parse(JSON.stringify(captureNativeFlavor(flvBuiltIn))) as Flavor, 'capture-mod'); });
      await waitFor(() => !(document.body.textContent?.includes('uncaptured') ?? false), 'clears uncaptured badge once modified built-in lens is captured');
      act(() => { useViewerStore.setState({ savedLenses: [BUILTIN_LENSES[0]] }); });
      await waitFor(() => document.body.textContent?.includes('1 uncaptured') ?? false, 'shows uncaptured badge when captured modified built-in lens is reverted');
      const legacyUntouched = makeFlavor('flv.legacy-builtin', 'Legacy Untouched', { lenses: [{ id: BUILTIN_LENSES[0].id, name: BUILTIN_LENSES[0].name, definition: JSON.parse(JSON.stringify(BUILTIN_LENSES[0])) }] });
      await act(async () => { await host.flavors.put(legacyUntouched, 'seed-legacy'); await host.flavors.activate(legacyUntouched.id); });
      await waitFor(() => (document.body.textContent?.includes('Legacy Untouched') ?? false) && !(document.body.textContent?.includes('uncaptured') ?? false), 'legacy untouched built-in lens produces zero false drift');

      const findBtn = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(label));
      const clearToasts = () => getToasts().forEach((item) => dismiss(item.id));
      host.switchFlavor = async () => ({ unapplied: [{ part: 'layout', reason: 'unavailable', message: 'storage blocked' }] });
      const iflvBytes = await host.flavors.exportFlavor(legacyUntouched.id); clearToasts();
      const fileInput = document.querySelector<HTMLInputElement>('input[type="file"][accept=".iflv"]')!;
      Object.defineProperty(fileInput, 'files', { configurable: true, value: [new File([new Uint8Array(iflvBytes)], 'legacy.iflv')] });
      act(() => { fileInput.dispatchEvent(new Event('change', { bubbles: true })); });
      await waitFor(() => Boolean(findBtn('Replace existing') && !findBtn('Replace existing')!.disabled), 'import preview renders');
      click(findBtn('Replace existing')!);
      await waitFor(() => !(document.body.textContent?.includes('Import preview') ?? false) && getToasts().some((t) => t.type === 'error'), 'active replace partial switch emits error toast and closes preview');
      assert.equal(getToasts().some((t) => t.type === 'success'), false, 'partial active replace suppresses success toast'); clearToasts();
      await waitFor(() => Boolean(findBtn('New profile') && !findBtn('New profile')!.disabled), 'New profile button ready'); click(findBtn('New profile')!);
      await waitFor(() => document.querySelector<HTMLInputElement>('input[placeholder="Empty workspace"]') !== null, 'empty profile input renders');
      act(() => { setFieldValue(document.querySelector<HTMLInputElement>('input[placeholder="Empty workspace"]')!, 'Partial Empty'); });
      click([...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Create')!);
      await waitFor(() => getToasts().some((t) => t.type === 'error'), 'empty create partial switch emits error toast');
      assert.equal(getToasts().some((t) => t.type === 'success'), false, 'partial empty create suppresses success toast'); clearToasts();
    } finally { useViewerStore.setState({ savedLenses: prevLenses }); cleanup(); }

    const raceHost = createTestHost(); let resolveFirst!: (flavor: Flavor | undefined) => void; let callCount = 0;
    const profA = makeFlavor('flv.race-a', 'Profile A', { promptOverlay: { content: 'A text', updatedAt: '2026-01-01T00:00:00.000Z' } });
    const profB = makeFlavor('flv.race-b', 'Profile B', { promptOverlay: { content: 'B text', updatedAt: '2026-01-02T00:00:00.000Z' } });
    let onFlavorListener: (() => void) | undefined; raceHost.flavors.onChange = (cb) => { onFlavorListener = cb; return () => { onFlavorListener = undefined; }; };
    raceHost.flavors.getActive = () => (++callCount === 1 ? new Promise<Flavor | undefined>((r) => { resolveFirst = r; }) : Promise.resolve(profB));
    const panelUi = renderHost(raceHost, <PrivacyPanel />); act(() => { onFlavorListener?.(); });
    const getTa = () => panelUi.querySelector<HTMLTextAreaElement>('textarea');
    await waitFor(() => getTa()?.value === 'B text', 'Profile B refresh loads'); act(() => { setFieldValue(getTa()!, 'Dirty B edit'); });
    await act(async () => { resolveFirst(profA); await Promise.resolve(); }); await settle();
    assert.equal(getTa()?.value, 'Dirty B edit', 'late Profile A resolution cannot overwrite Profile B dirty draft'); cleanup();

    const defA = makeFlavor(DEFAULT_FLAVOR_ID, 'Default', { promptOverlay: { content: 'A text', updatedAt: '2026-01-01T00:00:00.000Z' } });
    const store = new Map<string, Flavor>([[DEFAULT_FLAVOR_ID, defA], [profB.id, profB]]);
    let activeId: string | undefined = DEFAULT_FLAVOR_ID; const writeLog: string[] = [];
    const pendingWrites: Array<{ flavor: Flavor; reason?: string; release: () => void }> = [];
    const releaseNext = async () => { await act(async () => { pendingWrites.shift()!.release(); }); };
    const saveHost = createTestHost();
    Object.assign(saveHost, { flavors: new FlavorService({ storage: {
      putFlavor: (flv, reason) => new Promise<void>((resolve) => { pendingWrites.push({ flavor: flv, reason, release: () => { store.set(flv.id, flv); writeLog.push(`${reason}:${flv.promptOverlay?.content ?? ''}`); resolve(); } }); }),
      getFlavor: async (id) => store.get(id), listFlavors: async () => [...store.values()], deleteFlavor: async (id) => { store.delete(id); },
      getActiveId: async () => activeId, setActiveId: async (id) => { activeId = id; }, listSnapshots: async () => [], restoreSnapshot: async () => undefined, clear: async () => {},
    } satisfies FlavorStorage }) });
    const saveUi = renderHost(saveHost, <PrivacyPanel />), getSaveTa = () => saveUi.querySelector<HTMLTextAreaElement>('textarea');
    const getSaveBtn = () => [...saveUi.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Save overlay'));
    await waitFor(() => getSaveTa()?.value === 'A text', 'Default loads before in-flight save');
    act(() => { setFieldValue(getSaveTa()!, 'Pending A isolate'); }); act(() => { click(getSaveBtn()!); });
    await waitFor(() => pendingWrites.length === 1 && pendingWrites[0].flavor.promptOverlay?.content === 'Pending A isolate', 'Save A enters flight');
    await act(async () => { await saveHost.flavors.activate(profB.id); });
    await waitFor(() => getSaveTa()?.value === 'B text', 'switches to Profile B while Profile A save is pending');
    act(() => { setFieldValue(getSaveTa()!, 'Dirty B edit'); });
    assert.equal(getSaveBtn()?.disabled, false, 'Profile B save button stays enabled while dirty');
    await releaseNext(); await settle();
    assert.equal(getSaveTa()?.value, 'Dirty B edit', 'stale Profile A save cannot overwrite Profile B draft');
    assert.equal(getSaveBtn()?.disabled, false, 'stale Profile A save cannot clear Profile B dirty flag');

    // Shared queue preserves Save 1 -> Save 2 -> Reset order across profile switches without Save 2 overwriting Reset.
    await act(async () => { await saveHost.flavors.activate(DEFAULT_FLAVOR_ID); });
    await waitFor(() => getSaveTa()?.value === 'Pending A isolate', 'returns to Default after Save A committed');
    act(() => { setFieldValue(getSaveTa()!, 'Pending A v1'); }); act(() => { click(getSaveBtn()!); });
    await waitFor(() => pendingWrites.length === 1 && pendingWrites[0].flavor.promptOverlay?.content === 'Pending A v1', 'Save 1 enters flight');
    await act(async () => { await saveHost.flavors.activate(profB.id); }); await waitFor(() => getSaveTa()?.value === 'B text', 'brief switch to B');
    await act(async () => { await saveHost.flavors.activate(DEFAULT_FLAVOR_ID); }); await waitFor(() => getSaveTa()?.value === 'Pending A isolate', 'switch back while Save 1 is still pending');
    act(() => { setFieldValue(getSaveTa()!, 'Newer A v2'); }); act(() => { click(getSaveBtn()!); });
    const resetPromise = saveHost.flavors.resetToDefaults(); await settle();
    assert.equal(pendingWrites.length, 1, 'Save 2 and Reset queue behind Save 1');
    await releaseNext(); await waitFor(() => pendingWrites.length === 1 && pendingWrites[0].flavor.promptOverlay?.content === 'Newer A v2', 'Save 2 starts before Reset');
    await releaseNext(); await waitFor(() => pendingWrites.length === 1 && pendingWrites[0].reason === 'reset to defaults', 'Reset starts after Save 2');
    await act(async () => { pendingWrites.shift()!.release(); await resetPromise; });
    await waitFor(() => getSaveTa()?.value === '' && getSaveBtn()?.disabled === true, 'Reset completes cleanly');
    assert.equal(store.get(DEFAULT_FLAVOR_ID)?.promptOverlay, undefined, 'Save 2 cannot overwrite subsequent Reset');
    assert.deepEqual(writeLog, ['overlay edit:Pending A isolate', 'overlay edit:Pending A v1', 'overlay edit:Newer A v2', 'reset to defaults:']);

    // Queued overlay save reads latest captured lenses/extensions/layout inside the serialized operation.
    const capPromise = saveHost.flavors.put({
      ...store.get(DEFAULT_FLAVOR_ID)!, lenses: [{ id: 'l-cap', name: 'Cap', definition: {} }],
      extensions: [{ id: 'ext.cap', version: '1.0.0', source: 'local', bundleHash: '0'.repeat(64), grantedCapabilities: [], enabled: true }], layout: { state: { sidebar: { widthPct: 33 } } },
    }, 'capture current state');
    await waitFor(() => pendingWrites.length === 1 && pendingWrites[0].reason === 'capture current state', 'capture enters flight');
    act(() => { setFieldValue(getSaveTa()!, 'Overlay after capture'); }); act(() => { click(getSaveBtn()!); });
    await settle(); assert.equal(pendingWrites.length, 1, 'overlay save waits behind in-flight capture');
    await act(async () => { pendingWrites.shift()!.release(); await capPromise; });
    await waitFor(() => pendingWrites.length === 1 && pendingWrites[0].reason === 'overlay edit', 'overlay save runs after capture');
    await releaseNext(); await waitFor(() => getSaveBtn()?.disabled === true, 'overlay save commits');
    const finalFlavor = store.get(DEFAULT_FLAVOR_ID)!;
    assert.equal(finalFlavor.promptOverlay?.content, 'Overlay after capture');
    assert.deepEqual([finalFlavor.lenses.map((l) => l.id), finalFlavor.extensions.map((e) => e.id), finalFlavor.layout.state.sidebar], [['l-cap'], ['ext.cap'], { widthPct: 33 }]);
    cleanup();
    const comboUi = renderHost(saveHost, <><PrivacyPanel /><FlavorDialog open onClose={() => {}} /></>);
    const getComboTa = () => comboUi.querySelector<HTMLTextAreaElement>('textarea');
    const getComboSave = () => [...comboUi.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Save overlay'));
    await waitFor(() => getComboTa()?.value === 'Overlay after capture' && Boolean(document.querySelector('button[aria-label="Rename Default"]')), 'PrivacyPanel and FlavorDialog load');
    act(() => { setFieldValue(getComboTa()!, 'Overlay before rename'); }); act(() => { click(getComboSave()!); });
    await waitFor(() => pendingWrites.length === 1 && pendingWrites[0].reason === 'overlay edit', 'overlay save enters flight before rename');
    click(document.querySelector<HTMLButtonElement>('button[aria-label="Rename Default"]')!);
    act(() => { setFieldValue(document.querySelector<HTMLInputElement>('input[aria-label="Rename Default"]')!, 'Renamed Default'); });
    click(document.querySelector<HTMLButtonElement>('button[aria-label="Save name"]')!); await settle();
    assert.equal(pendingWrites.length, 1, 'rename queues behind in-flight overlay save');
    await releaseNext(); await waitFor(() => pendingWrites.length === 1 && pendingWrites[0].reason === 'renamed to "Renamed Default"', 'rename writes after overlay save');
    await releaseNext(); await waitFor(() => store.get(DEFAULT_FLAVOR_ID)?.name === 'Renamed Default', 'rename commits');
    assert.equal(store.get(DEFAULT_FLAVOR_ID)?.promptOverlay?.content, 'Overlay before rename', 'rename preserves concurrent overlay edit');
    await waitFor(() => Boolean(document.querySelector('button[aria-label="Rename Renamed Default"]')), 'renamed label updates');
    click(document.querySelector<HTMLButtonElement>('button[aria-label="Rename Renamed Default"]')!);
    click(document.querySelector<HTMLButtonElement>('button[aria-label="Save name"]')!); await settle();
    assert.equal(pendingWrites.length, 0, 'no-op rename skips persistence write');
    store.set(DEFAULT_FLAVOR_ID, { ...store.get(DEFAULT_FLAVOR_ID)!, updatedAt: '2026-01-01T00:00:00.000Z' });
    const detachCoord = attachCoordinationExtensions(saveHost);
    try {
      const editOp = coordinationFlavorOperations.find((op) => op.id === 'extensions.editFlavor')!, saveDefOp = coordinationFlavorOperations.find((op) => op.id === 'extensions.saveFlavorDefinition')!;
      const toolHost = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) })), commit = <T,>(w: () => T) => w();
      const ctx: ViewerOperationContext = { host: toolHost, commit, commitAsync: async (w) => w(), ownGeometry: async (w) => w(), retain: () => {}, artifacts: operationArtifacts(toolHost, commit) };
      act(() => { setFieldValue(getComboTa()!, 'Overlay before coord'); }); act(() => { click(getComboSave()!); });
      await waitFor(() => pendingWrites.length === 1 && pendingWrites[0].reason === 'overlay edit', 'overlay enters flight before coordination rename');
      const coordRejected = assert.rejects(editOp.execute({ id: DEFAULT_FLAVOR_ID, expected_updated_at: '2026-01-01T00:00:00.000Z', action: 'rename', name: 'Stale Coord' }, ctx), /changed|absent/i, 'coordination editFlavor re-checks updatedAt inside update queue');
      await releaseNext(); await settle(); while (pendingWrites.length > 0) await releaseNext(); await coordRejected;
      assert.equal(store.get(DEFAULT_FLAVOR_ID)?.promptOverlay?.content, 'Overlay before coord');
      store.set(DEFAULT_FLAVOR_ID, { ...store.get(DEFAULT_FLAVOR_ID)!, updatedAt: '2026-01-01T00:00:00.000Z' });
      act(() => { setFieldValue(getComboTa()!, 'Overlay before delete'); }); act(() => { click(getComboSave()!); });
      await waitFor(() => pendingWrites.length === 1 && pendingWrites[0].reason === 'overlay edit', 'overlay enters flight before delete');
      const delRejected = assert.rejects(editOp.execute({ id: DEFAULT_FLAVOR_ID, expected_updated_at: '2026-01-01T00:00:00.000Z', action: 'delete', name: '' }, ctx), /changed|absent/i, 'queued editFlavor delete rejects stale revision');
      await releaseNext(); await settle(); await delRejected;
      assert.equal(store.has(DEFAULT_FLAVOR_ID), true); assert.equal(store.get(DEFAULT_FLAVOR_ID)?.promptOverlay?.content, 'Overlay before delete');
      const def1 = saveDefOp.execute({ definition_json: JSON.stringify(makeFlavor('flv.race-create', 'First')), expected_updated_at: '' }, ctx);
      await waitFor(() => pendingWrites.length === 1 && pendingWrites[0].flavor.id === 'flv.race-create', 'first create enters queue');
      const def2Rejected = assert.rejects(saveDefOp.execute({ definition_json: JSON.stringify(makeFlavor('flv.race-create', 'Second')), expected_updated_at: '' }, ctx), /changed/i, 'concurrent saveFlavorDefinition create rejects inside queue');
      await releaseNext(); await def1; await settle(); while (pendingWrites.length > 0) await releaseNext(); await def2Rejected;
      assert.equal(store.get('flv.race-create')?.name, 'First');
    } finally { detachCoord(); }
    const switchCalls: string[] = []; saveHost.switchFlavor = async (id) => { switchCalls.push(id); return { unapplied: [] }; };
    const bytesA = await saveHost.flavors.exportFlavor(DEFAULT_FLAVOR_ID), findDialogBtn = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(label));
    const startReplace = async (bytes: Uint8Array, tag: string) => {
      const inp = document.querySelector<HTMLInputElement>('input[type="file"][accept=".iflv"]')!;
      Object.defineProperty(inp, 'files', { configurable: true, value: [new File([new Uint8Array(bytes)], `${tag}.iflv`)] });
      act(() => { inp.dispatchEvent(new Event('change', { bubbles: true })); });
      await waitFor(() => Boolean(findDialogBtn('Replace existing') && !findDialogBtn('Replace existing')!.disabled), `preview ${tag}`);
      click(findDialogBtn('Replace existing')!); await waitFor(() => pendingWrites.length === 1 && pendingWrites[0].reason === 'imported', `import ${tag}`);
    };
    await startReplace(bytesA, 'a-to-b'); await act(async () => { await saveHost.flavors.activate(profB.id); });
    await releaseNext(); await waitFor(() => !(document.body.textContent?.includes('Import preview') ?? false), 'a-to-b closes preview');
    assert.deepEqual(switchCalls, [], 'replace import skips switchFlavor when active flavor switched away during import');
    await waitFor(() => getComboTa()?.value === 'B text', 'dialog refreshes to profB before B->A import'); await settle();
    await startReplace(bytesA, 'b-to-a'); await act(async () => { await saveHost.flavors.activate(DEFAULT_FLAVOR_ID); });
    await releaseNext(); await waitFor(() => !(document.body.textContent?.includes('Import preview') ?? false), 'b-to-a closes preview');
    assert.deepEqual(switchCalls, [DEFAULT_FLAVOR_ID], 'replace import runs switchFlavor when active flavor switched to target during import');
  });
});
