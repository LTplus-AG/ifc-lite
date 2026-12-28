/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

/** Actual fresh-process worker entry; launched, never read as assertion input.
 * Keep executable path discovery separate from runtime journal byte assertions
 * (#7374). The source-text gate deliberately overtaints unknown disk reads when
 * an unrelated executable-source filename also appears in the test's literals.
 */
const PROBE_SOURCE = resolve('src/test/bcf-publication-probe.mjs');

/**
 * Bundle the probe once for all the processes a test file starts. Started from
 * source, each one compiled and loaded about 4,000 modules again: 3.5 of its
 * 3.6 seconds, and more than its limit on a busy machine (#14794).
 *
 * Built inside `node_modules`, so what stays outside the bundle still resolves:
 * packages that find their own binary beside them.
 */
export async function buildBcfPublicationProbe(): Promise<{ path: string; remove(): Promise<void> }> {
  const outdir = await mkdtemp(resolve('node_modules/.bcf-publication-probe-'));
  const remove = () => rm(outdir, { recursive: true, force: true });
  try {
    await build({
      entryPoints: { probe: PROBE_SOURCE }, outdir, outExtension: { '.js': '.mjs' },
      bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node22', logLevel: 'error',
      external: ['@ifc-lite/wasm', 'parquet-wasm', 'esbuild-wasm', 'esbuild-wasm/*'],
      // CommonJS dependencies in the bundle ask for Node's own modules through `require`.
      banner: { js: "import { createRequire as createProbeRequire } from 'node:module'; const require = createProbeRequire(import.meta.url);" },
    });
  } catch (error) {
    await remove();
    throw error;
  }
  return { path: join(outdir, 'probe.mjs'), remove };
}
