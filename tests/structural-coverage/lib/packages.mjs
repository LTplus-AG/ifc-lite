/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The product code the probes call, imported from each package's built
 * `dist/`, after a Turbo build brings it up to date. A failed build is a harness
 * error, never a probe result: an unbuilt checkout must not read as "the
 * product cannot do it".
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { boundedSpawnSync } from '../../../scripts/lib/bounded-process.mjs';

const PACKAGES = ['parser', 'mutations', 'create', 'export', 'geometry'];
const BUILD = ['turbo', 'build', '--filter=@ifc-lite/parser...', '--filter=@ifc-lite/create...', '--filter=@ifc-lite/export...', '--filter=@ifc-lite/viewer^...'];

/**
 * `STRUCTURAL_COVERAGE_PREBUILT=1` skips the Turbo build and scores the dist/
 * already on disk. Only for CI's `build-checks` job, whose dist/ is the
 * `build-output` artifact `build` produced for this same commit in this same
 * run; there the build would only reproduce it, from scratch, with no Turbo
 * cache on the runner. Anywhere else, leave it unset.
 */
export const PREBUILT_ENV = 'STRUCTURAL_COVERAGE_PREBUILT';

/** Whether this run scores the dist/ on disk instead of building it (see PREBUILT_ENV). */
export const usePrebuilt = (env = process.env) => env[PREBUILT_ENV] === '1';

export async function loadPackages(root, env = process.env) {
  const prebuilt = usePrebuilt(env);
  if (!prebuilt) {
    // Let turbo validate source/dependency hashes and rebuild or restore current
    // output. Merely finding dist/ can silently score an earlier checkout. The
    // wasm runtime is the exception: build-wasm.sh keeps the pkg/ on disk when
    // wasm-pack is absent, so a Rust edit needs a wasm toolchain to be scored.
    const build = boundedSpawnSync('pnpm', BUILD, {
      cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 20 * 60 * 1000,
    });
    if (build.status !== 0 || build.error) {
      throw new Error(`structural coverage package build failed${build.error ? ` (${build.error.message})` : ''}:\n${build.stdout ?? ''}\n${build.stderr ?? ''}`);
    }
  }
  const missing = PACKAGES.filter((p) => !existsSync(join(root, `packages/${p}/dist/index.js`)));
  if (missing.length) {
    const source = prebuilt ? `${PREBUILT_ENV}=1 found` : `pnpm ${BUILD.join(' ')} produced`;
    throw new Error(`${source} no dist/index.js for ${missing.map((p) => `@ifc-lite/${p}`).join(', ')}`);
  }
  const load = (p) => import(pathToFileURL(join(root, `packages/${p}/dist/index.js`)).href);
  const [parser, mutations, create, exporter, geometry] = await Promise.all(PACKAGES.map(load));
  // The glyph builder is a subpath of its own, kept off the parser index so it loads lazily in the viewer.
  const structuralGlyphs = await import(pathToFileURL(join(root, 'packages/parser/dist/structural-glyphs.js')).href);
  return { parser, mutations, create, exporter, geometry, structuralGlyphs };
}

/** Memoise `make()` in the run's cache under `key`. */
export function cached(ctx, key, make) {
  if (!ctx.cache.has(key)) ctx.cache.set(key, make());
  return ctx.cache.get(key);
}

/** The parsed store of one corpus file, parsed once per run and shared by the probes. */
export const storeOf = (ctx, file) => cached(ctx, `store:${file.path}`, () => parseStore(ctx.pkgs, file.bytes));

/** `extractStructuralOnDemand` of one corpus file, extracted once per run and shared by the probes. */
export const structuralDataOf = (ctx, file) => cached(ctx, `structural:${file.path}`, async () => ctx.pkgs.parser.extractStructuralOnDemand(await storeOf(ctx, file)));

/** Parse STEP bytes or text into an IfcDataStore, the way the product tests do. */
export async function parseStore(pkgs, input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return new pkgs.parser.IfcParser().parseColumnar(buffer, { disableWorkerScan: true });
}
