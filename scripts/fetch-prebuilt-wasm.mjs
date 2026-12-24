/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Download prebuilt @ifc-lite/wasm from npm when Rust/wasm-pack is unavailable.
 * Useful for Windows dev setups without WSL or a Rust toolchain.
 *
 * Also installs the tiles3d context WASM from `@ifc-lite/tiles3d`, and exits
 * non-zero when either engine cannot be supplied.
 *
 * Usage: node scripts/fetch-prebuilt-wasm.mjs [--force]
 *
 * The runtime (JS glue, its static private helpers and WASM) is checked against the
 * COMMITTED ifc-lite.d.ts both when it is fetched and when one is already
 * installed. `--force` re-fetches even if a runtime is installed; the existing
 * runtime is replaced only if the fetched one passes the check.
 */

import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tarballNameFromPackOutput } from './lib/npm-pack-output.mjs';
import { installPrebuiltContextWasm, matchesRelease, warnUnlessRelease } from './lib/prebuilt-context-wasm.mjs';
import { readInputList } from './lib/wasm-build-inputs.mjs';
import { compareWasmExports } from './lib/wasm-export-parity.mjs';
import { assertWasmRuntimeDestinations, wasmRuntimeAssets } from './lib/wasm-runtime-assets.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');

const wasmPkgJson = JSON.parse(
  readFileSync(join(rootDir, 'packages/wasm/package.json'), 'utf8'),
);
const version = wasmPkgJson.version;
const tarball = `@ifc-lite/wasm@${version}`;

const wasmOut = join(rootDir, 'packages/wasm/pkg');
const wasmFile = join(wasmOut, 'ifc-lite_bg.wasm');
const installedJs = join(wasmOut, 'ifc-lite.js');

const force = process.argv.includes('--force');
const committedDts = join(wasmOut, 'ifc-lite.d.ts');
// Independent payloads (diff, rhino, geoparquet) beside the engine, each declared by its
// package export and installed only when this checkout's package declares it.
const payloads = [
  { exportKey: './extras', dir: 'pkg-extras', stem: 'ifc-lite-extras', requiredWhenStitched: true },
  { exportKey: './diff', dir: 'pkg-diff', stem: 'ifc-lite-diff' },
  { exportKey: './rhino', dir: 'pkg-rhino', stem: 'ifc-lite-rhino' },
  { exportKey: './geoparquet', dir: 'pkg-geoparquet', stem: 'ifc-lite-geoparquet' },
  { exportKey: './ifcx-param', dir: 'pkg-ifcx-param', stem: 'ifc-lite-ifcx-param' },
  { exportKey: './semantic', dir: 'pkg-semantic', stem: 'ifc-lite-semantic' },
  { exportKey: './render-optics', dir: 'pkg-render-optics', stem: 'ifc-lite-render-optics' },
  { exportKey: './solar', dir: 'pkg-solar', stem: 'ifc-lite-solar' },
].filter((payload) => Boolean(wasmPkgJson.exports?.[payload.exportKey])).map((payload) => {
  const output = `packages/wasm/${payload.dir}`;
  return { ...payload, out: join(rootDir, output), destination: { stem: payload.stem, output } };
});
// Stitched core delegates extras exports to `../pkg-extras/ifc-lite-extras.js`,
// so `./extras` is required whenever the core JS is stitched (never optional).
const isStitchedCoreJs = (js) =>
  /\bexport\s+function\s+initExtras\b/.test(js) || js.includes('../pkg-extras/ifc-lite-extras.js');
