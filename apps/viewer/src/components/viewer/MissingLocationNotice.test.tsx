/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What a user sees who opens a file without a location, and who does not see it. */

import '@/test/setup-dom.js';
(globalThis as unknown as { __APP_VERSION__: string }).__APP_VERSION__ = '0.0.0-test';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act } from 'react';
import type { IfcDataStore } from '@ifc-lite/parser';
import { resetFeaturesForTest } from '@/lib/features';
import { GEOREF_FOCUS_ATTRIBUTE, pendingGeorefSectionFocus } from '@/lib/site-context/georef-section-focus';
import { getSiteWorkspaceRequest } from '@/lib/site-workspace/navigation';
import { useViewerStore, type FederatedModel } from '@/store';
import { parseIfcBytes } from '@/test/georef-check-fixture';
import { cleanup, click } from '@/test/render';
import { fixtureModel } from '@/test/store-fixture';
import { renderViewerLayout } from '@/test/viewer-layout-harness';

const initial = useViewerStore.getState();
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  resetFeaturesForTest();
  useViewerStore.setState(initial, true);
});

const LOCATIONS = {
  none: '',
  map: `#8=IFCPROJECTEDCRS('EPSG:2154',$,$,$,$,$,#5);
#9=IFCMAPCONVERSION(#4,#8,653210.,6862010.,35.,1.,0.,1.);`,
  site: "#10=IFCSITE('2mj5Hja8yfJfRTJSXP39EZ',$,'Site',$,$,$,$,$,.ELEMENT.,(48,51,24,0),(2,21,7,0),35.,$,$);",
};
const parse = (location: keyof typeof LOCATIONS): Promise<IfcDataStore> => parseIfcBytes(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('project.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCUNITASSIGNMENT((#5));
#7=IFCPROJECT('1mj5Hja8yfJfRTJSXP39EZ',$,'Project',$,$,$,$,(#4),#6);
${LOCATIONS[location]}
ENDSEC;
END-ISO-10303-21;
`));

async function openFile(id: string, location: keyof typeof LOCATIONS, extra: Partial<FederatedModel> = {}): Promise<FederatedModel> {
  return { ...fixtureModel(id), ifcDataStore: await parse(location), loadState: 'complete', ...extra };
}
const show = (...models: FederatedModel[]) => act(() => {
  useViewerStore.setState({ models: new Map(models.map(model => [model.id, model])), activeModelId: models[0].id });
});
/** Compared as a flag: printing a DOM node for a failed assertion takes minutes. */
const shown = (root: HTMLElement) => notice(root) !== null;
const notice = (root: HTMLElement) => root.querySelector('[data-testid="missing-location-notice"]');
const button = (root: HTMLElement, name: string) => [...(notice(root)?.querySelectorAll('button') ?? [])]
  .find(element => element.textContent?.trim() === name || element.getAttribute('aria-label') === name);
/**
 * The Site panel loads lazily: on the first click the focus request stays pending
 * while its chunk loads; once cached, GeorefEmptyState mounts inside `click()` and
 * consumes the request onto `[data-georef-focus]`.
 */
const focusedAddGeoref = (root: HTMLElement, modelId: string): boolean => {
  const pending = pendingGeorefSectionFocus();
  if (pending) return pending.modelId === modelId && pending.section === 'addGeoref';
  return root.querySelector(`[${GEOREF_FOCUS_ATTRIBUTE}]`) !== null;
};

test('a file without a location gets a hint that leads to Site → Location', async () => {
  const root = renderViewerLayout();
  assert.equal(shown(root), false, 'nothing is open yet');
  show(await openFile('plain', 'none'));
  assert.match(notice(root)?.textContent ?? '', /This model has no location/);
  const add = button(root, 'Add location');
  assert.ok(add, 'the way to add one is offered');
  assert.ok(add.tabIndex >= 0 && !add.disabled, 'the keyboard reaches it');
  click(add);
  assert.deepEqual([getSiteWorkspaceRequest().tab, getSiteWorkspaceRequest().modelId], ['location', 'plain']);
  assert.equal(focusedAddGeoref(root, 'plain'), true, 'Add georeferencing is focused or queued');
  assert.equal(shown(root), false, 'a hint that was followed is done');
});

test('once dismissed it stays away for the session, also for the next file', async () => {
  show(await openFile('plain', 'none'));
  const root = renderViewerLayout();
  const dismiss = button(root, 'Dismiss location hint');
  assert.ok(dismiss, 'it can be dismissed');
  assert.ok(dismiss.tabIndex >= 0, 'the keyboard reaches it');
  click(dismiss);
  assert.equal(shown(root), false);
  cleanup();
  show(await openFile('next', 'none'));
  assert.equal(shown(renderViewerLayout()), false);
});

test('no hint for a file with a location, from its map coordinates, its site or an edit', async () => {
  const root = renderViewerLayout();
  const plain = await openFile('plain', 'none');
  show(plain);
  assert.ok(shown(root), 'the hint shows for the plain file');
  for (const location of ['map', 'site'] as const) {
    show(await openFile(location, location));
    assert.equal(shown(root), false, `${location}: the file has a location`);
  }
  show(plain, await openFile('map', 'map'));
  assert.equal(shown(root), false, 'the federation has a location');
  show(plain);
  act(() => useViewerStore.setState({ georefMutations: new Map([['plain', { projectedCRS: { name: 'EPSG:2154' } }]]) }));
  assert.equal(shown(root), false, 'the user has added one');
});

test('no hint while a file loads, for a file streamed read-only, or where the model cannot be placed', async () => {
  const root = renderViewerLayout();
  for (const [why, extra] of [
    ['loading', { loadState: 'hydrating-metadata' }], ['streamed read-only', { isUnboundedStreaming: true }],
  ] as const) {
    show(await openFile('plain', 'none', extra));
    assert.equal(shown(root), false, why);
  }
  show(await openFile('plain', 'none'));
  assert.ok(shown(root), 'the hint shows once the file is read');
  act(() => resetFeaturesForTest({ default: 'all', disable: ['edit.placement'] }));
  cleanup();
  assert.equal(shown(renderViewerLayout()), false, 'placing models is switched off');
});

test('the hint has its own line above the model, outside the area that holds the model and the credits', async () => {
  show(await openFile('plain', 'none'));
  const root = renderViewerLayout();
  const hint = notice(root);
  assert.ok(hint, 'the shell shows the hint');
  assert.ok(root.querySelector('header')?.contains(hint), 'it belongs to the header');
  assert.equal(root.querySelector('main')?.contains(hint), false, 'it is not over the model');
});

test('switching the active or selected unlocated model updates which model Add location opens', async () => {
  const root = renderViewerLayout();
  show(await openFile('first', 'none'), await openFile('second', 'none'));
  assert.ok(shown(root), 'the hint shows for the unlocated federation');
  act(() => useViewerStore.setState({ activeModelId: 'second' }));
  const add = button(root, 'Add location');
  assert.ok(add, 'the way to add a location is offered');
  click(add);
  assert.deepEqual([getSiteWorkspaceRequest().tab, getSiteWorkspaceRequest().modelId], ['location', 'second']);
  assert.equal(focusedAddGeoref(root, 'second'), true, 'Add georeferencing is focused or queued for the active model');
});

test('switching selectedModelId when no model is active updates which unlocated model Add location opens', async () => {
  const root = renderViewerLayout();
  show(await openFile('first', 'none'), await openFile('second', 'none'));
  act(() => useViewerStore.setState({ activeModelId: null, selectedModelId: 'second' }));
  const add = button(root, 'Add location');
  assert.ok(add, 'the way to add a location is offered');
  click(add);
  assert.deepEqual([getSiteWorkspaceRequest().tab, getSiteWorkspaceRequest().modelId], ['location', 'second']);
  assert.equal(focusedAddGeoref(root, 'second'), true, 'Add georeferencing is focused or queued for the selected model');
});
