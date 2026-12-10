/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import type { UnboundedPickSectionExemptReport } from './unbounded-pick-section-exempt.gpu.js';
import { DEVICE_LOST_SIGNAL, skipForGpuDeviceLoss, watchGpuDeviceLoss } from './gpu-device-loss.js';
import { startViewerDevServer } from './viewer-dev-server.js';

test('#13178 UNBOUNDED_PICK_INSTANCED_WGSL clips instanced pick and honors sectionExcludedIds on WebGPU', async ({ page }, info) => {
  const gpu = await watchGpuDeviceLoss(page);
  const server = await startViewerDevServer('unbounded-pick-section-exempt');
  try {
    await page.goto(new URL('/oauth/autodesk/callback', server.url).href);
    const moduleUrl = `/@fs/${fileURLToPath(new URL('./unbounded-pick-section-exempt.gpu.ts', import.meta.url))}`;
    const report = await gpu.requireLiveGpu('unbounded instanced pick section exemption', async () => {
      try {
        return await page.evaluate(async (url) => {
          const mod: { runUnboundedPickSectionExemptWitness(): Promise<UnboundedPickSectionExemptReport> } = await import(url);
          return mod.runUnboundedPickSectionExemptWitness();
        }, moduleUrl);
      } catch (error) {
        if (DEVICE_LOST_SIGNAL.test(String(error))) {
          skipForGpuDeviceLoss('unbounded instanced pick section exemption', String(error).slice(0, 300));
        }
        throw error;
      }
    });
    await info.attach('unbounded-pick-section-exempt-report', {
      body: JSON.stringify(report, null, 2),
      contentType: 'application/json',
    });
    expect(report.errors).toEqual([]);
    expect(report.clippedHit).toBeNull();
    expect(report.exemptHit).toBe(0x8000_0000);
  } finally {
    await server.close();
  }
});
