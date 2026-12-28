/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const scripts = dirname(fileURLToPath(import.meta.url));

test('#12992 a normal prebuilt fetch repairs missing extras glue', async (t) => {
  const root = mkdtempSync(join(scripts, '.fetch-prebuilt-test-'));
  let registry;
  t.after(async () => {
    try {
      if (registry?.listening) await new Promise((resolve) => registry.close(resolve));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  const write = (path, data) => {
    const destination = join(root, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, data);
  };

  const packageName = '@ifc-lite/wasm';
  const version = '0.0.0-test';
  const manifest = {
    name: packageName,
    version,
    exports: { '.': './pkg/ifc-lite.js', './extras': './pkg-extras/ifc-lite-extras.js' },
  };
  const core = 'pkg/ifc-lite';
  const extras = 'pkg-extras/ifc-lite-extras';
  const coreJs = "export function initExtras() { return import('../pkg-extras/ifc-lite-extras.js'); }\n";
  const extrasJs = "import { enabled } from './snippets/example.js';\nexport function example() { return enabled; }\n";
  const snippet = 'pkg-extras/snippets/example.js';
  const snippetJs = 'export const enabled = true;\n';
  const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  write('packages/wasm/package.json', JSON.stringify(manifest));
  // The context engine is already there; its own install is covered in prebuilt-context-wasm.test.mjs.
  write('packages/tiles3d/package.json', JSON.stringify({ name: '@ifc-lite/tiles3d', version }));
  write('packages/tiles3d/src/metadata-wasm/ifc_lite_context_bg.wasm', wasm);
  write('packages/tiles3d/src/metadata-wasm/ifc_lite_context.js', 'committed glue\n');
  const sha256 = (data) => createHash('sha256').update(data).digest('hex');
  write('packages/tiles3d/src/metadata-wasm/.prebuilt.json', JSON.stringify({
    spec: `@ifc-lite/tiles3d@${version}`, sha256: sha256(wasm), glueSha256: sha256('committed glue\n'),
  }));
  write('packages/wasm/' + core + '.d.ts', 'export function initExtras(): Promise<void>;\n');
  write('packages/wasm/' + extras + '.d.ts', 'export function example(): boolean;\n');
  write('packages/wasm/' + core + '.js', coreJs);
  write('packages/wasm/' + core + '_bg.wasm', wasm);
  write('packages/wasm/' + extras + '_bg.wasm', wasm);

  write('package/package.json', JSON.stringify(manifest));
  write('package/' + core + '.js', coreJs);
  write('package/' + core + '_bg.wasm', wasm);
  write('package/' + extras + '.js', extrasJs);
  write('package/' + extras + '_bg.wasm', wasm);
  write('package/' + snippet, snippetJs);
  execFileSync('tar', ['-czf', 'fixture.tgz', 'package'], { cwd: root });
  let archive = readFileSync(join(root, 'fixture.tgz'));

  mkdirSync(join(root, 'scripts/lib'), { recursive: true });
  cpSync(join(scripts, 'fetch-prebuilt-wasm.mjs'), join(root, 'scripts/fetch-prebuilt-wasm.mjs'));
  for (const file of ['npm-pack-output.mjs', 'prebuilt-context-wasm.mjs', 'wasm-build-inputs.mjs', 'wasm-export-parity.mjs', 'wasm-runtime-assets.mjs']) {
    // A base without the context install lacks its helper; it must fail on behaviour, not here.
    if (existsSync(join(scripts, 'lib', file))) cpSync(join(scripts, 'lib', file), join(root, 'scripts/lib', file));
  }

  let downloads = 0;
  registry = createServer((request, response) => {
    if (request.url === '/fixture.tgz') {
      downloads++;
      response.end(archive);
      return;
    }
    const origin = 'http://127.0.0.1:' + registry.address().port;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({
      name: packageName,
      'dist-tags': { latest: version },
      versions: { [version]: { ...manifest, dist: { tarball: origin + '/fixture.tgz' } } },
    }));
  });
  const listening = once(registry, 'listening');
  registry.listen(0, '127.0.0.1');
  await listening;

  const options = {
    cwd: root,
    env: {
      ...process.env,
      npm_config_registry: 'http://127.0.0.1:' + registry.address().port,
      npm_config_cache: join(root, 'npm-cache'),
      npm_config_fetch_retries: '0',
      npm_config_offline: 'false',
    },
    timeout: 20_000,
  };
  const args = ['scripts/fetch-prebuilt-wasm.mjs'];
  await run(process.execPath, args, options);
  assert.equal(downloads, 1);
  assert.equal(readFileSync(join(root, 'packages/wasm', extras + '.js'), 'utf8'), extrasJs);

  rmSync(join(root, 'packages/wasm', snippet));
  await run(process.execPath, args, options);
  assert.equal(readFileSync(join(root, 'packages/wasm', snippet), 'utf8'), snippetJs);

  write('packages/wasm/' + extras + '_bg.wasm', '');
  await run(process.execPath, args, options);
  assert.deepEqual(readFileSync(join(root, 'packages/wasm', extras + '_bg.wasm')), wasm);

  const previousDownloads = downloads;
  await run(process.execPath, args, {
    ...options,
    env: { ...options.env, npm_config_offline: 'true', npm_config_cache: join(root, 'empty-npm-cache') },
  });
  assert.equal(downloads, previousDownloads, 'complete runtime must avoid downloading again');

  // A forced refresh must validate the tarball before replacing a working pair.
  for (const binary of [extras + '_bg.wasm', 'pkg-core/ifc-lite_bg.wasm']) {
    write('package/' + extras + '_bg.wasm', wasm);
    write('package/pkg-core/ifc-lite.js', coreJs);
    write('package/pkg-core/ifc-lite_bg.wasm', wasm);
    write('package/' + core + '.js', coreJs + 'export const replacement = true;\n');
    write('package/' + binary, '');
    execFileSync('tar', ['-czf', 'fixture.tgz', 'package'], { cwd: root });
    archive = readFileSync(join(root, 'fixture.tgz'));
    await assert.rejects(run(process.execPath, [...args, '--force'], {
      ...options,
      env: { ...options.env, npm_config_cache: join(root, binary.split('/')[0] + '-npm-cache') },
    }), { stderr: /empty runtime asset: \S+_bg\.wasm/ });
    assert.equal(readFileSync(join(root, 'packages/wasm', core + '.js'), 'utf8'), coreJs);
    assert.deepEqual(readFileSync(join(root, 'packages/wasm', extras + '_bg.wasm')), wasm);
  }

  // A nonempty directory survives packing even when empty directories are omitted.
  write('package/pkg-core/ifc-lite_bg.wasm', wasm);
  rmSync(join(root, 'package', core + '.js'));
  write('package/' + core + '.js/invalid', 'not glue');
  execFileSync('tar', ['-czf', 'fixture.tgz', 'package'], { cwd: root });
  archive = readFileSync(join(root, 'fixture.tgz'));
  await assert.rejects(run(process.execPath, [...args, '--force'], {
    ...options,
    env: { ...options.env, npm_config_cache: join(root, 'directory-npm-cache') },
  }), { stderr: /incomplete runtime: foreign runtime asset: ifc-lite\.js/ });
  assert.equal(existsSync(join(root, '.wasm-fetch-tmp')), false);
  assert.equal(existsSync(join(root, 'ifc-lite-wasm-' + version + '.tgz')), false);
  assert.equal(readFileSync(join(root, 'packages/wasm', core + '.js'), 'utf8'), coreJs);
});
