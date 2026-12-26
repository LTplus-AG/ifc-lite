/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test, expect, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { ViewerBenchmarkPage } from '../benchmark/viewer-benchmark-page';
import { GPU_STRICT, watchGpuDeviceLoss } from './gpu-device-loss';
import { classifyViewportWitness } from './viewport-witness';
import { clickPanelAction, panelHeader } from './panel-header.helpers';
import { test as gpuBrowserTest } from './gpu-browser';

// #6921: the committed demo revision pair (SketchUp base + derived rev B)
// loaded through "Try with demo data", compared, clash-checked natively, and
// the Compare panel's impact and run-reconciliation sections driven through
// the UI. Only the store is read back; every number comes from native runs.

// Impact/reconciliation uses a tall display; #8017 below covers a normal laptop viewport.
test.use({ viewport: { width: 1440, height: 1500 } });

type StoreState = {
  models: Map<string, unknown>; loading: boolean; geometryStreamingActive: boolean;
  compareResult: { diff: { counts: Record<string, number> }; geometryUnavailable: boolean } | null; compareRunning: boolean;
  clashResult: { clashes: unknown[] } | null; clashRunning: boolean;
  openPanelInHome(panel: string): void; setClashTolerance(value: number): void;
  setCompareBaseModelId(id: string): void; setCompareHeadModelId(id: string): void;
};
const state = <T>(page: Page, read: (s: StoreState) => T) => page.evaluate((fn) => {
  const s = (globalThis as unknown as { __ifc_lite_viewer_store__: { getState(): StoreState } }).__ifc_lite_viewer_store__.getState();
  return (new Function('s', `return (${fn})(s)`))(s) as T;
}, read.toString());

gpuBrowserTest('stock viewer draws GPU tessellation and compares it with a CPU load of the same IFC (#13182)', async ({ page }) => {
  const fixture = 'tests/models/ara3d/ISSUE_034_HouseZ.ifc';
  test.skip(!existsSync(fixture), 'Run pnpm fixtures');
  const buffer = await readFile(fixture);
  await page.addInitScript(() => {
    const host = Object.assign(globalThis, { tessellatedDraws: 0, tessellationDispatches: 0 });
    if (typeof GPUDevice === 'undefined' || typeof GPURenderPassEncoder === 'undefined') return;
    const createEncoder = GPUDevice.prototype.createCommandEncoder;
    GPUDevice.prototype.createCommandEncoder = function (this: GPUDevice, descriptor?: GPUCommandEncoderDescriptor) {
      if (descriptor?.label?.startsWith('gpu-tess-')) host.tessellationDispatches++;
      return createEncoder.call(this, descriptor);
    };
    const original = GPURenderPassEncoder.prototype.setVertexBuffer;
    GPURenderPassEncoder.prototype.setVertexBuffer = function (this: GPURenderPassEncoder, ...args: Parameters<typeof original>) {
      original.apply(this, args);
      if (args[1]?.label === 'gpu-tess-vertices') host.tessellatedDraws++;
    };
  });
  await new ViewerBenchmarkPage(page).setup({ query: '?perfTrace=1&perf.gpuTessellation=1&perf.opfsCache=0&meshCache=0' });
  await page.locator('#file-input-open').setInputFiles({ name: 'HouseZ GPU.ifc', mimeType: 'application/octet-stream', buffer });
  const settled = () => page.evaluate(() => (globalThis as { __ifc_lite_scene_settled__?: () => boolean }).__ifc_lite_scene_settled__?.() ?? false);
  await expect.poll(() => state(page, (s) => s.models.size), { timeout: 120_000 }).toBe(1);
  await expect.poll(settled, { timeout: 120_000 }).toBe(true);
  // Settled does not mean the page is idle: on CI's SwiftShader the first
  // evaluate after it has blocked 6.5 s behind GPU work, then returned 8 draws.
  // A 5 s default poll timed out before that first answer arrived.
  await expect.poll(() => page.evaluate(() => (globalThis as { tessellatedDraws?: number }).tessellatedDraws ?? 0), { timeout: 120_000 }).toBeGreaterThan(0);
  const dispatches = () => page.evaluate(() => (globalThis as { tessellationDispatches?: number }).tessellationDispatches ?? 0);
  const gpuDispatches = await dispatches();
  expect(gpuDispatches).toBeGreaterThan(0);

  await page.evaluate(() => { (globalThis as { __IFC_LITE_GPU_TESSELLATION?: number }).__IFC_LITE_GPU_TESSELLATION = 0; });
  await page.locator('#file-input-add').setInputFiles({ name: 'HouseZ CPU.ifc', mimeType: 'application/octet-stream', buffer });
  await expect.poll(() => state(page, (s) => s.models.size), { timeout: 120_000 }).toBe(2);
  await expect.poll(settled, { timeout: 120_000 }).toBe(true);
  expect(await dispatches()).toBe(gpuDispatches);
  await state(page, (s) => {
    const [gpu, cpu] = [...s.models.keys()];
    if (!gpu || !cpu) throw new Error('Expected both versions of HouseZ');
    s.setCompareBaseModelId(gpu);
    s.setCompareHeadModelId(cpu);
    s.openPanelInHome('compare');
  });
  await page.getByRole('button', { name: 'Run comparison', exact: true }).click();
  await expect.poll(() => state(page, (s) => s.compareResult !== null && !s.compareRunning), { timeout: 120_000 }).toBe(true);
  const comparison = await state(page, (s) => s.compareResult);
  expect(comparison?.geometryUnavailable).toBe(false);
  expect(comparison?.diff.counts).toMatchObject({ added: 0, deleted: 0, modified: 0 });
  expect(comparison?.diff.counts.unchanged).toBeGreaterThan(0);
});

