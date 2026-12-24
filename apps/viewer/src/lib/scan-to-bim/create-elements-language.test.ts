/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Why an element could not be created from a scan, in the chosen language
 * (#14832), in the order the viewer loads things: the language at startup,
 * the editing code and its English texts later. A message the startup
 * metadata does not know is dropped from the language and shows in English.
 * So nothing that loads the editing code may be imported at the top here.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, it } from 'node:test';
import type { ScanElementProposal } from '@ifc-lite/geometry/scan-proposals';
import { createLocaleActivator } from '@/i18n/locale-activation';
import { englishMessage, setLocale } from '@/i18n/registry';

const pipe: ScanElementProposal = {
  id: 'pipe-0', ifcClass: 'IfcPipeSegment', confidence: 1, basis: 'cylinder', sources: [], fit: { rmsMetres: 0, inlierPoints: 1 },
  geometry: { kind: 'pipe', start: [0, 0, 1], end: [2, 0, 1], radiusMetres: 0.05 },
} as unknown as ScanElementProposal;

before(async () => {
  const activator = createLocaleActivator({ de: async () => (await import('@/i18n/locales/de')).default });
  assert.equal(await activator.activate(['de']), 'de');
  assert.equal(englishMessage('editRefusal.scan.pipeClass'), undefined, 'the language is loaded before the editing code');
});
let restore = () => {};
afterEach(() => { restore(); });

for (const [failing, english, shown] of [
  ['class', 'pipe-0: cannot make it IfcPipeSegment', /^pipe-0: Die Klasse IfcPipeSegment/],
  ['provenance', 'pipe-0: cannot record its provenance', /^pipe-0: Die Herkunft/],
  ['GlobalId', 'pipe-0: the created element has no GlobalId', /^pipe-0: Das erstellte Bauteil hat keine GlobalId/],
] as const) it(`#14832 a scan element without its ${failing} is refused in the chosen language`, async () => {
  const { useViewerStore } = await import('@/store');
  const { MODEL_ID, seedModelingSession } = await import('@/test/modeling-session-fixture');
  const { createScanElements } = await import('./create-elements');
  const { shownRefusal } = await import('@/lib/refusal');
  const original = useViewerStore.getState();
  restore = () => useViewerStore.setState(original);
  const view = await seedModelingSession();
  if (failing === 'class') useViewerStore.setState({ setEntityType: () => null });
  if (failing === 'provenance') useViewerStore.setState({ createPropertySet: () => null });
  if (failing === 'GlobalId') {
    const write = useViewerStore.getState().createPropertySet;
    useViewerStore.setState({ createPropertySet: (...args) => {
      const written = write(...args);
      view.getNewEntity = () => null;
      return written;
    } });
  }
  setLocale('de');
  const outcome = createScanElements({ modelId: MODEL_ID, proposals: [pipe], scanName: 'room.e57' });
  assert.ok(!outcome.ok);
  assert.equal(outcome.reason, english);
  assert.match(shownRefusal(outcome), shown);
});
