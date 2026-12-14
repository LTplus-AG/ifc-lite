/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test, expect } from '@playwright/test';

// Build and test with the same flags. CI's default runs the real, keyless viewer path.
const disabled = process.env.VITE_IFCRENDER_ENABLED === 'false';
const api = process.env.VITE_IFCRENDER_API_ENABLED === 'true';

test('a disabled deployment keeps IFCRender off', async ({ page }) => {
  test.skip(!disabled, 'Deployment enables IFCRender');
  await page.goto('/?model=/samples/building-architecture.ifc');
  await page.getByRole('tab', { name: 'View', exact: true }).click();
  await expect(page.locator('[data-command-id="view:render"]')).toBeVisible();
  await expect(page.locator('[data-command-id="view:ifcrender"]')).toHaveCount(0);
});

test('manual handoff imports a result against the reviewed IFC view without provider traffic', async ({ page }) => {
  test.skip(disabled, 'Deployment disables IFCRender');
  const traffic: string[] = [];
  await page.route(/^https:\/\/(?:generativelanguage\.googleapis\.com|gemini\.google\.com)\//, async route => {
    traffic.push(route.request().url());
    await route.abort();
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/?model=/samples/building-architecture.ifc');
  await page.waitForFunction(() => {
    const s = globalThis.__ifc_lite_viewer_store__?.getState();
    return s?.models.size === 1 && !s.loading && !s.geometryStreamingActive;
  }, undefined, { timeout: 90000 });
  await page.getByRole('tab', { name: 'View', exact: true }).click();
  await button('IFCRender').click();
  const studio = page.getByRole('dialog', { name: 'IFCRender' });
  await expect(studio.getByAltText('Captured view')).toBeVisible({ timeout: 15000 });
  await button('Review inputs').click();
  await expect(studio.getByRole('link', { name: /Open Gemini/ })).toHaveAttribute('href', 'https://gemini.google.com/app');
  await expect(studio.getByLabel(/Gemini API key/)).toHaveCount(0);
  await expect(studio.getByRole('combobox', { name: 'Generation method' })).toHaveCount(api ? 1 : 0);
  const download = page.waitForEvent('download');
  await button('Download 1').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^IFCRender-1\.jpg$/);
  const input = studio.getByLabel('Import generated image');
  await input.setInputFiles({ name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('invalid') });
  await expect(studio.getByRole('alert')).toContainText('valid PNG');
  // Use the downloaded image as a deterministic, same-aspect return from the manual workflow.
  const localPath = test.info().outputPath(file.suggestedFilename());
  await file.saveAs(localPath);
  await input.setInputFiles(localPath);
  await expect(button('Save locally')).toBeVisible();
  await expect(studio.getByText(/Imported image/)).toBeVisible();
  await studio.getByRole('radiogroup').locator('label').filter({ hasText: 'Side by side' }).click();
  await expect(studio.getByAltText('Source', { exact: true })).toBeVisible();
  await expect(studio.getByAltText('AI concept', { exact: true })).toBeVisible();
  await test.info().attach('Local comparison', { body: await studio.screenshot(), contentType: 'image/png' });
  await button('Save locally').click();
  await expect(button('Favorite')).toBeVisible();
  await button('Refine').click();
  const choose = async (label: string, option: string) => {
    await studio.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name: option, exact: true }).click();
  };
  await expect(button('Review inputs')).toBeDisabled();
  await choose('Lighting', 'Overcast');
  await expect(button('Review inputs')).toBeEnabled();
  await button('Review inputs').click();
  await expect(studio).toContainText('soft overcast daylight');
  await button('Edit shot').click();
  await choose('Lighting', 'Keep result');
  await expect(button('Review inputs')).toBeDisabled();
  await choose('Environment', 'Promenade');
  await button('Review inputs').click();
  await expect(studio).toContainText('dry waterfront promenade');
  await expect(button('Download 2')).toBeVisible();
  await button('Edit shot').click();
  await choose('Environment', 'Keep site');
  await expect(button('Review inputs')).toBeDisabled();
  await studio.locator('input[type="file"]').setInputFiles(localPath);
  await expect(button('Review inputs')).toBeEnabled();
  await button('Review inputs').click();
  await expect(button('Download 3')).toBeVisible();
  // Closing a project must clear its draft and reviewed attachments, even with the dialog open.
  await page.evaluate(() => globalThis.__ifc_lite_viewer_store__!.getState().clearAllModels());
  await expect(studio.getByLabel('Scene brief')).toHaveValue('');
  await expect(button('Download 2')).toHaveCount(0);
  await expect(button('Review inputs')).toBeDisabled();
  expect(traffic).toEqual([]);
});

