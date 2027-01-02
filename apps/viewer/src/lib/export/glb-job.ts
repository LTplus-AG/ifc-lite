/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { GeometryProcessor } from '@ifc-lite/geometry';

export type GlbProcessor = Pick<GeometryProcessor, 'init' | 'exportGlbFromMeshes' | 'dispose'>
  & Partial<Pick<GeometryProcessor, 'ensureExtras'>>;

export type GlbJob =
  | { type: 'source'; args: Parameters<GeometryProcessor['exportGlb']>; unavailable: string }
  | { type: 'meshes'; args: Parameters<GeometryProcessor['exportGlbFromMeshes']> };

export type GlbResponse =
  | { type: 'complete'; bytes: Uint8Array }
  | { type: 'error'; error: unknown; verdict: boolean };

/** Both threads use the same two writers. Only the page checks the agent's state. */
export async function runGlbJob(
  job: GlbJob,
  options: { checkpoint?: () => void; onReady?: () => void; createProcessor?: () => GlbProcessor },
): Promise<Uint8Array> {
  async function write<P extends GlbProcessor>(gp: P, assemble: (processor: P) => Uint8Array | null) {
    await gp.init();
    options.checkpoint?.();
    await gp.ensureExtras?.();
    options.checkpoint?.();
    options.onReady?.();
    const bytes = assemble(gp);
    if (!bytes) throw new Error(job.type === 'source' ? job.unavailable : 'GLB assembly returned no data');
    return bytes;
  }
  if (job.type === 'source') {
    const gp = new GeometryProcessor();
    try { return await write(gp, processor => processor.exportGlb(...job.args)); } finally { gp.dispose(); }
  }
  const create = options.createProcessor ?? ((): GlbProcessor => new GeometryProcessor());
  const gp = create();
  try { return await write(gp, processor => processor.exportGlbFromMeshes(...job.args)); } finally { gp.dispose(); }
}