// Left in a payload's directory when this version's tarball did not publish
// it, so the early exit below does not re-fetch on every run until it does.
// Only while the payload is still absent and not required by stitched core.
const UNPUBLISHED = '.unpublished';
const resolveInstalledPayloads = () => {
  const installedCoreStitched = isStitchedCoreJs(readFileSync(installedJs, 'utf8'));
  const skippedAtThisVersion = (p) => !(p.requiredWhenStitched && installedCoreStitched)
    && !existsSync(join(p.out, `${p.stem}_bg.wasm`))
    && !existsSync(join(p.out, `${p.stem}.js`))
    && existsSync(join(p.out, UNPUBLISHED))
    && readFileSync(join(p.out, UNPUBLISHED), 'utf8').trim() === version;
  return payloads.filter((p) => !skippedAtThisVersion(p));
};
const runtimeFilePresent = (path) => {
  const info = statSync(path, { throwIfNoEntry: false });
  return info?.isFile() && info.size > 0;
};
const installedPayloads = !force && runtimeFilePresent(wasmFile) && runtimeFilePresent(installedJs)
  ? resolveInstalledPayloads()
  : null;

if (installedPayloads?.every((p) =>
  runtimeFilePresent(join(p.out, `${p.stem}_bg.wasm`)) && runtimeFilePresent(join(p.out, `${p.stem}.js`)))) {
  // An installed runtime may have been fetched before this check existed, or
  // by an older checkout, or built before the Rust sources moved on. Check it
  // like a fresh fetch, but never delete it: its origin is unknown and it may
  // be a source build.
  const parity = parityAgainstCommittedDts(readFileSync(installedJs, 'utf8'));
  if (parity.missing.length > 0) {
    console.error(
      `\nThe installed WASM runtime in ${wasmOut} is behind this checkout (${checkoutCommit()}).\n` +
        listMissing(parity.missing) +
        `\n\nThe installed runtime was left untouched. Either build from source with a Rust toolchain ` +
        `(pnpm build:wasm), or re-fetch ${tarball} with: node scripts/fetch-prebuilt-wasm.mjs --force ` +
        `(replaces the installed runtime only if the published one passes this check; ` +
        `the published package may itself be behind).`,
    );
    process.exit(1);
  }
  let complete = true;
  try {
    const assets = wasmRuntimeAssets(wasmOut);
    assertWasmRuntimeDestinations(rootDir, assets);
    for (const payload of installedPayloads) {
      const installed = checkedPayloadRuntime(payload, payload.out);
      assertWasmRuntimeDestinations(rootDir, installed.assets, payload.destination);
    }
  } catch (error) {
    if (error.cause?.code !== 'ENOENT') {
      console.error(`\nThe installed WASM runtime is incomplete: ${error.message}\n` +
        'The installed runtime was left untouched. Rebuild or re-fetch with --force.');
      process.exit(1);
    }
    complete = false;
    console.warn(`The installed WASM runtime is incomplete: ${error.message}. Fetching a complete runtime.`);
  }
  if (complete) {
    for (const payload of installedPayloads) writeFileSync(join(payload.out, '.npmignore'), '\n');
    writeFileSync(join(wasmOut, '.npmignore'), '\n');
    warnExtra(parity.extra);
    console.log(`Prebuilt WASM already present at ${wasmFile}`);
    installContextOrExit();
    process.exit(0);
  }
}

console.log(`Fetching ${tarball} from npm…`);
const tgzName = tarballNameFromPackOutput(
  execSync(`npm pack ${tarball} --json`, { cwd: rootDir, encoding: 'utf8' }),
);

const EXTRACT_DIR_NAME = '.wasm-fetch-tmp';
const extractDir = join(rootDir, EXTRACT_DIR_NAME);
rmSync(extractDir, { recursive: true, force: true });
mkdirSync(extractDir, { recursive: true });

// Relative paths, not absolute ones. GNU tar — what Git for Windows ships and
// what is first on PATH there — reads a leading `C:` as a REMOTE HOST and
// fails with "Cannot connect to C: resolve failed" before it opens anything.
// `--force-local` would fix that for GNU tar and break Windows' own bsdtar,
// which does not know the flag; running from `rootDir` with relative paths
// works for both and needs no branch on which tar is installed.
execSync(`tar -xzf ${JSON.stringify(tgzName)} -C ${JSON.stringify(EXTRACT_DIR_NAME)}`, {
  cwd: rootDir,
  stdio: 'inherit',
});

const pkgDir = join(extractDir, 'package/pkg');

