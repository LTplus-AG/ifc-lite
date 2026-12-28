/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Found in the panel audit for #14517.
 * The IDS correction ticks every failed element in advance, so each one has to
 * be reachable to untick it. The list was cut off at its maximum height
 * without scrolling, at any window size. The permission list shown before an
 * extension is installed uses the same scroll area and was cut off as well.
 */
import { expect, test, type Locator } from '@playwright/test';
import type { ViewerState } from '../../apps/viewer/src/store';

declare global { var __ifc_lite_viewer_store__: { getState(): ViewerState }; }

const TYPES = ['IFCWALL', 'IFCSLAB', 'IFCROOF', 'IFCBUILDINGELEMENTPROXY', 'IFCFURNITURE'];
/** Fails for every element of the types above: the sample has no such property. */
const IDS = `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>Missing marks</title></info>
  <specifications><specification name="Elements have a mark" ifcVersion="IFC4">
    <applicability minOccurs="0" maxOccurs="unbounded"><entity><name><xs:restriction base="xs:string">
      ${TYPES.map((type) => `<xs:enumeration value="${type}"/>`).join('')}
    </xs:restriction></name></entity></applicability>
    <requirements><property dataType="IFCLABEL" cardinality="required">
      <propertySet><simpleValue>Pset_SiteCheck</simpleValue></propertySet>
      <baseName><simpleValue>Mark</simpleValue></baseName>
    </property></requirements>
  </specification></specifications>
</ids>`;

/** Whole control on screen with nothing on top. */
const inReach = (control: Locator) => control.evaluate((el) => {
  const box = el.getBoundingClientRect();
  const x = box.x + box.width / 2;
  return [box.top + 2, box.bottom - 2].every((y) => el.contains(document.elementFromPoint(x, y)));
});

test.use({ viewport: { width: 1440, height: 900 } });

test('every element of an IDS correction can be reached and unticked', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged'));
  await page.goto('/?model=/samples/building-architecture.ifc');
  await page.waitForFunction(() => {
    const state = globalThis.__ifc_lite_viewer_store__?.getState();
    return Boolean(state && state.models.size > 0 && !state.loading);
  }, null, { timeout: 120_000 });
  await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('validation'));
  await page.locator('input[type="file"][accept*=".ids"]').first()
    .setInputFiles({ name: 'marks.ids', mimeType: 'application/xml', buffer: Buffer.from(IDS) });
  await page.getByRole('button', { name: 'Run Validation', exact: true }).click();
  await page.getByRole('button', { name: /^Correct/ }).click();

  const dialog = page.getByRole('dialog', { name: 'Correct Property Requirement' });
  const boxes = dialog.getByRole('checkbox');
  await expect(boxes).toHaveCount(14);
  const last = boxes.last();
  const value = dialog.getByRole('textbox');
  let selected = 14;
  for (const height of [900, 360]) {
    await page.setViewportSize({ width: height === 900 ? 1440 : 1280, height });
    await value.fill(`W-${height}`);
    await expect.poll(() => inReach(value)).toBe(true);
    // The wheel over the list goes on to the dialog once the list is at its end.
    await dialog.getByRole('checkbox').first().hover();
    await expect(async () => {
      await page.mouse.wheel(0, 300);
      expect(await inReach(last)).toBe(true);
    }).toPass({ timeout: 10_000 });
    await last.click();
    selected += height === 900 ? -1 : 1;
    const apply = dialog.getByRole('button', { name: `Apply to ${selected} entities` });
    await expect(apply).toBeEnabled();
    expect(await inReach(apply)).toBe(true);
    await boxes.first().scrollIntoViewIfNeeded();
  }
});

const CAPABILITIES = ['model.read', 'model.mutate:Pset_*', 'model.create', 'model.delete', 'viewer.read', 'viewer.colorize',
  'viewer.isolate', 'viewer.fly', 'viewer.section', 'export.create:csv', 'storage.local', 'network.fetch:api.example.com'];

/** The build output is imported at run time, so listing the tests needs no build. */
async function packExtension(): Promise<Buffer> {
  const { buildBundleFromFiles, packBundle } = await import('../../packages/extensions/dist/index.js');
  const file = { path: 'manifest.json', bytes: new TextEncoder().encode(JSON.stringify({
    manifestVersion: 1, id: 'com.example.many', name: 'Many permissions', description: 'Test extension', version: '1.0.0',
    engines: { ifcLiteSdk: '>=0.0.0' }, capabilities: CAPABILITIES, activation: ['onStartup'], contributes: {}, entry: {},
  })) };
  const built = buildBundleFromFiles(new Map([[file.path, file]]), file, 'iflx');
  if (!built.ok) throw new Error(`Test extension rejected: ${JSON.stringify(built.errors)}`);
  return Buffer.from(packBundle(built.value));
}

test('every permission of an extension can be reached before it is installed', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(globalThis.__ifc_lite_viewer_store__));
  await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().showWorkspacePanel('extensions'));
  await page.locator('input[type="file"][accept=".iflx"]')
    .setInputFiles({ name: 'many.iflx', mimeType: 'application/octet-stream', buffer: await packExtension() });
  const boxes = page.getByRole('dialog').getByRole('checkbox');
  await expect(boxes).toHaveCount(CAPABILITIES.length);
  expect(await inReach(boxes.last())).toBe(false);
  await boxes.first().hover();
  await expect(async () => {
    await page.mouse.wheel(0, 300);
    expect(await inReach(boxes.last())).toBe(true);
  }).toPass({ timeout: 10_000 });
});
