/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { describe, it, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { PropertyValueType } from '@ifc-lite/data';
import { IfcParser } from '@ifc-lite/parser';
import { useViewerStore } from '@/store/index.js';
import type { FederatedModel } from '@/store/types.js';
import { toast } from '@/components/ui/toast';
import { posthog } from '@/lib/analytics';
import { downloadedNames, clearDownloads } from '@/test/download-capture';
import { advance, waitFor } from '@/test/render';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { TooltipProvider } from '@/components/ui/tooltip';
import { registerLocale, resolve, setLocale } from '@/i18n/registry';
import { buildChangedArtifacts } from '@/lib/export/changed-artifacts';
import { leftOutNote, skipReason } from '@/lib/export/changed-model-export';
import { ExportChangesButton } from './ExportChangesButton.js';
import { reportChangesExport } from './ExportChangesWarnings.js';
import * as layoutHosts from './ViewerLayoutLazyHosts.js';
import { FIXTURE_WALL_A, parseFixtureModel } from './anonymized-export/anonymized-export-fixture.test-support';

function makeModel(): FederatedModel {
  return {
    id: 'model-1',
    name: 'model-1.ifc',
    ifcDataStore: null,
    geometryResult: null,
    visible: true,
    collapsed: false,
    schemaVersion: 'IFC4',
    loadedAt: 1,
    fileSize: 3,
    sourceFile: new File([new Uint8Array([1, 2, 3])], 'model-1.ifc'),
    idOffset: 0,
    maxExpressId: 0,
  };
}

/** A view with one base pset property so an edit has a real previous -> new pair to compare. */
function makeView(): MutablePropertyView {
  const view = new MutablePropertyView(null, 'model-1');
  view.setOnDemandExtractor((entityId) => entityId === 7 ? [{
    name: 'Pset_Base',
    globalId: 'g',
    properties: [{ name: 'Status', type: PropertyValueType.Label, value: 'Original' }],
  }] : []);
  return view;
}

const mounted: Array<{ root: Root; container: HTMLElement }> = [];
function unmountAll(): void {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
}

function renderButton(surface: 'classic' | 'ribbon' | 'palette' = 'ribbon'): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <TooltipProvider>
        <ExportChangesButton surface={surface} />
      </TooltipProvider>,
    );
  });
  mounted.push({ root, container });
  return container;
}

/** The toolbar trigger — distinguishable from the dialog's own "Export" button by its badge text. */
function findToolbarButton(container: HTMLElement): HTMLButtonElement {
  const btn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Export modified IFC'));
  assert.ok(btn, 'toolbar "Export modified IFC" button must render');
  return btn;
}

/** The dialog's confirm button — Radix portals it into `document.body`. */
function findDialogExportButton(): HTMLButtonElement {
  const btn = [...document.body.querySelectorAll('button')].find(
    (b) => b.textContent?.includes('Export') && !b.textContent?.includes('Export modified IFC'),
  );
  assert.ok(btn, 'the dialog Export (confirm) button must render once the review is open');
  return btn;
}

function dialogText(): string {
  return document.body.textContent ?? '';
}

/** What the layout mounts beside every panel. */
function renderLayoutHost(): void {
  const { ExportChangesWarningsHost: Host } = layoutHosts as { ExportChangesWarningsHost?: ComponentType };
  if (!Host) return; // the list is then missing, and the test says so
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(<TooltipProvider><Host /></TooltipProvider>));
  mounted.push({ root, container });
}