test('IFCRender keeps the IFC local, sends the reviewed frame once and refines from the same source', async ({ page }) => {
  test.skip(disabled || !api, 'Requires explicit API opt-in');
  // #13353: the result must remain distinguishable from the model capture after JPEG conversion.
  const generated = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d', { alpha: false })!;
    ctx.fillStyle = 'white';
    ctx.fillRect(32, 0, 32, 64);
    return { mimeType: 'image/png', data: canvas.toDataURL().split(',')[1] };
  });
  const requests: { mimeType: string; data: string }[][] = [];
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.route('https://generativelanguage.googleapis.com/**', async route => {
    const request = route.request();
    const { contents, generationConfig } = request.postDataJSON();
    expect(request.headers()['x-goog-api-key']).toBe('fixture-credential');
    expect(request.url()).not.toContain('fixture-credential');
    expect(request.postData()).not.toContain('building-architecture.ifc');
    expect(request.postData()).not.toContain('ISO-10303-21');
    expect(generationConfig.imageConfig.imageSize).toBe('1K');
    const images = contents[0].parts.flatMap((part: { inlineData?: { mimeType: string; data: string } }) => part.inlineData ? [part.inlineData] : []);
    requests.push(images);
    if (requests.length === 4) {
      await route.fulfill({ status: 429, body: 'Untrusted provider text' });
      return;
    }
    if (requests.length === 5) {
      // Simulate a bfcache round trip while the first request is in flight.
      await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
    }
    await route.fulfill({ json: { candidates: [{ content: { parts: [{ inlineData: generated }] } }] } });
  });
  await page.goto('/?model=/samples/building-architecture.ifc');
  await page.waitForFunction(() => {
    const s = globalThis.__ifc_lite_viewer_store__?.getState();
    return s?.models.size === 1 && !s.loading && !s.geometryStreamingActive;
  }, undefined, { timeout: 90000 });
  await page.getByRole('tab', { name: 'View', exact: true }).click();
  await button('IFCRender').click();
  const studio = page.getByRole('dialog', { name: 'IFCRender' });
  const capture = studio.getByAltText('Captured view');
  await expect(capture).toBeVisible({ timeout: 15000 });
  await button('More context').click();
  await expect(button('Review inputs')).toBeEnabled();
  await test.info().attach('IFCRender composition', { body: await studio.screenshot(), contentType: 'image/png' });
  await button('Review inputs').click();
  await expect(page.getByRole('link', { name: /Open Gemini/ })).toHaveAttribute('href', 'https://gemini.google.com/app');
  const chooseApi = async () => {
    await studio.getByRole('combobox', { name: 'Generation method' }).click();
    await page.getByRole('option', { name: 'Gemini API', exact: true }).click();
  };
  await chooseApi();
  // #13353: the session outlives the closed dialog, including its pagehide protection.
  const keyField = page.getByLabel(/Gemini API key/);
  await keyField.fill('fixture-credential');
  await page.keyboard.press('Escape');
  await expect(studio).toBeHidden();
  await button('IFCRender').click();
  await expect(keyField).toHaveValue('fixture-credential');
  await page.keyboard.press('Escape');
  await expect(studio).toBeHidden();
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  await button('IFCRender').click();
  await expect(keyField).toHaveValue('');
  await expect(button('Generate · 1 paid request')).toBeDisabled();
  await keyField.fill('fixture-credential');
  await page.getByLabel(/Save inputs/).check();
  expect(requests).toHaveLength(0);
  await button('Generate · 1 paid request').click();
  await expect(button('Refine')).toBeVisible({ timeout: 10000 });
  await expect(button('Favorite')).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toHaveLength(1);
  expect(requests[0][0].data.length).toBeGreaterThan(5000);
  await button('Refine').click();
  await page.getByLabel('Describe your refinement').fill('Soft evening light');
  await button('Review inputs').click();
  await chooseApi();
  await button('Generate · 1 paid request').click();
  await expect(button('Refine')).toBeVisible({ timeout: 10000 });
  expect(requests).toHaveLength(2);
  expect(requests[1]).toHaveLength(2);
  expect(requests[1][0].data === requests[0][0].data).toBe(true);
  const result = await page.evaluate(async ({ mimeType, data }) => {
    const image = new Image();
    image.src = `data:${mimeType};base64,${data}`;
    await image.decode();
    const ctx = new OffscreenCanvas(64, 64).getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    const red = (x: number) => ctx.getImageData(x, 32, 1, 1).data[0];
    return { width: image.naturalWidth, height: image.naturalHeight, left: red(16), right: red(48) };
  }, requests[1][1]);
  expect(result).toMatchObject({ width: 64, height: 64 });
  expect(result.left).toBeLessThan(10);
  expect(result.right).toBeGreaterThan(245);
  // A partial batch retains the paid result, stops at the quota response and never retries.
  await button('New variation').click();
  await button('Review inputs').click();
  await chooseApi();
  await studio.getByRole('combobox', { name: 'Images' }).click();
  await page.getByRole('option', { name: '3', exact: true }).click();
  // Simulate a full local store for the first result, followed by the provider 429.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === 'ifc-lite-ifcrender' && this.name === 'outputs') {
        throw new DOMException('Storage full', 'QuotaExceededError');
      }
      return put.apply(this, args);
    };
  });
  await button('Generate · 3 paid requests').click();
  await expect(studio.getByRole('alert')).toContainText('quota');
  await expect(studio.getByRole('alert')).toContainText('Local save failed');
  await expect(button('Save locally')).toBeVisible();
  expect(requests).toHaveLength(4);
  await expect(studio.getByRole('button', { name: /^AI concept [0-9]/ })).toHaveCount(3);
  await expect(studio).not.toContainText('Untrusted provider text');
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes('fixture-credential'))).toBe(false);
  await button('New variation').click();
  await button('Review inputs').click();
  await chooseApi();
  await page.getByLabel(/Save inputs/).uncheck();
  await studio.getByRole('combobox', { name: 'Images' }).click();
  await page.getByRole('option', { name: '3', exact: true }).click();
  await button('Generate · 3 paid requests').click();
  await expect(studio.getByRole('alert')).toContainText('Cancelled');
  await expect(page.getByLabel(/Gemini API key/)).toHaveValue('');
  await expect(button('Generate · 3 paid requests')).toBeDisabled();
  expect(requests).toHaveLength(5);
});
