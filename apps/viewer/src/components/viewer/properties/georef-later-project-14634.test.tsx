/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: the Georeference panel reads a later project georeference in that project's length unit, and its check
 * says when it cannot judge one.
 */
import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractGeoreferencingOnDemand, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { advance, cleanup, render } from '@/test/render.js';
import { seedGeorefModel } from '@/test/georef-check-fixture.js';
import { useViewerStore } from '@/store';
import { file, project } from '../../../../../../packages/parser/test/support/georef-projects.js';
import { GeoreferencingPanel } from './GeoreferencingPanel';
import GeorefDiagnosisSection from './georef-diagnosis-section';

const initialState = useViewerStore.getState();
afterEach(() => {
  cleanup();
  useViewerStore.setState(initialState, true);
});

const parse = (text: string): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
const scaleWarnings = (host: HTMLElement) => [...host.querySelectorAll('[aria-label]')].filter((el) => /scale/i.test(el.getAttribute('aria-label') ?? ''));

it('the panel checks the Scale of a later millimetre project against millimetres, not the file metres', async () => {
  const store = await parse(file(project(0, 'm'), project(1, 'mm', 'conversion')));
  seedGeorefModel(store);
  // The file's unit, as the model panel passes it.
  const host = render(<GeoreferencingPanel georef={extractGeoreferencingOnDemand(store)} schemaVersion="IFC4" modelId="m" lengthUnitScale={1} />);
  assert.deepEqual(scaleWarnings(host), []);
});

it('the check says it cannot judge a later project in another unit, and why', async () => {
  seedGeorefModel(await parse(file(project(0, 'm'), project(1, 'mm', 'conversion'))));
  const host = render(<GeorefDiagnosisSection modelId="m" editable shownInPanel={{ doubleGeoref: false, scaleMismatch: false }} />);
  let summary = '';
  for (const deadline = Date.now() + 15_000; Date.now() < deadline && (!summary || summary === 'Checking…');) {
    await advance(25);
    summary = host.querySelector('[data-testid="georef-check-summary"]')?.textContent ?? '';
  }
  assert.equal(summary, 'Cannot be judged');
  assert.match(host.querySelector('[data-testid="georef-check-not-judged"]')?.textContent ?? '', /another length unit than the file/);
});
