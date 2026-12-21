/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readDepthConventionRenderer } from '../depth-patch.mjs';

export const upstreamWebGPUDeviceHash = '980bfcb97ac68e21f4e2392a5618acd84a1b947e84c4296679f1bc24a44cdf4f';

// Research only: reuse the upstream sorter, buffers, shaders and draw loop.
// Fail closed above the experiment's budget; never silently approximate order.
export function exactRunsPlugin(exact) {
  return { name: 'bounded-exact-source-runs-8564', enforce: 'pre', async load(id) {
    const filePath = id.split('?', 1)[0];
    if (filePath.replaceAll('\\', '/').endsWith('/core/dist/webgpu/adapter/webgpu-device.js')) {
      const original = await readFile(filePath, 'utf8');
      if (createHash('sha256').update(original).digest('hex') !== upstreamWebGPUDeviceHash) throw new Error('Unqualified WebGPU device');
      // v10.0.6 natively supports `ownsHandle: false` on WebGPUDevice.
      return { code: original, map: null };
    }
    if (!filePath.replaceAll('\\', '/').endsWith('/engine/dist/splats/splat-renderer.js')) return;
    let code = await readDepthConventionRenderer(filePath);
    // Upstream Model syncs attachment formats but not sample count. Reuse its
    // parameter path; no Gaussian shader change or new rasterizer is involved.
    code = code.replace("return this.device.type === 'webgpu'\n            ? this.drawWebGPUStorageRuns(renderPass)",
      "this.model.setParameters({...this.model.parameters, sampleCount: renderPass.framebuffer.colorAttachments[0].texture.props.samples});\n        return this.device.type === 'webgpu'\n            ? this.drawWebGPUStorageRuns(renderPass)");
    if (exact) {
      code = code.replace('const MAX_EXACT_SPLAT_DRAW_RUNS = 64;', 'const MAX_EXACT_SPLAT_DRAW_RUNS = 128;');
      // Reject before rebuildDrawRuns detaches the old buffers. An exhausted
      // update must leave them reachable by destroy(), including on scene edits.
      code = code.replace('rebuildDrawRuns() {', `rebuildDrawRuns() {
        let contractRuns = 0, contractPreviousBatch = -1;
        for (const reference of this.sortedReferences) {
          if (reference.batchIndex !== contractPreviousBatch) {
            contractPreviousBatch = reference.batchIndex;
            if (++contractRuns > 128) throw new Error('Exact source-run budget exceeded (128)');
          }
        }`);
    }
    return { code, map: null };
  } };
}