// Install only the runtime. `pkg/ifc-lite.d.ts` is COMMITTED and tracks this
// checkout's Rust crate; the published copy describes the last publish, so
// overwriting it dirties the tree and breaks the typecheck of anything built
// against newer bindings. The published .d.ts is used for nothing here.
//
// The published runtime can predate this checkout (main merges Rust changes
// between publishes). A symbol the committed .d.ts declares and the fetched
// .js lacks type-checks, then fails in a bundler far from here, so name it
// BEFORE installing anything: a stale bundle is never left behind for the
// "already present" early exit to accept, and under --force the previously
// installed runtime survives a failed fetch.

// The optional geometry-core engine ships in tarballs built with BUILD_CORE=1.
const fetchedCore = join(extractDir, 'package/pkg-core');
const geometryCoreOutput = 'packages/wasm/pkg-core';
let fetchedParity, runtimeFiles, geometryCoreAssets;
const fetchedPayloads = [];
const unpublished = [];
try {
  runtimeFiles = wasmRuntimeAssets(pkgDir);
  if (existsSync(join(fetchedCore, 'ifc-lite_bg.wasm'))) {
    geometryCoreAssets = wasmRuntimeAssets(fetchedCore);
  }
  const coreJs = readFileSync(join(pkgDir, 'ifc-lite.js'), 'utf8');
  fetchedParity = parityAgainstCommittedDts(coreJs);
  const stitched = isStitchedCoreJs(coreJs);
  // A payload this checkout declares but the published package does not (one
  // added since the last publish) cannot come from npm: skip it, say so, and
  // install the rest rather than nothing. A tarball without a manifest or an
  // `exports` map counts as publishing everything, so the checks below still
  // name what is missing.
  const publishedManifest = join(extractDir, 'package/package.json');
  const publishedExports = existsSync(publishedManifest)
    ? JSON.parse(readFileSync(publishedManifest, 'utf8')).exports ?? null
    : null;
  for (const payload of payloads) {
    if (publishedExports && !publishedExports[payload.exportKey] && !(payload.requiredWhenStitched && stitched)) {
      unpublished.push(payload);
      console.warn(`Warning: ${tarball} does not publish ${payload.exportKey} yet; ${payload.dir} is not installed. ` +
        'Using it, or bundling a package that imports it (@ifc-lite/geometry, the viewer), needs a source build: pnpm build:wasm.');
      continue;
    }
    const source = join(extractDir, 'package', payload.dir);
    fetchedPayloads.push({ payload, source, ...checkedPayloadRuntime(payload, source) });
  }
} catch (error) {
  rmSync(extractDir, { recursive: true, force: true });
  rmSync(join(rootDir, tgzName), { force: true });
  console.error(`\nThe published ${tarball} has an incomplete runtime: ${error.message}\n` +
    'Nothing was installed; the existing runtime and committed types were left untouched.');
  process.exit(1);
}
if (fetchedParity.missing.length > 0) {
  rmSync(extractDir, { recursive: true, force: true });
  rmSync(join(rootDir, tgzName), { force: true });
  console.error(
    `\nThe published ${tarball} is behind this checkout (${checkoutCommit()}).\n` +
      listMissing(fetchedParity.missing) +
      `\n\nNothing was installed. Either build from source with a Rust toolchain ` +
      `(pnpm build:wasm), or wait for a publish that includes these exports.`,
  );
  process.exit(1);
}

try {
  assertWasmRuntimeDestinations(rootDir, runtimeFiles);
  if (geometryCoreAssets) {
    assertWasmRuntimeDestinations(rootDir, geometryCoreAssets, { output: geometryCoreOutput });
  }
  for (const fetched of fetchedPayloads) {
    assertWasmRuntimeDestinations(rootDir, fetched.assets, fetched.payload.destination);
  }
} catch (error) {
  rmSync(extractDir, { recursive: true, force: true });
  rmSync(join(rootDir, tgzName), { force: true });
  console.error(`\nCannot install the WASM runtime: ${error.message}\n` +
    'Nothing was installed; the existing runtime and committed types were left untouched.');
  process.exit(1);
}

