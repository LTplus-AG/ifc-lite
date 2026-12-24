/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fetches the engine for the live demo from npm: tsx scripts/engine.mjs [VERSION], into public/wasm.
 *
 * First the version of this commit. Between a version change on `main` and its release npm does not have it, so then the
 * last published one. Each is tried on the demo's first file before it is taken, with the demo's own code. The build
 * stops only if neither works.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tarballNameFromPackOutput } from '../../../scripts/lib/npm-pack-output.mjs';
import { wasmRuntimeAssets } from '../../../scripts/lib/wasm-runtime-assets.mjs';
import { measure } from '../src/ui/measure.ts';

const landing = fileURLToPath(new URL('..', import.meta.url));
const target = join(landing, 'public', 'wasm');
const ours = JSON.parse(readFileSync(join(landing, '../../packages/wasm/package.json'), 'utf8')).version;

/** Unpacks one version, runs it once and puts it in place. Returns the version npm gave. */
async function take(wanted, folder) {
  mkdirSync(folder);
  const out = execFileSync('npm', ['pack', `@ifc-lite/wasm@${wanted}`, '--json', '--pack-destination', folder], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  execFileSync('tar', ['-xzf', join(folder, tarballNameFromPackOutput(out)), '-C', folder]);
  const { version } = JSON.parse(readFileSync(join(folder, 'package', 'package.json'), 'utf8'));
  const from = join(folder, 'package', 'pkg');
  const assets = wasmRuntimeAssets(from);

  const engine = await import(pathToFileURL(join(from, 'ifc-lite.js')).href);
  await engine.default({ module_or_path: readFileSync(join(from, 'ifc-lite_bg.wasm')) });
  const { entities, triangles } = measure(new engine.IfcAPI(), readFileSync(join(landing, 'samples', 'hello-wall.ifc')), 'hello-wall.ifc');
  if (!entities || !triangles) throw new Error(`it read ${entities} entities and ${triangles} triangles from hello-wall.ifc`);

  // Whole or not at all.
  const part = `${target}.part`;
  rmSync(part, { recursive: true, force: true });
  for (const name of assets) {
    mkdirSync(dirname(join(part, name)), { recursive: true });
    cpSync(join(from, name), join(part, name));
  }
  rmSync(target, { recursive: true, force: true });
  renameSync(part, target);
  return version;
}

const work = mkdtempSync(join(tmpdir(), 'landing-engine-'));
try {
  const failed = [];
  let taken;
  for (const wanted of process.argv[2] ? [process.argv[2]] : [ours, 'latest']) {
    try {
      taken = await take(wanted, join(work, String(failed.length)));
      break;
    } catch (error) {
      const reason = String(error.stderr || error.message).trim().split('\n').slice(0, 3).join(' ');
      failed.push(`@ifc-lite/wasm@${wanted}: ${reason}`);
      console.warn(`[engine] not usable, ${failed.at(-1)}`);
    }
  }
  if (!taken) throw new Error(`No engine for the live demo.\n  ${failed.join('\n  ')}`);
  console.log(taken === ours ? `[engine] took @ifc-lite/wasm ${taken}, the version of this commit` : `[engine] took @ifc-lite/wasm ${taken}, because this commit says ${ours}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