async function runClash(page: Page) {
  await state(page, s => s.openPanelInHome('clash'));
  await state(page, s => { (globalThis as unknown as { previousClash: unknown }).previousClash = s.clashResult; });
  // Re-run replays the previous request; clear first so the run uses the current tolerance.
  // Clear results lives in the Clash panel header, inline or in its More actions menu (#8802).
  if (await state(page, s => s.clashResult !== null)) await clickPanelAction(page, panelHeader(page, 'Clash detection'), 'Clear results');
  await page.getByRole('button', { name: 'Detect all clashes', exact: true }).click();
  await expect.poll(() => state(page, s => s.clashResult !== null && !s.clashRunning
    && s.clashResult !== (globalThis as unknown as { previousClash: unknown }).previousClash), { timeout: 120_000 }).toBe(true);
  await state(page, s => s.openPanelInHome('compare'));
}

/** Full page, plus the right-hand panel column alone for review. */
async function shoot(page: Page, region: ReturnType<Page['getByRole']>, path: (name: string) => string, name: string) {
  await page.screenshot({ path: path(`${name}.png`) });
  const box = await region.boundingBox();
  const viewport = page.viewportSize();
  if (box && viewport) {
    await page.screenshot({ path: path(`${name}-panel.png`),
      clip: { x: Math.max(0, box.x - 16), y: 128, width: box.width + 32, height: viewport.height - 160 } });
  }
}