mkdirSync(wasmOut, { recursive: true });
for (const name of runtimeFiles) {
  mkdirSync(dirname(join(wasmOut, name)), { recursive: true });
  copyFileSync(join(pkgDir, name), join(wasmOut, name));
}

if (geometryCoreAssets) {
  const coreOut = join(rootDir, geometryCoreOutput);
  for (const name of geometryCoreAssets) {
    mkdirSync(dirname(join(coreOut, name)), { recursive: true });
    copyFileSync(join(fetchedCore, name), join(coreOut, name));
  }
  writeFileSync(join(coreOut, '.npmignore'), '\n');
}

for (const { payload, source, assets } of fetchedPayloads) {
  for (const name of assets) {
    mkdirSync(dirname(join(payload.out, name)), { recursive: true });
    copyFileSync(join(source, name), join(payload.out, name));
  }
  writeFileSync(join(payload.out, '.npmignore'), '\n');
}
for (const payload of unpublished) {
  mkdirSync(payload.out, { recursive: true });
  writeFileSync(join(payload.out, UNPUBLISHED), `${version}\n`);
}

// Override wasm-pack's broad pkg/.gitignore for local npm packaging. The
// package files allowlist still limits publication to generated runtime assets.
writeFileSync(join(wasmOut, '.npmignore'), '\n');
rmSync(extractDir, { recursive: true, force: true });
rmSync(join(rootDir, tgzName), { force: true });

warnExtra(fetchedParity.extra);

console.log(`Installed prebuilt WASM runtime to ${wasmOut}`);
warnEngineSources();
installContextOrExit();

/** Only after a fetch: an engine that was already there may be a source build. */
function warnEngineSources() {
  let matches = null;
  try {
    matches = matchesRelease(rootDir, tarball, readInputList(rootDir, { published: true }));
  } catch { /* An unreadable input list leaves it unknown. */ }
  warnUnlessRelease(matches, tarball, 'geometry engine');
}

function installContextOrExit() {
  try {
    console.log(installPrebuiltContextWasm(rootDir, { force }));
  } catch (error) {
    console.error(`\nThe engine runtime is installed, but the tiles3d context WASM is not: ${error.message}\n` +
      'Terrain and surrounding buildings need it. Build it from source: install wasm-pack, then pnpm --filter @ifc-lite/tiles3d build.');
    process.exit(1);
  }
}

function checkoutCommit() {
  try {
    return `commit ${execSync('git rev-parse --short HEAD', { cwd: rootDir, encoding: 'utf8' }).trim()}`;
  } catch {
    return 'this checkout, commit unknown';
  }
}

/** Exports the committed .d.ts declares vs those `js` provides; empty if there is no committed .d.ts. */
function parityAgainstCommittedDts(js) {
  if (!existsSync(committedDts)) return { missing: [], extra: [] };
  return compareWasmExports(readFileSync(committedDts, 'utf8'), js);
}

function listMissing(missing) {
  return (
    `packages/wasm/pkg/ifc-lite.d.ts declares ${missing.length} export(s) the runtime does not provide:\n` +
    missing.map((n) => `  - ${n}`).join('\n')
  );
}

function warnExtra(extra) {
  if (extra.length === 0) return;
  console.warn(
    `Warning: the runtime provides ${extra.length} export(s) this checkout's ` +
      `ifc-lite.d.ts does not declare (${extra.join(', ')}). The package is ahead of ` +
      `${checkoutCommit()}; harmless unless this checkout is stale.`,
  );
}

/** An independent payload has the same static-closure and committed-type contract. */
function checkedPayloadRuntime({ dir, stem, out }, directory) {
  const assets = wasmRuntimeAssets(directory, { stem });
  const dts = join(out, `${stem}.d.ts`);
  const parity = compareWasmExports(readFileSync(dts, 'utf8'),
    readFileSync(join(directory, `${stem}.js`), 'utf8'));
  if (parity.missing.length) throw new Error(
    `${dir} runtime is behind this checkout; missing exports: ${parity.missing.join(', ')}. Rebuild with pnpm build:wasm.`);
  return { assets };
}