describe('ExportChangesButton — review/export divergence (issue: detect-and-require re-review)', () => {
  beforeEach(() => {
    clearDownloads();
    unmountAll();
    useViewerStore.setState({
      models: new Map([['model-1', makeModel()]]),
      mutationViews: new Map(),
      mutationVersion: 0,
      georefMutations: new Map(),
      scheduleData: null,
      scheduleIsEdited: false,
      scheduleSourceModelId: null,
      ifcDataStore: null,
    });
  });

  it('records one completion for the reviewed IFC file after the browser download (#5844)', async () => {
    const ifcDataStore = await parseFixtureModel();
    const model = { ...makeModel(), ifcDataStore };
    const view = new MutablePropertyView(null, model.id);
    view.setAttribute(FIXTURE_WALL_A, 'Name', 'Reviewed edit');
    useViewerStore.setState({
      models: new Map([[model.id, model]]),
      mutationViews: new Map([[model.id, view]]),
      mutationVersion: 1,
    });
    const completions: Record<string, unknown>[] = [];
    const analytics = mock.method(posthog, 'capture', (event: string, properties: Record<string, unknown>) => {
      if (event === 'export_completed') completions.push(properties);
    });
    try {
      for (const [index, surface] of (['classic', 'ribbon', 'palette'] as const).entries()) {
        const container = renderButton(surface);
        await act(async () => { findToolbarButton(container).click(); });
        assert.ok(dialogText().includes('Reviewed edit'), 'the review displays the authored change');
        await act(async () => { findDialogExportButton().click(); });
        await waitFor(() => downloadedNames().length === index + 1, 'reviewed IFC file did not download');
        assert.match(downloadedNames()[index], /\.ifc$/);
        assert.deepEqual(completions[index], { format: 'ifc', surface, model_count: 1, change_count: 1 });
        assert.equal(completions.length, index + 1, 'one completion per browser download');
        unmountAll();
      }
    } finally {
      analytics.mock.restore();
    }
  });

  it('does not report a schedule that IFC2X3 cannot hold as exported', async () => {
    const REASON = 'Schedule changes are not exported, because a schedule cannot be written to an IFC2X3 file.';
    const source = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0GUID00000000000000001',$,'P',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;";
    const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer as ArrayBuffer, { disableWorkerScan: true });
    const model = { ...makeModel(), schemaVersion: 'IFC2X3' as const, ifcDataStore };
    const view = new MutablePropertyView(null, model.id);
    view.setAttribute(1, 'Name', 'Reviewed edit');
    const task = { expressId: 0, globalId: 'new', name: 'New', isMilestone: false, childGlobalIds: [], productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] };
    const scheduleData = { hasSchedule: true, workSchedules: [], sequences: [], workCalendars: [], tasks: [task] };
    const shown: string[] = [];
    const toasts = (['success', 'info', 'error'] as const).map((kind) => mock.method(toast, kind, (text: string) => { shown.push(`${kind}: ${text}`); }));
    try {
      for (const [views, files, messages] of [
        [new Map(), 0, [`error: Export failed: ${REASON}`]],
        [new Map([[model.id, view]]), 1, [`error: ${REASON} Everything else is exported.`, 'success: Exported model-1.ifc (1 change)']],
      ] as const) {
        clearDownloads(); shown.length = 0;
        useViewerStore.setState({ models: new Map([[model.id, model]]), mutationViews: new Map(views), mutationVersion: 1, scheduleData, scheduleSourceModelId: model.id });
        const container = renderButton();
        await act(async () => { findToolbarButton(container).click(); });
        await act(async () => { findDialogExportButton().click(); });
        await waitFor(() => shown.length === messages.length, 'the export never reported a result');
        assert.deepEqual(shown, messages);
        assert.equal(downloadedNames().length, files);
        unmountAll();
      }
    } finally {
      for (const m of toasts) m.mock.restore();
    }
  });

  it('gives the reason for the schedule also when another model was skipped before it', async () => {
    const REASON = 'Schedule changes are not exported, because a schedule cannot be written to an IFC2X3 file.';
    const NO_DATA = 'Model data is unavailable for export';
    const parse = (schema: string, more = '') => new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0GUID00000000000000001',$,'P',$,$,$,$,$,$);\n${more}ENDSEC;\nEND-ISO-10303-21;`).buffer as ArrayBuffer, { disableWorkerScan: true });
    const missing = { ...makeModel(), id: 'missing', name: 'missing', ifcDataStore: null };
    const planned = { ...makeModel(), id: 'planned', name: 'planned', schemaVersion: 'IFC2X3' as const, ifcDataStore: await parse('IFC2X3') };
    const mapped = { ...planned, ifcDataStore: await parse('IFC2X3', '#2=IFCMAPCONVERSION(#3,#4,1.,2.,0.,$,$,$);\n') };
    const NO_GEOREF = 'Georeferencing creation and editing requires IFC4 or newer. IFC2X3 does not support IfcProjectedCRS or IfcMapConversion.';
    const good = { ...makeModel(), id: 'good', name: 'good', ifcDataStore: await parse('IFC4') };
    const edit = (id: string) => { const view = new MutablePropertyView(null, id); view.setAttribute(1, 'Name', 'Edit'); return [id, view] as const; };
    const task = { expressId: 0, globalId: 'new', name: 'New', isMilestone: false, childGlobalIds: [], productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] };
    const scheduleData = { hasSchedule: true, workSchedules: [], sequences: [], workCalendars: [], tasks: [task] };
    const shown: string[] = [];
    const toasts = (['success', 'info', 'error'] as const).map((kind) => mock.method(toast, kind, (text: string) => { shown.push(`${kind}: ${text}`); }));
    try {
      for (const [models, message, georef] of [
        [[missing, planned], `error: Export failed: ${NO_DATA} — ${REASON}`],
        // With a refused schedule the message is an error, which stays until it is dismissed.
        [[missing, planned, good], `error: Exported 1 of 3 models — 2 skipped (${NO_DATA}) — ${REASON}`],
        [[planned, missing, good], `error: Exported 1 of 3 models — 2 skipped (${NO_DATA}) — ${REASON}`],
        [[planned, good], `error: Exported 1 of 2 models — 1 skipped (${REASON})`],
        [[missing, good], `info: Exported 1 of 2 models — 1 skipped (${NO_DATA})`],
        // IFC2X3 can hold neither the schedule nor the georeferencing: both are named, also when the exporter refuses the latter.
        [[planned], `error: Export failed: ${NO_GEOREF} ${REASON}`, { projectedCRS: { name: 'EPSG:2056' } }],
        [[planned, good], `error: Exported 1 of 2 models — 1 skipped (${NO_GEOREF} ${REASON})`, { projectedCRS: { name: 'EPSG:2056' } }],
        [[mapped], `error: Export failed: Not all georeferencing edits can be written to the file. ${REASON}`, { mapConversion: { factorX: 2, factorY: 2, factorZ: 2 } }],
      ] as const) {
        shown.length = 0;
        useViewerStore.setState({ models: new Map(models.map((model) => [model.id, model])), mutationViews: new Map(models.filter((model) => model.id !== 'planned').map((model) => edit(model.id))), mutationVersion: 1, scheduleData, scheduleSourceModelId: 'planned',
          georefMutations: new Map(georef ? [['planned', georef]] : []) });
        const container = renderButton();
        await act(async () => { findToolbarButton(container).click(); });
        await act(async () => { findDialogExportButton().click(); });
        await waitFor(() => shown.length > 0, 'the export never reported a result');
        assert.deepEqual(shown, [message]);
        unmountAll();
      }
    } finally {
      for (const m of toasts) m.mock.restore();
    }
  });

  it('keeps a refused schedule an error when the language changes during the export (#14777)', async () => {
    registerLocale('de', (await import('@/i18n/locales/de')).default);
    const parse = (schema: string) => new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0GUID00000000000000001',$,'P',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;`).buffer as ArrayBuffer, { disableWorkerScan: true });
    const planned = { ...makeModel(), id: 'planned', name: 'planned', schemaVersion: 'IFC2X3' as const, ifcDataStore: await parse('IFC2X3') };
    const good = { ...makeModel(), id: 'good', name: 'good', ifcDataStore: await parse('IFC4') };
    const view = new MutablePropertyView(null, 'good');
    view.setAttribute(1, 'Name', 'Edit');
    const task = { expressId: 0, globalId: 'new', name: 'New', isMilestone: false, childGlobalIds: [], productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] };
    useViewerStore.setState({ models: new Map([['planned', planned], ['good', good]]), mutationViews: new Map([['good', view]]), mutationVersion: 1,
      scheduleData: { hasSchedule: true, workSchedules: [], sequences: [], workCalendars: [], tasks: [task] }, scheduleSourceModelId: 'planned' });
    const shown: string[] = [];
    const toasts = (['success', 'info', 'error'] as const).map((kind) => mock.method(toast, kind, (text: string) => { shown.push(`${kind}: ${text}`); }));
    try {
      setLocale('de');
      const { files, skipped, scheduleRefused, scheduleRefusedEnglish } = await buildChangedArtifacts(useViewerStore.getState(), {
        resolveStepDataStore: async (id) => (id === 'good' ? good : planned).ifcDataStore,
        exportStep: async () => { setLocale('en'); return { content: '', ext: 'ifc', mime: 'application/x-step' }; },
        exportIfcx: async () => assert.fail('no IFC5 model'),
      });
      assert.deepEqual(files.map((file) => file.modelId), ['good']);
      assert.equal(scheduleRefusedEnglish, 'Schedule changes are not exported, because a schedule cannot be written to an IFC2X3 file.');
      assert.notEqual(scheduleRefused, scheduleRefusedEnglish);
      assert.deepEqual(skipped, [{ name: 'planned', reason: scheduleRefused, english: scheduleRefusedEnglish, deliberate: true }]);
      reportChangesExport(files, skipped, 1, resolve, scheduleRefused);
      assert.equal(shown.length, 1);
      assert.match(shown[0], /^error: /);
    } finally {
      setLocale('en');
      for (const m of toasts) m.mock.restore();
    }
  });

  it('keeps a refused schedule in both toast paths when another model fails first in the same batch (#14804)', async () => {
    const store = await parseFixtureModel();
    const modelA = { ...makeModel(), id: 'A', name: 'A.ifc', schemaVersion: 'IFC4' as const, ifcDataStore: null };
    const modelB = { ...makeModel(), id: 'B', name: 'B.ifcx', schemaVersion: 'IFC5' as const, ifcDataStore: { ...store, schemaVersion: 'IFC5' as const } };
    const modelC = { ...makeModel(), id: 'C', name: 'C.ifc', schemaVersion: 'IFC4' as const, ifcDataStore: store };
    const edit = (id: string) => {
      const view = new MutablePropertyView(null, id);
      view.setAttribute(FIXTURE_WALL_A, 'Name', 'Edited');
      return view;
    };
    const task = { expressId: 0, globalId: 'new-1', name: 'New', isMilestone: false, childGlobalIds: [], productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] };
    const scheduleData = { hasSchedule: true, workSchedules: [], sequences: [], workCalendars: [], tasks: [task] };
    const scheduleNote = resolve('notices.export.scheduleNotInIfcx');
    const noDataNote = resolve('anonymizedExport.dialog.modelDataUnavailableError');
    const deps = {
      resolveStepDataStore: async (id: string) => (id === 'C' ? store : null),
      exportStep: async () => ({ content: 'ISO-10303-21;', ext: 'ifc' as const, mime: 'application/x-step' }),
      exportIfcx: async () => { throw new Error('Unresolved texture'); },
    };

    const shown: string[] = [];
    const toasts = (['success', 'info', 'error'] as const).map((kind) => mock.method(toast, kind, (text: string) => { shown.push(`${kind}: ${text}`); }));
    try {
      // Partial batch: A fails (no STEP data), B fails (IFCX throw + refused schedule), C succeeds.
      useViewerStore.setState({
        models: new Map<string, FederatedModel>([['A', modelA], ['B', modelB], ['C', modelC]]),
        mutationViews: new Map([['A', edit('A')], ['B', edit('B')], ['C', edit('C')]]),
        mutationVersion: 1,
        scheduleData,
        scheduleSourceModelId: 'B',
      });
      const partial = await buildChangedArtifacts(useViewerStore.getState(), deps);
      assert.deepEqual(partial.files.map((file) => file.modelId), ['C']);
      assert.equal(partial.scheduleRefused, scheduleNote);
      reportChangesExport(partial.files, partial.skipped, 1, resolve, partial.scheduleRefused);
      assert.equal(shown.length, 1);
      assert.match(shown[0], /^error: /);
      assert.ok(shown[0].includes(noDataNote), shown[0]);
      assert.equal(shown[0].split(scheduleNote).length - 1, 1, shown[0]);

      // Zero-file batch: A fails (no STEP data), B fails (IFCX throw + refused schedule), no C.
      useViewerStore.setState({
        models: new Map<string, FederatedModel>([['A', modelA], ['B', modelB]]),
        mutationViews: new Map([['A', edit('A')], ['B', edit('B')]]),
        mutationVersion: 2,
        scheduleData,
        scheduleSourceModelId: 'B',
      });
      const none = await buildChangedArtifacts(useViewerStore.getState(), deps);
      assert.equal(none.files.length, 0);
      const noneMsg = resolve('lists.resultsTable.exportFailed', { message: skipReason(none.skipped) })
        + leftOutNote(none.files, none.skipped, none.scheduleRefused);
      assert.ok(noneMsg.includes(noDataNote), noneMsg);
      assert.equal(noneMsg.split(scheduleNote).length - 1, 1, noneMsg);

      // Single failing B alone: skipReason already carries scheduleRefused, so leftOutNote must not duplicate it.
      useViewerStore.setState({
        models: new Map<string, FederatedModel>([['B', modelB]]),
        mutationViews: new Map([['B', edit('B')]]),
        mutationVersion: 3,
        scheduleData,
        scheduleSourceModelId: 'B',
      });
      const alone = await buildChangedArtifacts(useViewerStore.getState(), deps);
      assert.equal(alone.files.length, 0);
      const aloneMsg = resolve('lists.resultsTable.exportFailed', { message: skipReason(alone.skipped) })
        + leftOutNote(alone.files, alone.skipped, alone.scheduleRefused);
      assert.ok(aloneMsg.includes('Unresolved texture'), aloneMsg);
      assert.equal(aloneMsg.split(scheduleNote).length - 1, 1, aloneMsg);
    } finally {
      for (const m of toasts) m.mock.restore();
    }
  });

  it('asks with a list that names each value saved without its unit (#14672, #16106)', async () => {
    const ifcDataStore = await parseFixtureModel();
    const model = { ...makeModel(), ifcDataStore };
    const view = new MutablePropertyView(null, model.id);
    view.setProperty(FIXTURE_WALL_A, 'Pset_New', 'A', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    useViewerStore.setState({ models: new Map([[model.id, model]]), mutationViews: new Map([[model.id, view]]), mutationVersion: 1 });
    const container = renderButton('classic');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => root.render(<ConfirmDialogHost />));
    mounted.push({ root, container: host });
    await act(async () => { findToolbarButton(container).click(); });
    await act(async () => { findDialogExportButton().click(); });
    await waitFor(() => document.querySelector('[role="alertdialog"] li') !== null, 'the viewer must ask');
    const warning = document.querySelector('[role="alertdialog"] li')?.textContent ?? '';
    assert.match(warning, /The unit "furlong" could not be written/);
    assert.match(warning, /The project unit will apply/);
    assert.match(warning, /Pset_New\.A .*IfcWall "Wall A" \(#\d+\)/);
    assert.deepEqual(downloadedNames(), []);
    act(() => { [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((button) => button.textContent === 'Export anyway')!.click(); });
    await waitFor(() => downloadedNames().length === 1, 'the file must still download');
  });

  it('refuses to export and keeps the dialog open when the overlay changes while the review is open, bypassing tracked set()', async () => {
    const view = makeView();
    view.setProperty(7, 'Pset_Base', 'Status', 'Edited', PropertyValueType.Label);
    useViewerStore.setState({
      models: new Map([['model-1', makeModel()]]),
      mutationViews: new Map([['model-1', view]]),
    });

    const errorMock = mock.method(toast, 'error', () => {});
    const successMock = mock.method(toast, 'success', () => {});
    const infoMock = mock.method(toast, 'info', () => {});

    try {
      const container = renderButton();

      // Open the review — this snapshots `groups` from the overlay as it
      // stands right now ("Edited").
      await act(async () => {
        findToolbarButton(container).click();
      });
      assert.ok(dialogText().includes('Edited'), 'review shows the property value at open time');

      // Mutate the SAME MutablePropertyView instance directly — bypassing
      // every store action's tracked `set()`, so `mutationVersion` does not
      // bump and the dialog does not re-render. This is the reproduction:
      // the export button's own `changed`/`groups` memo depends on
      // `mutationVersion`, so this change is invisible to React but very
      // visible to `getEffectiveChanges()` at click time.
      view.setProperty(7, 'Pset_Base', 'Status', 'Sneaky', PropertyValueType.Label);

      // Confirm from the (still stale-looking) dialog.
      await act(async () => {
        findDialogExportButton().click();
      });

      assert.equal(errorMock.mock.callCount(), 1, 'a refusal toast fires exactly once');
      assert.equal(
        errorMock.mock.calls[0].arguments[0],
        'Changes were made since you opened this review — check the updated list and confirm again.',
      );
      assert.equal(successMock.mock.callCount(), 0, 'export never reports success');
      assert.equal(infoMock.mock.callCount(), 0, 'export never reports "no changes" either — it never ran');

      // The dialog must still be open (export was refused, not silently
      // applied to the stale list) so the user can see the updated content.
      assert.ok(dialogText().includes('Review changes'), 'the review dialog remains open after a refused confirm');
    } finally {
      errorMock.mock.restore();
      successMock.mock.restore();
      infoMock.mock.restore();
    }
  });

  it('refuses to hand out a file when a mutation lands after confirm but before the export snapshot is read', async () => {
    // Reproduces the residual gap `handleConfirm`'s pre-export
    // `reviewGroupsEqual` check does not cover: `buildChangedArtifacts` is
    // itself async (one real `await` per model, resolving the data store),
    // so a normal, fully-tracked mutation that lands in that window — after
    // the pre-export check already passed, before `handleExport`'s own
    // post-export snapshot is taken — must still be caught. `queueMicrotask`
    // right after the confirm click lands the mutation between
    // `buildChangedArtifacts`'s single internal `await` and its return,
    // deterministically (FIFO microtask ordering), not via a real timer race.
    const view = makeView();
    view.setProperty(7, 'Pset_Base', 'Status', 'Edited', PropertyValueType.Label);
    useViewerStore.setState({
      models: new Map([['model-1', makeModel()]]),
      mutationViews: new Map([['model-1', view]]),
    });

    const errorMock = mock.method(toast, 'error', () => {});
    const successMock = mock.method(toast, 'success', () => {});

    try {
      const container = renderButton();

      await act(async () => {
        findToolbarButton(container).click();
      });
      assert.ok(dialogText().includes('Edited'), 'review shows the property value at open time');

      await act(async () => {
        findDialogExportButton().click();
        // Queued in the same synchronous tick as the click, so it lands in
        // the microtask queue right after `buildChangedArtifacts`'s single
        // pending `await` resolves and right before `handleExport` resumes
        // to read its post-export snapshot.
        queueMicrotask(() => {
          view.setProperty(7, 'Pset_Base', 'Status', 'RacedDuringExport', PropertyValueType.Label);
          useViewerStore.setState({ mutationVersion: useViewerStore.getState().mutationVersion + 1 });
        });
        // Drain every microtask the export chain schedules before asserting —
        // a macrotask boundary only fires once the microtask queue is empty.
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      const refusal = errorMock.mock.calls.find(
        (c) => c.arguments[0] === 'Changes were made while exporting — check the updated list and confirm again.',
      );
      assert.ok(refusal, 'the post-export divergence is caught and refused');
      assert.equal(successMock.mock.callCount(), 0, 'a file that may not match the reviewed list is never handed out');

      // The review reopens with the now-current (raced) overlay content so the
      // user can see what actually changed and confirm again.
      assert.ok(dialogText().includes('Review changes'), 'the review dialog reopens after a post-export refusal');
      assert.ok(dialogText().includes('RacedDuringExport'), 'the reopened review reflects the state that caused the refusal');
    } finally {
      errorMock.mock.restore();
      successMock.mock.restore();
    }
  });

  it('proceeds past the review (does not refuse) when nothing changes between opening it and confirming', async () => {
    const view = makeView();
    view.setProperty(7, 'Pset_Base', 'Status', 'Edited', PropertyValueType.Label);
    useViewerStore.setState({
      models: new Map([['model-1', makeModel()]]),
      mutationViews: new Map([['model-1', view]]),
    });

    const errorMock = mock.method(toast, 'error', () => {});

    try {
      const container = renderButton();

      await act(async () => {
        findToolbarButton(container).click();
      });
      assert.ok(dialogText().includes('Edited'), 'review shows the property value at open time');

      await act(async () => {
        findDialogExportButton().click();
        // Flush the microtasks `handleExport`'s real (data-store-less, so
        // fast-failing) export attempt runs after the synchronous
        // `setReviewOpen(false)` this test cares about, so its later state
        // updates don't leak past this `act()` as unwrapped warnings.
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      // Confirming with no divergence closes the review dialog synchronously
      // (`setReviewOpen(false)` runs before `handleExport`'s own async work) —
      // that's the signal the match path was taken, independent of whatever
      // the real exporter (unavailable/mocked in this test environment) does
      // with a data-store-less model afterward.
      assert.ok(!dialogText().includes('Review changes'), 'the review dialog closes once confirmed');
      const refusal = errorMock.mock.calls.find(
        (c) => c.arguments[0] === 'Changes were made since you opened this review — check the updated list and confirm again.',
      );
      assert.equal(refusal, undefined, 'no stale-review refusal when nothing changed since the review opened');
    } finally {
      errorMock.mock.restore();
    }
  });

  it('actually refreshes the on-screen list after a refused confirm, instead of looping forever (maintainer finding on #1967)', async () => {
    // The refusal toast says "check the updated list" — but before this fix,
    // `groups` was a `useMemo` keyed on `[reviewOpen, changed]`, and a bypass
    // mutation (direct write on the same `MutablePropertyView` instance,
    // exactly like the divergence test above) bumps neither. So the on-screen
    // list never actually updated: every subsequent confirm click re-compared
    // the SAME stale `groups` against a fresh read and refused again, forever,
    // until the user manually canceled and reopened. The toast's claim was a
    // lie. This test drives two confirm clicks and expects the SECOND one to
    // succeed, proving the first refusal actually refreshed what's on screen.
    const view = makeView();
    view.setProperty(7, 'Pset_Base', 'Status', 'Edited', PropertyValueType.Label);
    useViewerStore.setState({
      models: new Map([['model-1', makeModel()]]),
      mutationViews: new Map([['model-1', view]]),
    });

    const errorMock = mock.method(toast, 'error', () => {});

    try {
      const container = renderButton();

      await act(async () => {
        findToolbarButton(container).click();
      });
      assert.ok(dialogText().includes('Edited'), 'review shows the property value at open time');

      // Bypass mutation while the review is open — same reproduction as the
      // divergence test above.
      view.setProperty(7, 'Pset_Base', 'Status', 'Sneaky', PropertyValueType.Label);

      // First confirm: refused, because `groups` (what was on screen) is
      // still "Edited" while the live overlay now says "Sneaky".
      await act(async () => {
        findDialogExportButton().click();
      });
      assert.equal(errorMock.mock.callCount(), 1, 'first confirm is refused');
      assert.ok(dialogText().includes('Review changes'), 'the dialog stays open after the first refusal');
      assert.ok(
        dialogText().includes('Sneaky'),
        'the on-screen list must now show the live value — the refusal actually refreshed it, not just toasted',
      );

      // Second confirm, with no further changes: `groups` was refreshed to
      // "Sneaky" by the first refusal, so this compares fresh-vs-fresh and
      // must proceed past the review-divergence check rather than refuse
      // again with the SAME "check the updated list" message. (The dialog
      // still closes and a real export then fails in this test environment,
      // which has no real IFC data store to hydrate — a separate, expected
      // failure mode already exercised by the "proceeds past the review"
      // test above; only the stale-review refusal itself is under test here.)
      await act(async () => {
        findDialogExportButton().click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const staleReviewRefusals = errorMock.mock.calls.filter(
        (c) => c.arguments[0] === 'Changes were made since you opened this review — check the updated list and confirm again.',
      );
      assert.equal(staleReviewRefusals.length, 1, 'the second confirm does not refuse again — no infinite refusal loop');
      assert.ok(!dialogText().includes('Review changes'), 'the second confirm proceeds past the review and closes the dialog');
    } finally {
      errorMock.mock.restore();
    }
  });

});

/** Which result the toolbar button shows: its success tick, its error mark, or neither. */
function toolbarIndicator(container: HTMLElement): 'success' | 'error' | 'idle' {
  const icon = findToolbarButton(container).querySelector('svg');
  if (icon?.classList.contains('text-ok')) return 'success';
  if (icon?.classList.contains('text-danger')) return 'error';
  return 'idle';
}

describe('ExportChangesButton — result indicator belongs to the latest export (#9487)', () => {
  beforeEach(() => { clearDownloads(); unmountAll(); });

  it('an export that fails 1 s after a success keeps its error mark past the success\'s 2 s reset, then clears ~3 s after the error', async () => {
    const ifcDataStore = await parseFixtureModel();
    const model = { ...makeModel(), ifcDataStore };
    const view = new MutablePropertyView(null, model.id);
    view.setAttribute(FIXTURE_WALL_A, 'Name', 'Reviewed edit');
    useViewerStore.setState({ models: new Map([[model.id, model]]), mutationViews: new Map([[model.id, view]]), mutationVersion: 1 });
    const toasts = [mock.method(toast, 'error', () => {}), mock.method(toast, 'success', () => {}), mock.method(toast, 'info', () => {})];
    const analytics = mock.method(posthog, 'capture', () => {});
    try {
      const container = renderButton();
      const exportOnce = async () => {
        await act(async () => { findToolbarButton(container).click(); });
        await act(async () => { findDialogExportButton().click(); });
        await waitFor(() => toolbarIndicator(container) !== 'idle', 'the export never reported a result');
      };

      await exportOnce();
      assert.equal(toolbarIndicator(container), 'success', 'the first export succeeds');
      const succeededAt = Date.now();

      // The model's data goes away, so the next export of the same edit is skipped: an error.
      await advance(1000);
      act(() => useViewerStore.setState({ models: new Map([[model.id, { ...model, ifcDataStore: null }]]) }));
      await exportOnce();
      assert.equal(toolbarIndicator(container), 'error', 'the second export fails');
      const failedAt = Date.now();

      await advance(Math.max(0, succeededAt + 2400 - Date.now()));
      assert.equal(toolbarIndicator(container), 'error', 'the first export\'s 2 s reset must not clear the newer error');

      await advance(Math.max(0, failedAt + 3400 - Date.now()));
      assert.equal(toolbarIndicator(container), 'idle', 'the error clears on its own 3 s reset');
    } finally {
      for (const m of toasts) m.mock.restore();
      analytics.mock.restore();
    }
  });
});

describe('ExportChangesButton — warnings of the export (#14871)', () => {
  beforeEach(() => { clearDownloads(); unmountAll(); });

  /** The fixture has no geometric context, so a map conversion entered for it cannot be written. */
  async function exportAll(models: readonly { id: string; georef: boolean }[], closePanel = false) {
    const ifcDataStore = await parseFixtureModel();
    const calls: string[] = [];
    const toasts = (['error', 'success', 'info'] as const).map((kind) => mock.method(toast, kind, () => { calls.push(kind); }));
    const analytics = mock.method(posthog, 'capture', () => {});
    const views = models.map(({ id }) => {
      const view = new MutablePropertyView(null, id);
      view.setAttribute(FIXTURE_WALL_A, 'Name', 'Reviewed edit');
      return [id, view] as const;
    });
    useViewerStore.setState({
      models: new Map(models.map(({ id }, i) => [id, { ...makeModel(), id, name: `${id}.ifc`, idOffset: i * 1000, ifcDataStore }])),
      mutationViews: new Map(views), mutationVersion: 1,
      georefMutations: new Map(models.filter(({ georef }) => georef)
        .map(({ id }) => [id, { projectedCRS: { name: 'EPSG:2056' }, mapConversion: { eastings: 2_600_000, northings: 1_200_000, orthogonalHeight: 500 } }])),
    });
    try {
      const container = renderButton();
      await act(async () => { findToolbarButton(container).click(); });
      act(() => { findDialogExportButton().click(); });
      assert.deepEqual(calls, [], 'setup: the export is still running');
      if (closePanel) unmountAll();
      renderLayoutHost();
      await waitFor(() => downloadedNames().length > 0 && calls.length > 0, 'the export did not finish');
      if (calls[0] === 'info') await waitFor(() => document.body.querySelector('[role="dialog"] section') !== null, 'no list of warnings');
      return calls;
    } finally {
      for (const m of [...toasts, analytics]) m.mock.restore();
      useViewerStore.setState({ georefMutations: new Map() });
    }
  }

  it('lists what the export could not write, and does not call it a success', async () => {
    assert.deepEqual(await exportAll([{ id: 'house', georef: true }]), ['info']);
    assert.match(dialogText(), /IfcMapConversion/);
    assert.match(dialogText(), /house\S*\.ifc/);
  });

  it('lists them also when the panel with the button was closed before the export finished', async () => {
    assert.deepEqual(await exportAll([{ id: 'house', georef: true }], true), ['info']);
    assert.match(dialogText(), /IfcMapConversion/);
    act(() => { [...document.body.querySelectorAll('button')].find((button) => button.textContent === 'Close')!.click(); });
    assert.equal(document.body.querySelector('[role="dialog"]'), null, 'closed');
  });

  it('names the file each warning belongs to when several were exported', async () => {
    assert.deepEqual(await exportAll([{ id: 'house', georef: true }, { id: 'annex', georef: false }, { id: 'garage', georef: true }, { id: 'shed', georef: true }]), ['info']);
    const sections = [...document.body.querySelectorAll('[role="dialog"] section')].map((section) => section.getAttribute('aria-label') ?? '');
    assert.equal(sections.length, 3);
    assert.match(sections[0], /house/);
    assert.match(sections[1], /garage/);
    assert.match(sections[2], /shed/);
  });

  it('is a plain success, with no list, when there is nothing to warn about', async () => {
    assert.deepEqual(await exportAll([{ id: 'house', georef: false }]), ['success']);
    assert.equal(document.body.querySelector('[role="dialog"]'), null);
  });
});