test('comparison impact and run reconciliation on the demo revision pair', async ({ page }, testInfo) => {
  const viewer = new ViewerBenchmarkPage(page);
  await viewer.setup({ until: 'viewport-ready' });
  await state(page, s => s.openPanelInHome('compare'));
  await page.getByRole('button', { name: 'Try with demo data', exact: true }).click();
  await expect.poll(() => state(page, s => s.models.size === 2 && !s.loading && !s.geometryStreamingActive), { timeout: 120_000 }).toBe(true);
  await page.getByRole('button', { name: 'Run comparison', exact: true }).click();
  await expect.poll(() => state(page, s => s.compareResult !== null && !s.compareRunning), { timeout: 120_000 }).toBe(true);
  // #8040: all 16 type definitions are identical across the demo revisions;
  // Compare now includes them alongside the 19 unchanged products.
  expect(await state(page, s => s.compareResult?.diff.counts)).toEqual({ added: 1, deleted: 1, modified: 2, unchanged: 35 });
  await runClash(page);

  const sections = page.getByRole('region', { name: 'Comparison impact and reconciliation', exact: true });
  const impact = sections.getByRole('button', { name: /Impact on other analyses/ });
  await impact.click();
  await expect(impact).toHaveAttribute('aria-expanded', 'true');
  await expect(sections).toContainText('4 changed elements checked against loaded results');
  await expect(sections).toContainText(/Clashes\s*\d+ touched/);
  await expect(sections).toContainText('Joined by model and GlobalId only.');
  await shoot(page, sections, n => testInfo.outputPath(n), 'compare-impact');

  // Reconcile the one run over both revisions as base and head.
  await impact.click();
  await sections.getByRole('button', { name: 'Reconcile findings across revisions' }).click();
  await sections.getByRole('button', { name: 'Capture current run', exact: true }).click();
  await sections.getByRole('button', { name: 'Reconcile', exact: true }).click();
  const outcome = sections.getByRole('status');
  await expect(outcome).toContainText('New');
  await expect(outcome).toContainText(/pair or lack identity across revisions/);
  await shoot(page, sections, n => testInfo.outputPath(n), 'compare-reconcile');

  // A second run with a wider tolerance is refused with the named difference.
  await state(page, s => s.setClashTolerance(0.01));
  await runClash(page);
  // Switching panels remounts Compare; its sections reopen collapsed, the stored outcome survives.
  await sections.getByRole('button', { name: 'Reconcile findings across revisions' }).click();
  await expect(sections.getByRole('status')).toContainText('New');
  await sections.getByRole('button', { name: 'Capture current run', exact: true }).click();
  await sections.getByRole('button', { name: 'Reconcile', exact: true }).click();
  const refusal = sections.getByRole('alert');
  await expect(refusal).toContainText('These runs cannot be reconciled:');
  await expect(refusal).toContainText('The clash settings differ: tolerance');
  await expect(sections.getByRole('status')).toHaveCount(0);
  await shoot(page, sections, n => testInfo.outputPath(n), 'compare-reconcile-refused');
  // Both sections expanded, refusal on screen: no axe violations inside them.
  await sections.getByRole('button', { name: /Impact on other analyses/ }).click();
  const axe = await new AxeBuilder({ page }).include('section[aria-label="Comparison impact and reconciliation"]').analyze();
  expect(axe.violations.map(v => `${v.id}: ${v.nodes.length}`)).toEqual([]);

  // The assistant's comparison evidence carries both sections.
  await clickPanelAction(page, panelHeader(page, 'Compare models'), 'Discuss with AI');
  const assistant = page.getByRole('region', { name: 'Assistant', exact: true });
  await assistant.getByText('Evidence details', { exact: true }).click();
  await assistant.getByText('Inspect evidence sent to the model', { exact: true }).click();
  await expect(assistant.locator('pre')).toContainText('"section":"impact"');
  await expect(assistant.locator('pre')).toContainText('"code":"settingsDiffer"');
  await shoot(page, assistant, n => testInfo.outputPath(n), 'compare-assistant-evidence');
});

// Keep ANGLE presentation on the same Vulkan backend as the CI WebGPU
// adapter. Mixed GL/Vulkan presentation can invalidate swapchain images on
// Linux; retain every other launch option from the selected project.
// macOS has no Vulkan: the flag there leaves the canvas without a valid
// texture and Chrome then drops the device, so keep the project's backend.
const comparisonGpuTest = test.extend({
  launchOptions: async ({ launchOptions }, use) => {
    if (process.platform === 'darwin') return use(launchOptions);
    const args = (launchOptions.args ?? []).filter(arg => !arg.startsWith('--use-angle='));
    await use({ ...launchOptions, args: [...args, '--use-angle=vulkan'] });
  },
});

