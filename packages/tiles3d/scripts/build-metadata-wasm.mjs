/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Optional small context runtime. JS/types remain available to wasm-free consumers. */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { withLicenseHeader } from '../../../scripts/lib/license-header.mjs';
import { contextSourcesHash, writeContextRecord } from '../../../scripts/lib/wasm-build-inputs.mjs';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const probe = spawnSync('wasm-pack', ['--version'], { stdio: 'ignore' });
if (probe.error?.code === 'ENOENT') {
  // The same switch scripts/build-wasm.sh reads: this build may not skip.
  if (process.env.IFC_LITE_REQUIRE_FRESH_WASM === '1') {
    console.error('[tiles3d] wasm-pack not found. This build requires fresh context metadata WASM.');
    process.exit(1);
  }
  console.log(existsSync(new URL('../src/metadata-wasm/ifc_lite_context_bg.wasm', import.meta.url))
    ? '[tiles3d] wasm-pack unavailable; using the context metadata WASM already on disk'
    : '[tiles3d] context metadata WASM not built: wasm-pack unavailable; metadata will report unsupported until the artifact is supplied');
} else {
  const sources = contextSourcesHash(root);
  const build = spawnSync('wasm-pack', ['build', 'rust/context', '--target', 'web', '--out-dir', '../../packages/tiles3d/src/metadata-wasm', '--out-name', 'ifc_lite_context', '--features', 'wasm'], { cwd: root, stdio: 'inherit' });
  if (build.status !== 0) process.exit(build.status ?? 1);
  // wasm-pack owns generated bindings; stamp the project's canonical licence deterministically.
  for (const name of ['ifc_lite_context.js', 'ifc_lite_context.d.ts', 'ifc_lite_context_bg.wasm.d.ts']) {
    const file = new URL(`../src/metadata-wasm/${name}`, import.meta.url);
    const generated = readFileSync(file, 'utf8');
    writeFileSync(file, withLicenseHeader(`packages/tiles3d/src/metadata-wasm/${name}`, generated) ?? generated);
  }
  writeFileSync(new URL('../src/metadata-wasm/.gitignore', import.meta.url), '*\n!.gitignore\n!ifc_lite_context.js\n!ifc_lite_context.d.ts\n');
  // Sources edited while it was building: nobody can say which of them the binary has.
  writeContextRecord(fileURLToPath(new URL('../src/metadata-wasm/', import.meta.url)), contextSourcesHash(root) === sources ? sources : null);
}
