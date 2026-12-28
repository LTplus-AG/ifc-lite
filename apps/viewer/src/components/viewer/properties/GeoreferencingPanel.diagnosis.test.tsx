/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #10608: the Georeference panel's georef-check diagnosis and the EPSG lookup's
 * area of use, through the real parser, the SDK doctor (offline CRS engine,
 * bundled EPSG catalogue) and the viewer store, over `@ifc-lite/georef-check`'s
 * committed fixtures. Everything is observed through the panel and the lookup
 * dialog as a user sees them.
 */
import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, Profiler, useState } from 'react';
import { registerLocale, resolve, setLocale } from '@/i18n/registry';
import { georeferencingDe } from '@/i18n/locales/de/georeferencing';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { LazyByTypeMap, extractGeoreferencingOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { markGeoreferenceUnstated } from '@/lib/geo/georef-edit-refusal';
import { registerFinalizePending } from '@/lib/scene-settled';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { advance, cleanup, click, press, render, settle, type, waitFor } from '@/test/render.js';
import { georefCheckFixture as fixture, parseIfcBytes as parse, seedGeorefModel as seed } from '@/test/georef-check-fixture.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { exportModelStep } from '@/lib/export/model-step-export';
import { GeoreferencingPanel } from './GeoreferencingPanel';
import { EpsgLookupDialog } from './EpsgLookupDialog';
import GeorefDiagnosisSection from './georef-diagnosis-section';
import GeorefSiteSection from './georef-site-section';

const initialState = useViewerStore.getState();
const AREA_OF_USE_2056 = /Area of use: longitude 5\.\d+° to 10\.\d+°, latitude 45\.\d+° to 47\.\d+°\./;

afterEach(() => {
  cleanup();
  for (const { id } of getToasts()) dismiss(id);
  setLocale('en');
  initialState.storeEditors.clear(); // cached in place, so a plain reset keeps the last test's editor
  useViewerStore.setState(initialState, true);
});

/** The fixtures are millimetre files in a metre CRS. */
function panel(store: IfcDataStore, { editable = true, coordinateInfo }: { editable?: boolean; coordinateInfo?: CoordinateInfo } = {}): HTMLElement {
  return render(
    <GeoreferencingPanel georef={extractGeoreferencingOnDemand(store)} schemaVersion="IFC4" modelId="m"
      enableEditing={editable} lengthUnitScale={0.001} coordinateInfo={coordinateInfo} />,
  );
}

/** Let the lazy diagnosis settle: poll until the summary is no longer "Checking…". */
async function settled(host: HTMLElement): Promise<string> {
  for (const deadline = Date.now() + 15_000; Date.now() < deadline;) {
    const summary = host.querySelector('[data-testid="georef-check-summary"]')?.textContent ?? '';
    if (summary && summary !== 'Checking…') return summary;
    await advance(25);
  }
  assert.fail('the georeferencing check did not finish');
}

function button(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
}

function outsideAreaAlert(host: HTMLElement): Element | undefined {
  return [...host.querySelectorAll('[role="alert"]')].find((a) => a.textContent?.includes('Outside the area of use'));
}

function openList(host: HTMLElement): void {
  const toggle = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Georeferencing check'));
  assert.ok(toggle, 'the check header renders');
  click(toggle);
}

async function exported(store: IfcDataStore): Promise<IfcDataStore> {
  const result = await exportModelStep({
    modelId: 'm', dataStore: store,
    options: { schema: 'IFC4', applyMutations: true, georefMutations: useViewerStore.getState().georefMutations.get('m') },
    scheduleState: null,
  });
  return parse(typeof result.content === 'string' ? new TextEncoder().encode(result.content) : result.content);
}

it('applies a safe fix as one undo step, re-checks the edited model, and the export is clean (#10608)', async () => {
  const store = await fixture('height-in-millimetres');
  seed(store);
  const host = panel(store);
  assert.equal(await settled(host), '1 warning');
  openList(host);
  assert.ok(host.querySelector('[data-finding-code="ORTHOGONAL_HEIGHT_IMPLAUSIBLE"]'));
  const apply = button(host, 'Apply fix');
  assert.ok(apply, 'a ready fix offers Apply fix');
  click(apply);

  assert.equal(useViewerStore.getState().georefMutations.get('m')?.mapConversion?.orthogonalHeight, 540,
    'OrthogonalHeight 540000 (millimetres) is rewritten as 540 in the map unit');
  await settle();
  assert.equal(await settled(host), 'No problems found', 'the check follows the unsaved edit');
  const saved = await exported(store);
  assert.equal(extractGeoreferencingOnDemand(saved)?.mapConversion?.orthogonalHeight, 540, 'the exported file carries the fix');

  act(() => useViewerStore.getState().undo('m'));
  assert.equal(useViewerStore.getState().georefMutations.get('m')?.mapConversion?.orthogonalHeight, 540000,
    'one undo reverts the whole fix');
  await settle();
  assert.equal(await settled(host), '1 warning', 'and the check sees the authored value again');

  cleanup();
  seed(saved);
  assert.equal(await settled(panel(saved)), 'No problems found', 'the exported file checks clean on reopen');
});

it('warns when the map position lies outside the CRS area of use, with the EPSG box and a swap fix (#10608)', async () => {
  const store = await fixture('outside-area-swapped');
  seed(store);
  const host = panel(store);
  await settled(host);
  const alert = outsideAreaAlert(host);
  assert.ok(alert, 'the out-of-area warning shows without opening the list');
  const text = alert.textContent ?? '';
  assert.match(text, /Outside the area of use of EPSG:2056\./);
  assert.match(text, AREA_OF_USE_2056, text);

  const apply = button(host, 'Apply fix');
  assert.ok(apply, 'swapping Eastings and Northings is a ready fix');
  click(apply);
  const edited = useViewerStore.getState().georefMutations.get('m')?.mapConversion;
  assert.equal(edited?.eastings, 2600000);
  assert.equal(edited?.northings, 1199650);
  await settle();
  await settled(host);
  assert.equal(outsideAreaAlert(host), undefined, 'the warning clears once the edit puts the model inside');

  act(() => useViewerStore.getState().undo('m'));
  const undone = useViewerStore.getState().georefMutations.get('m')?.mapConversion;
  assert.deepEqual([undone?.eastings, undone?.northings], [1199650, 2600000], 'one undo reverts both fields');
  await settle();
  await settled(host);
  assert.ok(outsideAreaAlert(host), 'and the warning is back');
});

it('says a finding the panel already explains is explained there, and keeps no fix for the double position (#10608)', async () => {
  const store = await fixture('double-site-placement');
  seed(store);
  // The site placement already carries the LV95 position (in millimetres), so
  // the geometry sits at the map coordinates the MapConversion adds again.
  const at = { x: 2600005, y: 0, z: -1199654 };
  const coordinateInfo: CoordinateInfo = {
    originShift: at,
    shiftedBounds: { min: { x: -5, y: 0, z: -4 }, max: { x: 5, y: 0, z: 4 } },
    originalBounds: { min: { x: at.x - 5, y: 0, z: at.z - 4 }, max: { x: at.x + 5, y: 0, z: at.z + 4 } },
    hasLargeCoordinates: true,
  };
  const host = panel(store, { coordinateInfo });
  assert.equal(await settled(host), '1 error');
  openList(host);
  const row = host.querySelector('[data-finding-code="MAP_POSITION_APPLIED_TWICE"]');
  assert.ok(row);
  assert.match(row.textContent ?? '', /Explained in this panel's double-georeferencing note/);
  assert.equal(button(host, 'Apply fix'), undefined);
});

/** The panel offers its edits outside Edit mode; the first write enters it. */
const OUTSIDE_EDIT_MODE = { editEnabled: false, workspaceMode: 'view' } as const;
const messages = () => getToasts().map(({ message }) => message);
const siteEdits = (store: IfcDataStore) => {
  const [siteId] = store.entityIndex.byType.get('IFCSITE') ?? [];
  return new Map(useViewerStore.getState().mutationViews.get('m')?.getPositionalMutationsForEntity(siteId) ?? []);
};

async function offeredFix(name: string) {
  const store = await fixture(name);
  seed(store);
  useViewerStore.setState(OUTSIDE_EDIT_MODE);
  const host = panel(store);
  await settled(host);
  openList(host);
  const apply = button(host, 'Apply fix');
  assert.ok(apply, 'the fix is offered outside Edit mode');
  return { store, apply };
}

it('Apply fix outside Edit mode enters it and writes the fix as one undo step (#15363)', async () => {
  const { apply } = await offeredFix('height-in-millimetres');
  click(apply);
  const height = () => useViewerStore.getState().georefMutations.get('m')?.mapConversion?.orthogonalHeight;
  assert.equal(height(), 540);
  assert.equal(useViewerStore.getState().workspaceMode, 'model');
  assert.deepEqual(messages(), [resolve('properties.georef.check.applied')]);
  act(() => useViewerStore.getState().undo('m'));
  assert.equal(height(), 540000);
});

it('an unreadable map position blocks the fix before entering Edit mode (#15363)', async () => {
  const { store, apply } = await offeredFix('height-in-millimetres');
  markGeoreferenceUnstated(store);
  click(apply);
  assert.equal(useViewerStore.getState().workspaceMode, 'view');
  assert.equal(useViewerStore.getState().georefMutations.size, 0);
  assert.deepEqual(messages(), [resolve('properties.georef.unknownInRoom')]);
});

it('reports a refusal returned by the write after Edit mode opens (#15363)', async () => {
  const { store, apply } = await offeredFix('height-in-millimetres');
  // The initial permission check succeeds. Only the mutation sees the changed room state.
  const unsubscribe = useViewerStore.subscribe((state) => {
    if (state.editEnabled) markGeoreferenceUnstated(store);
  });
  try {
    click(apply);
  } finally {
    unsubscribe();
  }
  assert.equal(useViewerStore.getState().workspaceMode, 'model');
  assert.equal(useViewerStore.getState().georefMutations.size, 0);
  assert.deepEqual(messages(), [resolve('properties.georef.unknownInRoom')]);
});

it('Apply fix for the site location outside Edit mode enters it and writes the location (#15363)', async () => {
  const { store, apply } = await offeredFix('site-latlong-swapped');
  markGeoreferenceUnstated(store);
  click(apply);
  const written = siteEdits(store);
  const degrees = (index: number) => { const value = written.get(index); return Array.isArray(value) ? value[0] : undefined; };
  assert.deepEqual([degrees(9), degrees(10)], [46, 7], 'latitude 7 and longitude 46 are swapped back');
  assert.deepEqual(messages(), [resolve('properties.georef.check.applied')]);
  act(() => useViewerStore.getState().undo('m'));
  assert.equal(siteEdits(store).size, 0, 'one undo step');
});

for (const name of ['height-in-millimetres', 'site-latlong-swapped']) {
  it(`Apply fix says why the model cannot be edited, writes nothing and claims no success: ${name} (#15363)`, async () => {
    const { store, apply } = await offeredFix(name);
    useViewerStore.setState({ canCollabEdit: () => false });
    click(apply);
    assert.deepEqual(messages(), [resolve('mutationPermission.roleRequired')]);
    assert.equal(useViewerStore.getState().georefMutations.size, 0);
    assert.equal(siteEdits(store).size, 0);
    assert.equal(useViewerStore.getState().workspaceMode, 'view');
  });
}

/** The IfcSite rows of a model that is not in Edit mode. */
async function siteRows(name: string) {
  const store = await fixture(name);
  seed(store);
  useViewerStore.setState(OUTSIDE_EDIT_MODE);
  const host = render(<GeorefSiteSection modelId="m" editable />);
  click(host.querySelector('button')!);
  const enter = (label: string, value: string) => {
    const row = [...host.querySelectorAll('span')].find((s) => s.textContent === label)?.parentElement;
    assert.ok(row, label);
    click(row.querySelector('button')!);
    const input = row.querySelector('input');
    assert.ok(input, label);
    type(input, value);
    press(input, 'Enter');
  };
  return { store, enter };
}

it('a site coordinate can be written even when the map position is unreadable (#15363)', async () => {
  const { store, enter } = await siteRows('height-in-millimetres');
  markGeoreferenceUnstated(store);
  enter('RefLatitude', '47.5');
  await waitFor(() => siteEdits(store).size > 0, 'the location is written');
  assert.deepEqual(siteEdits(store).get(9), [47, 30, 0, 0]);
  assert.equal(useViewerStore.getState().workspaceMode, 'model');
  assert.deepEqual(messages(), []);
});

it('a site coordinate held for the other one does not enter Edit mode; the pair does (#15363)', async () => {
  const { store, enter } = await siteRows('no-georef');
  enter('RefLatitude', '47.5');
  await waitFor(() => messages().length > 0, 'the other coordinate is asked for');
  assert.deepEqual(messages(), [resolve('properties.georef.site.needsBoth')]);
  assert.equal(useViewerStore.getState().workspaceMode, 'view');
  enter('RefLongitude', '8.25');
  await waitFor(() => siteEdits(store).size > 0, 'both are written');
  assert.deepEqual(siteEdits(store), new Map([[9, [47, 30, 0, 0]], [10, [8, 15, 0, 0]]]));
  assert.equal(useViewerStore.getState().workspaceMode, 'model');
});

it('a site coordinate for a model that cannot be edited is refused with the reason (#15363)', async () => {
  const { store, enter } = await siteRows('height-in-millimetres');
  useViewerStore.setState({ canCollabEdit: () => false });
  enter('RefLatitude', '47.5');
  await waitFor(() => messages().length > 0, 'the refusal is shown');
  assert.deepEqual(messages(), [resolve('mutationPermission.roleRequired')]);
  assert.equal(siteEdits(store).size, 0);
});

it('offers no fix in a read-only panel (#10608)', async () => {
  const store = await fixture('height-in-millimetres');
  seed(store);
  const host = panel(store, { editable: false });
  assert.equal(await settled(host), '1 warning');
  openList(host);
  assert.ok(host.querySelector('[data-finding-code="ORTHOGONAL_HEIGHT_IMPLAUSIBLE"]'));
  assert.equal(button(host, 'Apply fix'), undefined);
});

it('shows the EPSG area of use in a lookup result (#10608, #10398)', async () => {
  const host = render(<EpsgLookupDialog onSelect={() => {}} />);
  const trigger = host.querySelector('button');
  assert.ok(trigger, 'the lookup trigger renders');
  click(trigger);
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input');
  assert.ok(input, 'the lookup dialog opens');
  type(input, '2056');
  const row = (): HTMLButtonElement | undefined => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find((b) => b.querySelector('code')?.textContent === '2056');
  for (const deadline = Date.now() + 15_000; Date.now() < deadline && !AREA_OF_USE_2056.test(row()?.textContent ?? '');) await advance(25);
  assert.match(row()?.textContent ?? '', AREA_OF_USE_2056, 'the 2056 result shows its area of use');
});

it('renders the German doctor detail with the fixture height (#10658)', async () => {
  const store = await fixture('height-in-millimetres');
  seed(store);
  registerLocale('de', georeferencingDe);
  setLocale('de');
  const host = panel(store, { editable: false });
  for (const deadline = Date.now() + 15_000; Date.now() < deadline;) {
    if (host.querySelector('[data-testid="georef-check-summary"]')?.textContent === '1 Warnung') break;
    await advance(25);
  }
  const toggle = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Georeferenzierungsprüfung'));
  assert.ok(toggle);
  click(toggle);
  const detail = host.querySelector('[data-finding-code="ORTHOGONAL_HEIGHT_IMPLAUSIBLE"] .text-muted-foreground');
  assert.equal(detail?.textContent, 'OrthogonalHeight 540000 ergibt eine Höhe von 540000 m außerhalb des plausiblen Bereichs. Prüfen, ob Millimeter statt Karteneinheiten eingetragen wurden.');
  act(() => setLocale('en'));
  assert.match(detail?.textContent ?? '', /gives a height of 540000 m/);
});

it('does not let a prior diagnosis settling between commit and passive cleanup run or overwrite', async () => {
  const rawStore1 = await fixture('height-in-millimetres');
  let diagnosed = 0;
  const store1: IfcDataStore = {
    ...rawStore1,
    relationshipsPending: undefined,
    entityIndex: {
      ...rawStore1.entityIndex,
      byType: new LazyByTypeMap({ expressIds: new Uint32Array(0), typeStrings: [], typeIndices: new Uint16Array(0) }),
    },
    get source() {
      diagnosed += 1;
      return rawStore1.source;
    },
  };

  let finalizeBusy = true;
  const releaseFinalize = registerFinalizePending(() => finalizeBusy);
  const origSetTimeout = globalThis.setTimeout;
  const origRaf = globalThis.requestAnimationFrame;
  const polls: Array<() => void> = [];
  const zeroTasks: Array<() => void> = [];
  const rafs: Array<() => void> = [];
  let captureFrame = false;
  let onNextCommit: (() => void) | null = null;

  const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const prevActEnv = g.IS_REACT_ACT_ENVIRONMENT;

  try {
    globalThis.setTimeout = ((callback: (...args: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
      if (ms === 100 && typeof callback === 'function') {
        polls.push(() => callback(...rest));
        const id = origSetTimeout(() => {}, 0);
        clearTimeout(id);
        return id;
      }
      if (captureFrame && ms === 0 && typeof callback === 'function') {
        zeroTasks.push(() => callback(...rest));
        const id = origSetTimeout(() => {}, 0);
        clearTimeout(id);
        return id;
      }
      return origSetTimeout(callback, ms, ...rest);
    }) as typeof globalThis.setTimeout;
    globalThis.requestAnimationFrame = (callback: FrameRequestCallback): number => {
      if (!captureFrame) return origRaf(callback);
      rafs.push(() => callback(0));
      return 0;
    };

    useViewerStore.setState({
      ...fixtureModels({ ...fixtureModel('m1'), ifcDataStore: store1 }),
      editEnabled: true,
      georefMutations: new Map(),
    });
    let switchModel!: (next: string) => void;
    const Harness = () => {
      const [modelId, setModelId] = useState('m1');
      switchModel = setModelId;
      return (
        <Profiler id="georef" onRender={() => { onNextCommit?.(); }}>
          <GeorefDiagnosisSection
            modelId={modelId}
            editable
            shownInPanel={{ doubleGeoref: false, scaleMismatch: false }}
          />
        </Profiler>
      );
    };
    render(<Harness />);

    assert.equal(polls.length, 1);
    finalizeBusy = false;
    captureFrame = true;
    polls.shift()!();
    rafs.shift()!();
    rafs.shift()!();
    assert.equal(zeroTasks.length, 1);
    const fireSettled = zeroTasks[0]!;

    globalThis.setTimeout = origSetTimeout;
    globalThis.requestAnimationFrame = origRaf;

    assert.equal(diagnosed, 0, 'deferred store has not been scanned before commit');
    onNextCommit = () => {
      onNextCommit = null;
      fireSettled();
      // Cross React Scheduler's 5 ms frame interval so it yields before flushing
      // passive effects, letting microtasks settle in the commit-to-cleanup gap.
      const yieldAt = performance.now() + 8;
      while (performance.now() < yieldAt) {
        // intentional short spin to cross React Scheduler's frameInterval
      }
    };
    g.IS_REACT_ACT_ENVIRONMENT = false;
    switchModel('missing');
    await new Promise((r) => origSetTimeout(r, 40));
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.requestAnimationFrame = origRaf;
    g.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    releaseFinalize();
  }
  await settle();

  assert.equal(onNextCommit, null, 'commit callback fired');
  assert.equal(diagnosed, 0, 'stale diagnosis must not run or land after a dependency change commits');
});
