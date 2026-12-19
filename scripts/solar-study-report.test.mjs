// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from '@playwright/test';

test('#13848 saving the report preserves controls without creating bookmarks', async t => {
  const bundled = existsSync(chromium.executablePath());
  const chrome = ['/opt/google/chrome/chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => existsSync(path));
  if (!bundled && !chrome) return t.skip('Install Chromium with pnpm exec playwright install chromium');
  const browser = await chromium.launch({ executablePath: bundled ? chromium.executablePath() : chrome });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const template = await readFile(new URL('./spikes/solar-study/report.html', import.meta.url), 'utf8');
  const study = { site: [0, 0], north: [0, 1], weather: {}, box: [], scenarios: [{ faces: [] }, { faces: [] }] };
  await page.setContent(template.replace('__STUDY_DATA__', JSON.stringify(study)));
  async function reopen() {
    const pending = page.waitForEvent('download');
    await page.click('#download');
    const html = await readFile(await (await pending).path(), 'utf8');
    await page.goto('about:blank');
    await page.setContent(html);
    assert.equal(await page.inputValue('#metric'), 'shadow');
  }
  const saved = page.getByRole('button', { name: /^View \d/ });
  await page.click('#save');
  await page.getByText('Shadow study', { exact: true }).click();
  await reopen();
  await reopen();
  assert.deepEqual(await saved.allTextContents(), ['View 1 · Annual irradiation']);
  await page.getByText('Clear saved views', { exact: true }).click();
  await reopen();
  assert.equal(await saved.count(), 0);
});
