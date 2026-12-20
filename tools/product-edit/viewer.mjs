// SPDX-License-Identifier: MPL-2.0
import { injectApplyFailure, failUndo, corruptOverlay } from './viewer-faults.mjs';
import { chromium } from '@playwright/test';
import { createServer } from '../../apps/viewer/node_modules/vite/dist/node/index.js';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const dir = resolve(process.argv[2]);
const server = await createServer({
  root: resolve('apps/viewer'),
  server: { host: '127.0.0.1', port: 46179, strictPort: true, open: false },
  logLevel: 'error',
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1500, height: 960 } });
  page.on('pageerror', (e) => console.error('Page', e.message.slice(0, 220)));
  page.on('console', (m) => {
    if (m.type() === 'error') console.error('Console', m.text().slice(0, 160));
  });
  page.setDefaultTimeout(30000);
  await page.goto('http://127.0.0.1:46179/', { waitUntil: 'domcontentloaded' });
  await page.locator('#file-input-open').setInputFiles(resolve(dir, 'silencers.ifcx'));
  const state = async () =>
    page.evaluate(async () => {
      const { useViewerStore } = await import('/src/store/index.ts');
      const s = useViewerStore.getState();
      return [
        s.models.size,
        s.loading,
        s.ifcDataStore?.schemaVersion,
        s.selectedEntityId,
        s.ifcDataStore?.productPaths?.size,
        document.body.innerText.slice(-270),
      ];
    });
  const select = async (side) => {
    await page.evaluate(async (side) => {
      const { useViewerStore } = await import('/src/store/index.ts');
      const s = useViewerStore.getState();
      const { paths } = await import('/src/lib/product/pair.ts');
      const { toGlobalIdFromModels } = await import('/src/store/globalId.ts');
      const local = s.ifcDataStore.productPaths.get(paths[side]);
      s.setSelectedEntityId(toGlobalIdFromModels(s.models, s.models.keys().next().value, local));
    }, side);
  };
  try {
    await page.evaluate(async () => {
      window.productStore = (await import('/src/store/index.ts')).useViewerStore;
    });
    await page.waitForFunction(() => {
      const s = window.productStore.getState();
      return !s.loading && s.models.size === 1 && s.ifcDataStore?.productPaths?.size > 0;
    });
    const checkCarrier = async (name) =>
      page.evaluate(
        async ({ file, layer, parser }) => {
          const { parseFederatedIfcx } = await import(parser);
          const { withIfcxParamEvaluation } = await import('/src/hooks/ingest/ifcxParamEvaluation.ts');
          const calls = [],
            diagnostics = [];
          const files = [file, layer].map((s, i) => ({
            name: i + '.ifcx',
            buffer: new TextEncoder().encode(s).buffer,
          }));
          const result = await withIfcxParamEvaluation(({ evaluator }) =>
            parseFederatedIfcx(files, {
              onParamDiagnostic: (d) => diagnostics.push(d),
              evaluator: {
                evaluate: async (request) => {
                  calls.push(request.valuesJson);
                  return evaluator.evaluate(request);
                },
              },
            }),
          );
          return { calls, diagnostics, meshes: result.meshes.length };
        },
        {
          file: readFileSync(resolve(dir, name + '.ifcx'), 'utf8'),
          layer: readFileSync(resolve(dir, 'illegal-override.ifcx'), 'utf8'),
          parser: '/@fs/' + resolve('packages/ifcx/dist/index.js'),
        },
      );
    const denied = await checkCarrier('type-scoped');
    assert.deepEqual(denied.calls, []);
    assert.equal(denied.meshes, 2);
    const coded = (diagnostics) => diagnostics.filter((d) => !(d.status === 'unverified' && !d.code));
    assert.deepEqual(
      coded(denied.diagnostics).map((d) => d.code),
      ['typeOverride'],
    );
    const allowed = await checkCarrier('silencers');
    // This release cannot lower repeat. It must preserve both stored bodies.
    assert.deepEqual(
      coded(allowed.diagnostics).map((d) => d.code),
      ['unsupported'],
    );
    console.log('PASS rejected illegal carrier before dispatch, kept stored geometry on unsupported repeat');
    assert.deepEqual(allowed.calls, ['{"splitters":5}']);
    assert.equal(allowed.meshes, 2);
    await page.route(/product_edit_bg\.wasm/, (route) => route.abort(), { times: 1 });
    await select('A');
    const panel = page.getByRole('region', { name: 'Product editor' });
    const count = panel.getByRole('spinbutton');
    const see = (t) => panel.getByText(t, { exact: false }).first().waitFor();
    await panel.getByRole('button', { name: 'Retry evaluation' }).click();
    await see('SPL80-04');
    console.log('PASS worker initialization retry');
    // #13347: fail one draft transfer without invalidating the authorized base.
    await page.evaluate(() => {
      const send = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...args) {
        if (message?.side === 'A' && message.n === 5 && Array.isArray(message.layers)) {
          Worker.prototype.postMessage = send;
          throw new Error('Draft transfer interrupted');
        }
        return send.call(this, message, ...args);
      };
    });
    await count.fill('5');
    await see('Draft transfer interrupted');
    const retry = panel.getByRole('button', { name: 'Retry evaluation' });
    await retry.click();
    await see('cooling down');
    assert.equal(await count.inputValue(), '5');
    // Exercise the actual cooldown without changing the viewer's clock.
    await new Promise((resolve) => setTimeout(resolve, 30000));
    await retry.click();
    await see('SPL80-05');
    console.log('PASS interrupted draft retries the same input after cooldown');
    await count.fill('2');
    await see('Warning');
    await count.fill('10');
    await see('block airflow');
    assert.equal(await panel.getByText('Apply', { exact: true }).isDisabled(), true);
    await count.fill('5');
    await see('SPL80-05');
    // #13347: hold both worker starts so neither selection has been revalidated.
    const binding = /product_edit_bg\.wasm/;
    const gate = Promise.withResolvers();
    await page.route(binding, async (route) => {
      await gate.promise;
      await route.continue();
    }, { times: 2 });
    try {
      for (const side of ['B', 'A']) {
        const starting = page.waitForRequest(binding);
        await select(side);
        await starting;
      }
      assert.equal(await panel.getByText('Apply', { exact: true }).isVisible(), false, 'stale Apply');
      assert.equal(await panel.getByText('SPL80-05', { exact: false }).isVisible(), false);
    } finally {
      gate.resolve();
    }
    console.log('PASS rapid A-B-A invalidated the preview before revalidation');
    await see('SPL80-04');
    await count.fill('5');
    await see('SPL80-05');
    await panel.getByText('Cancel', { exact: true }).click();
    await see('SPL80-04');
    const apply = panel.getByText('Apply', { exact: true });
    assert.ok(await apply.isDisabled());
    // #13347: author the inherited number, then undo to the absent override.
    await count.fill('');
    await count.fill('4');
    await apply.click();
    await see('Own value');
    assert.equal(await count.inputValue(), '4');
    await panel.getByText('Undo edit').click();
    await see('Default');
    assert.equal(await count.inputValue(), '4');
    assert.ok(await apply.isDisabled());
    console.log('PASS explicit four and Undo to inherited four');
    await count.fill('5');
    await see('SPL80-05');
    // #13347: a refused Apply must preserve both the dirty scene and the preview.
    await page.evaluate(() => {
      window.productStore.setState({ dirtyModels: new Set(window.productStore.getState().models.keys()) });
    });
    await apply.click();
    await see('Save or undo pending viewer edits');
    assert.equal(await count.inputValue(), '5');
    assert.ok(await apply.isEnabled());
    assert.equal(await page.evaluate(() => window.productStore.getState().dirtyModels.size), 1);
    await page.evaluate(() => window.productStore.setState({ dirtyModels: new Set() }));
    await apply.click();
    await see('Own value');
    await see('SPL80-05');
    console.log('PASS refused Apply kept the same draft for retry');
    const buffers = () =>
      page.evaluate(() =>
        window.productStore
          .getState()
          .ifcDataStore._federatedBuffers.map(({ buffer }) => new TextDecoder().decode(buffer)),
      );
    const before = await buffers();
    await count.fill('6');
    await see('SPL80-06');
    await failUndo(page, panel, false);
    assert.equal(await count.inputValue(), '6');
    assert.ok(await apply.isEnabled());
    assert.deepEqual(await buffers(), before);
    console.log('PASS refused Undo kept the active draft and committed layers');
    await injectApplyFailure(page, false);
    await panel.getByText('Apply', { exact: true }).click();
    await see('SPL80-05');
    await page.evaluate(() => window.detachFault());
    assert.deepEqual(await buffers(), before);
    assert.ok(await panel.getByText('Undo edit').isEnabled());
    console.log('PASS rollback retained both buffers and Undo');
    await failUndo(page, panel, true);
    assert.deepEqual(await buffers(), before);
    assert.ok(await panel.getByText('Undo edit').isEnabled());
    console.log('PASS failed Undo retained the edit for retry');
    const download = page.waitForEvent('download');
    await panel.getByText('Save committed IFCX').click();
    const file = await download;
    assert.equal(file.suggestedFilename(), 'silencers-edited.ifcx');
    assert.ok(readFileSync(await file.path()).equals(readFileSync(resolve(dir, 'five-four.ifcx'))));
    await select('B');
    await see('SPL80-04');
    await panel.getByText('Undo edit').click();
    await see('Silencer A');
    await see('Default');
    await see('SPL80-04');
    const original = page.waitForEvent('download');
    await panel.getByText('Save committed IFCX').click();
    assert.ok(
      readFileSync(await (await original).path()).equals(readFileSync(resolve(dir, 'silencers.ifcx'))),
    );
    console.log('PASS browser download and Undo including absent override');
    await page.locator('#file-input-open').setInputFiles(resolve(dir, 'five-four.ifcx'));
    await page.waitForFunction(() => {
      const s = window.productStore.getState();
      return (
        !s.loading &&
        s.models.size === 1 &&
        s.ifcDataStore?.productPaths?.size > 0 &&
        !s.ifcDataStore?._federatedBuffers
      );
    });
    await select('A');
    await see('SPL80-05');
    assert.ok(await panel.getByText('Undo edit').isDisabled());
    await select('B');
    await see('SPL80-04');
    console.log('PASS reopened five / four without session history');
    await count.fill('5');
    await see('SPL80-05');
    await injectApplyFailure(page, false);
    await panel.getByText('Apply', { exact: true }).click();
    await see('Silencer B');
    await see('SPL80-04');
    await page.evaluate(() => window.detachFault());
    const recovered = page.waitForEvent('download');
    await panel.getByText('Save committed IFCX').click();
    assert.ok(
      readFileSync(await (await recovered).path()).equals(readFileSync(resolve(dir, 'five-four.ifcx'))),
    );
    console.log('PASS restored original file after injected reset failure');
    await count.fill('6');
    await see('SPL80-06');
    await corruptOverlay(page);
    await panel.getByText('Apply', { exact: true }).click();
    await page.waitForFunction(() => window.productResets === 1 && !window.productStore.getState().loading);
    await page.evaluate(() => window.detachFault());
    await see('SPL80-04');
    assert.equal(await page.evaluate(() => window.productStore.getState().models.size), 1);
    assert.deepEqual(await buffers(), [readFileSync(resolve(dir, 'five-four.ifcx'), 'utf8')]);
    console.log('PASS malformed overlay failed after real reset and restored the committed pair');
    await count.fill('7');
    await see('SPL80-07');
    await injectApplyFailure(page, true);
    await panel.getByText('Apply', { exact: true }).click();
    const recovery = page.getByText('Download previous product file');
    try {
      await recovery.waitFor();
      await page.evaluate(() => window.productStore.getState().showWorkspacePanel('model'));
      await recovery.waitFor({ state: 'detached' });
      await page.evaluate(() => window.productStore.getState().showWorkspacePanel('properties'));
      await recovery.waitFor({ timeout: 5000 });
      console.log('PASS recovery survives closing and reopening Properties');
      assert.equal(await page.evaluate(() => window.failedRestoreReads), 1);
    } finally {
      await page.evaluate(() => window.detachFault());
    }
    await page.locator('#file-input-open').setInputFiles(resolve(dir, 'five-four.ifcx'));
    await page.waitForFunction(() => {
      const s = window.productStore.getState();
      return !s.loading && s.models.size === 1 && s.ifcDataStore?.productPaths?.size > 0;
    });
    await select('A');
    await see('SPL80-05');
    assert.ok(await panel.getByText('Undo edit').isDisabled());
    const copy = page.waitForEvent('download');
    await recovery.click();
    const previous = await copy;
    assert.equal(previous.suggestedFilename(), 'silencers-recovery-1.ifcx');
    assert.ok(readFileSync(await previous.path()).equals(readFileSync(resolve(dir, 'five-four.ifcx'))));
    await page.getByText('Discard copy 1', { exact: true }).click();
    await recovery.waitFor({ state: 'hidden' });
    console.log('PASS double fault, reopen, recovery download and discard');
    // A different document wins during reset, even with identical occurrence paths.
    await count.fill('6');
    await see('SPL80-06');
    await page.evaluate(
      async (source) => {
        const api = await import('/src/services/coordination-loader.ts');
        const real = api.coordinationComposition();
        window.detachFault = api.attachCoordinationComposition({
          ...real,
          addIfcxOverlays: async (_, options) => {
            options.beforePrimaryReset();
            await real.loadFederatedIfcx([new File([source], 'replacement.ifcx')]);
            return 'failed';
          },
        });
      },
      readFileSync(resolve(dir, 'silencers.ifcx'), 'utf8'),
    );
    await panel.getByText('Apply', { exact: true }).click();
    await recovery.waitFor();
    await page.evaluate(() => window.detachFault());
    await select('A');
    await see('Default');
    await see('SPL80-04');
    assert.ok(await panel.getByText('Undo edit').isDisabled());
    console.log('PASS foreign replacement survived interrupted edit');
    await count.fill('5');
    await see('SPL80-05');
    await page.evaluate(async () => {
      const api = await import('/src/services/coordination-loader.ts');
      const real = api.coordinationComposition();
      window.partial = window.productStore.getState().models;
      window.detachFault = api.attachCoordinationComposition({
        ...real,
        addIfcxOverlays: (_, options) => {
          options.beforePrimaryReset();
          window.productStore.setState({ ifcDataStore: null, selectedEntityId: null });
          throw new Error('Partial reset');
        },
      });
    });
    await panel.getByText('Apply', { exact: true }).click();
    await recovery.nth(1).waitFor();
    assert.equal(await recovery.count(), 2);
    for (const [index, name] of ['five-four', 'silencers'].entries()) {
      const saved = page.waitForEvent('download');
      await recovery.nth(index).click();
      assert.ok(readFileSync(await (await saved).path()).equals(readFileSync(resolve(dir, name + '.ifcx'))));
    }
    assert.ok(await page.evaluate(() => window.productStore.getState().models === window.partial));
    await page.evaluate(() => window.detachFault());
    console.log('PASS partial reset retained recovery without replacing remaining model');
  } catch (e) {
    console.log('state', await state());
    throw e;
  }
} finally {
  await browser?.close();
  await server.close();
}