// #8017: real demo comparison, normal laptop height. The old results-only
// scroller collapsed after setup/source/export chrome consumed the column.
comparisonGpuTest('comparison categories isolate results and remain reachable on a short panel (#8017)', async ({ page }, testInfo) => {
  const gpu = await watchGpuDeviceLoss(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  const viewer = new ViewerBenchmarkPage(page);
  await viewer.setup({ until: 'viewport-ready' });
  await state(page, s => s.openPanelInHome('compare'));
  await page.getByRole('button', { name: 'Try with demo data', exact: true }).click();
  await expect.poll(() => state(page, s => s.models.size === 2 && !s.loading && !s.geometryStreamingActive), { timeout: 120_000 }).toBe(true);
  await page.getByRole('button', { name: 'Run comparison', exact: true }).click();
  await expect.poll(() => state(page, s => !!s.compareResult && !s.compareRunning), { timeout: 120_000 }).toBe(true);
  const results = page.locator('[data-tour="compare-results"]');
  const before = await page.evaluate(() => [...(globalThis as unknown as {
    __ifc_lite_viewer_store__: { getState(): { hiddenEntities: Set<number> } }
  }).__ifc_lite_viewer_store__.getState().hiddenEntities].sort((a, b) => a - b));
  // Observe the real camera actuator; await its animation before capturing
  // the viewport, so screenshots demonstrate the isolated geometry as well.
  await page.evaluate(() => {
    const realm = globalThis as unknown as {
      __compareFrameCount: number; __compareFrameReady?: Promise<boolean> | boolean;
      __ifc_lite_viewer_store__: { getState(): { cameraCallbacks: { frameSelection?: (duration?: number) => Promise<boolean> | boolean } } };
    };
    realm.__compareFrameCount = 0;
    const callbacks = realm.__ifc_lite_viewer_store__.getState().cameraCallbacks;
    const frame = callbacks.frameSelection;
    callbacks.frameSelection = (duration) => {
      realm.__compareFrameCount++;
      return realm.__compareFrameReady = frame?.(duration) ?? false;
    };
  });
  let frames = 0;
  for (const [label, diffState] of [['Added', 'added'], ['Deleted', 'deleted'], ['Changed', 'modified']] as const) {
    const badge = page.getByRole('button', { name: label, exact: true });
    await badge.click();
    await expect(badge).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { __compareFrameCount: number }).__compareFrameCount)).toBe(++frames);
    expect(await page.evaluate(() => (globalThis as unknown as { __compareFrameReady: Promise<boolean> }).__compareFrameReady)).toBe(true);
    const visibility = await page.evaluate((category) => {
      const s = (globalThis as unknown as { __ifc_lite_viewer_store__: { getState(): {
        hiddenEntities: Set<number>; compareResult: { diff: { entries: Array<{
          state: string; base?: { ref: { globalId: number } }; head?: { ref: { globalId: number } };
        }> } };
      } } }).__ifc_lite_viewer_store__.getState();
      return s.compareResult.diff.entries.filter(e => e.state !== category).every(e =>
        [e.base, e.head].every(f => !f || s.hiddenEntities.has(f.ref.globalId)));
    }, diffState);
    expect(visibility).toBe(true);
    await results.scrollIntoViewIfNeeded();
    await expect(results).toContainText(label);
    expect(await results.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThan(26);
    // Read the production color attachment as well: headless Chromium can
    // omit a WebGPU canvas from compositor screenshots even when it renders.
    const frame = await page.evaluate(async () => {
      const host = globalThis as unknown as { __ifc_lite_capture_color_frame__: () => Promise<string | null> };
      const png = await host.__ifc_lite_capture_color_frame__();
      if (!png) return null;
      const bitmap = await createImageBitmap(await (await fetch(png)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      const bytes = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      let colored = 0;
      for (let i = 0; i < bytes.length; i += 4) {
        if (Math.max(bytes[i], bytes[i + 1], bytes[i + 2]) - Math.min(bytes[i], bytes[i + 1], bytes[i + 2]) > 30) colored++;
      }
      bitmap.close();
      return { png, colored };
    });
    if (frame) {
      expect(frame.colored).toBeGreaterThan(20);
      const gpuPath = testInfo.outputPath(`compare-8017-${diffState}-gpu.png`);
      await writeFile(gpuPath, Buffer.from(frame.png.split(',')[1], 'base64'));
      await testInfo.attach(`compare-8017-${diffState}-gpu.png`, { path: gpuPath, contentType: 'image/png' });
    } else {
      // #8017: retain every UI assertion after a hosted GPU loss. A missing
      // readback without loss evidence, or on a strict run, must still fail.
      const witness = classifyViewportWitness({ frame: null, lossEvidence: await gpu.lost(), strict: GPU_STRICT });
      testInfo.annotations.push({ type: `viewport-witness:${diffState}`, description: witness.summary });
      expect(witness.status, witness.summary).toBe('not-established');
    }
    await page.screenshot({ path: testInfo.outputPath(`compare-8017-${diffState}.png`) });
    await badge.click();
    await expect(badge).toHaveAttribute('aria-pressed', 'false');
  }
  await page.getByLabel('Change kind', { exact: true }).selectOption('data');
  await expect(page.getByRole('button', { name: 'Changed', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Show all results', exact: true }).click();
  const after = await page.evaluate(() => [...(globalThis as unknown as {
    __ifc_lite_viewer_store__: { getState(): { hiddenEntities: Set<number> } }
  }).__ifc_lite_viewer_store__.getState().hiddenEntities].sort((a, b) => a - b));
  expect(after).toEqual(before);
  const scroll = page.locator('[data-compare-scroll]');
  expect(await scroll.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
});
