/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14696: Rust equals the release tag and there is no wasm-pack. The real probe,
 * fetch and tiles3d build scripts run in a temp repo against a local registry.
 */

import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { INPUTS_FILE } from './lib/wasm-build-inputs.mjs';
import { REPO_ROOT, git, makeScriptRepo } from './lib/ci-wasm-cache-fixture.mjs';

const run = promisify(execFile);
const VERSION = '0.0.0-test';
const SRC = 'packages/tiles3d/src/metadata-wasm';
const BINARY = 'ifc_lite_context_bg.wasm';
const DIST_BINARY = `packages/tiles3d/dist/metadata-wasm/${BINARY}`;
const ENGINE = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
const CONTEXT = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 0, 1, 0]);

async function fixture(t) {
  const root = makeScriptRepo();
  const aside = mkdtempSync(join(tmpdir(), 'prebuilt-context-'));
  const servers = [];
  t.after(async () => {
    for (const server of servers) await new Promise((resolve) => server.close(resolve));
    for (const dir of [root, aside]) rmSync(dir, { recursive: true, force: true });
  });
  const write = (base, path, data) => {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), data);
  };
  // Whatever exists of the scripts this checkout ships: the file list is not the behaviour under test.
  for (const file of [
    'scripts/ci-wasm-prebuilt-eligible.sh', 'scripts/context-wasm-prebuilt-eligible.sh', 'scripts/fetch-prebuilt-wasm.mjs', 'scripts/vercel-install.sh',
    'scripts/lib/npm-pack-output.mjs', 'scripts/lib/prebuilt-context-wasm.mjs', 'scripts/lib/wasm-export-parity.mjs',
    'scripts/lib/wasm-runtime-assets.mjs', 'scripts/lib/license-header.mjs',
    'packages/tiles3d/scripts/build-metadata-wasm.mjs', 'packages/tiles3d/scripts/copy-metadata-wasm.mjs',
  ]) {
    if (!existsSync(join(REPO_ROOT, file))) continue;
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(REPO_ROOT, file), join(root, file));
  }
  const manifests = {
    wasm: { name: '@ifc-lite/wasm', version: VERSION, exports: { '.': './pkg/ifc-lite.js' } },
    tiles3d: { name: '@ifc-lite/tiles3d', version: VERSION },
  };
  for (const [dir, manifest] of Object.entries(manifests)) write(root, `packages/${dir}/package.json`, JSON.stringify(manifest));
  write(root, 'packages/wasm/pkg/ifc-lite.d.ts', 'export function engine(): void;\n');
  write(root, `${SRC}/ifc_lite_context.js`, 'committed glue\n');
  write(root, `${SRC}/ifc_lite_context.d.ts`, 'committed types\n');
  write(root, INPUTS_FILE, 'rust\nCargo.lock\n');
  // The fetch script reads the published glue with the repo's own typescript.
  symlinkSync(join(REPO_ROOT, 'node_modules'), join(root, 'node_modules'));
  write(root, '.gitignore', '*.wasm\ndist\nnode_modules\npackages/wasm/pkg/*.js\n.npmignore\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'release');
  for (const name of ['wasm', 'tiles3d']) git(root, 'tag', `@ifc-lite/${name}@${VERSION}`);

  const published = {
    wasm: { 'pkg/ifc-lite.js': 'export function engine() {}\n', 'pkg/ifc-lite_bg.wasm': ENGINE },
    tiles3d: { 'dist/metadata-wasm/ifc_lite_context.js': 'committed glue\n', [`dist/metadata-wasm/${BINARY}`]: CONTEXT },
  };
  const serve = async () => {
    const archives = {};
    for (const [name, files] of Object.entries(published)) {
      const dir = mkdtempSync(join(aside, `${name}-`));
      write(dir, 'package/package.json', JSON.stringify(manifests[name]));
      for (const [path, data] of Object.entries(files)) write(dir, `package/${path}`, data);
      execFileSync('tar', ['-czf', 'package.tgz', 'package'], { cwd: dir });
      archives[name] = join(dir, 'package.tgz');
    }
    const server = createServer((request, response) => {
      const name = request.url.includes('tiles3d') ? 'tiles3d' : 'wasm';
      if (request.url.endsWith('.tgz')) return createReadStream(archives[name]).pipe(response);
      const { version } = manifests[name];
      const tarball = `http://127.0.0.1:${server.address().port}/${name}.tgz`;
      response.setHeader('content-type', 'application/json');
      return response.end(JSON.stringify({
        name: manifests[name].name, 'dist-tags': { latest: version },
        versions: { [version]: { ...manifests[name], dist: { tarball } } },
      }));
    });
    const listening = once(server, 'listening');
    server.listen(0, '127.0.0.1');
    await listening;
    servers.push(server);
    return `http://127.0.0.1:${server.address().port}`;
  };

  // node and npm, and nothing else a Rust toolchain could hide in.
  const bin = join(aside, 'bin');
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, 'node'));
  symlinkSync(execFileSync('sh', ['-c', 'command -v npm'], { encoding: 'utf8' }).trim(), join(bin, 'npm'));
  const env = { ...process.env, PATH: `${bin}:/usr/bin:/bin`, CI: '1' };
  delete env.IFC_LITE_REQUIRE_FRESH_WASM;
  const eligible = () => spawnSync('bash', ['scripts/ci-wasm-prebuilt-eligible.sh'], { cwd: root, encoding: 'utf8', env });
  const online = async (command, args, extra = {}) => run(command, args, {
    cwd: root, timeout: 30_000,
    env: {
      ...env, npm_config_registry: await serve(), npm_config_cache: mkdtempSync(join(aside, 'cache-')),
      npm_config_fetch_retries: '0', npm_config_offline: 'false', ...extra,
    },
  });
  const fetch = (extra, args = []) => online(process.execPath, ['scripts/fetch-prebuilt-wasm.mjs', ...args], extra);
  /** tiles3d's own build steps around tsc, stopping at the first failure as its `&&` chain does. */
  const build = (extra = {}) => {
    let result;
    for (const script of ['build-metadata-wasm', 'copy-metadata-wasm']) {
      result = spawnSync(process.execPath, [`packages/tiles3d/scripts/${script}.mjs`], { cwd: root, encoding: 'utf8', env: { ...env, ...extra } });
      if (result.status !== 0) break;
    }
    return result;
  };
  return { root, aside, bin, manifests, published, write, eligible, online, fetch, build };
}

test('sources equal to the release tags and no wasm-pack: the build output has the context WASM', async (t) => {
  const { root, eligible, fetch, build } = await fixture(t);
  assert.equal(eligible().stdout.trim(), 'true');
  await fetch();
  const built = build();
  assert.equal(built.status, 0, built.stderr);
  assert.ok(existsSync(join(root, DIST_BINARY)), 'the prebuilt path gave tiles3d no context WASM');
  assert.deepEqual(readFileSync(join(root, DIST_BINARY)), CONTEXT);
  assert.deepEqual(readdirSync(root).filter((name) => name.startsWith('.context-wasm-fetch-')), []);
});

test('the prebuilt path is refused when the tiles3d release has other sources', async (t) => {
  await t.test('its tag is older than the engine tag', async (t) => {
    const { root, write, eligible } = await fixture(t);
    write(root, 'rust/core/lib.rs', 'pub fn changed() {}\n');
    git(root, 'commit', '-qam', 'engine released without tiles3d');
    git(root, 'tag', '-f', `@ifc-lite/wasm@${VERSION}`);
    const probe = eligible();
    assert.equal(probe.stdout.trim(), 'false', probe.stderr);
  });
  await t.test('its build script changed', async (t) => {
    const { root, write, eligible } = await fixture(t);
    write(root, 'packages/tiles3d/scripts/build-metadata-wasm.mjs', '// other flags\n');
    git(root, 'commit', '-qam', 'flags');
    assert.equal(eligible().stdout.trim(), 'false');
  });
  await t.test('its tag does not exist', async (t) => {
    const { root, eligible } = await fixture(t);
    git(root, 'tag', '-d', `@ifc-lite/tiles3d@${VERSION}`);
    assert.equal(eligible().stdout.trim(), 'false');
  });
});

test('a fetch that cannot supply the context WASM fails and installs none', async (t) => {
  for (const [name, change, message] of [
    ['missing binary', (files) => { delete files[`dist/metadata-wasm/${BINARY}`]; }, /does not contain/],
    ['foreign glue', (files) => { files['dist/metadata-wasm/ifc_lite_context.js'] = 'other glue\n'; }, /built from other sources/],
  ]) {
    await t.test(name, async (t) => {
      const { root, published, fetch } = await fixture(t);
      change(published.tiles3d);
      await assert.rejects(fetch(), { code: 1, stderr: message });
      assert.equal(existsSync(join(root, SRC, BINARY)), false);
    });
  }
});

test('a context WASM already on disk is kept only when it is the one this release installed', async (t) => {
  const { root, manifests, published, write, fetch } = await fixture(t);
  const onDisk = () => readFileSync(join(root, SRC, BINARY));
  await fetch();
  // Offline, so keeping it needs no download.
  await fetch({ npm_config_offline: 'true' });
  assert.deepEqual(onDisk(), CONTEXT);

  for (const [name, bytes] of [['one byte', Buffer.from([0])], ['another build', ENGINE]]) {
    write(root, `${SRC}/${BINARY}`, bytes);
    await fetch();
    assert.deepEqual(onDisk(), CONTEXT, name);
  }

  const next = Buffer.concat([CONTEXT, Buffer.from([0, 1, 0])]);
  manifests.tiles3d.version = '0.0.1-test';
  write(root, 'packages/tiles3d/package.json', JSON.stringify(manifests.tiles3d));
  published.tiles3d[`dist/metadata-wasm/${BINARY}`] = next;
  await fetch();
  assert.deepEqual(onDisk(), next, 'the binary of an older release stayed');
  assert.deepEqual(readdirSync(join(root, SRC)).filter((file) => file.endsWith('.incoming')), []);
});

test('an installed context WASM is refused once the committed glue no longer fits it', async (t) => {
  const { root, write, fetch } = await fixture(t);
  await fetch();
  // The same glue as a Windows checkout has it still fits.
  write(root, `${SRC}/ifc_lite_context.js`, 'committed glue\r\n');
  await fetch({ npm_config_offline: 'true' });
  write(root, `${SRC}/ifc_lite_context.js`, 'newer glue\n');
  await assert.rejects(fetch(), { code: 1, stderr: /built from other sources/ });
});

test('a refused fetch leaves an unverified context WASM as it was', async (t) => {
  const { root, published, write, fetch } = await fixture(t);
  write(root, `${SRC}/${BINARY}`, ENGINE);
  published.tiles3d['dist/metadata-wasm/ifc_lite_context.js'] = 'other glue\n';
  await assert.rejects(fetch(), { code: 1, stderr: /built from other sources/ });
  assert.deepEqual(readFileSync(join(root, SRC, BINARY)), ENGINE);
});

/** Another job: a fresh checkout, the engine, and the finished dist as actions/upload-artifact hands it over. */
async function receiveFinishedBuild({ root, aside, write, fetch, build }) {
  await fetch();
  assert.equal(build().status, 0);
  const handedOver = mkdtempSync(join(aside, 'build-output-'));
  // Hidden files are left out of an artifact by default.
  cpSync(join(root, 'packages/tiles3d/dist'), handedOver, { recursive: true, filter: (path) => !basename(path).startsWith('.') });
  git(root, 'clean', '-fdxq', '-e', 'node_modules');
  assert.equal(existsSync(join(root, SRC, BINARY)), false);
  cpSync(handedOver, join(root, 'packages/tiles3d/dist'), { recursive: true });
  write(root, 'packages/wasm/pkg/ifc-lite_bg.wasm', ENGINE);
}

test('a rebuild on a finished dist keeps its context WASM', async (t) => {
  const repo = await fixture(t);
  await receiveFinishedBuild(repo);
  // Twice: the first rebuild must leave the record for the next.
  for (const rebuilt of [repo.build(), repo.build()]) assert.equal(rebuilt.status, 0, rebuilt.stderr);
  assert.deepEqual(readFileSync(join(repo.root, DIST_BINARY)), CONTEXT);
});

test('a rebuild on a dist that is not provably from these sources fails and drops its context WASM', async (t) => {
  const record = join(dirname(DIST_BINARY), 'ifc_lite_context.build.json');
  for (const [name, change] of [
    ['no record', ({ root }) => rmSync(join(root, record))],
    ['unreadable record', ({ root, write }) => write(root, record, '{')],
    ['record of a build without git', ({ root, write, build }) => {
      rmSync(join(root, '.git'), { recursive: true });
      write(root, `${SRC}/${BINARY}`, CONTEXT);
      assert.equal(build().status, 0);
      rmSync(join(root, SRC, BINARY));
    }],
    ['other binary', ({ root, write }) => write(root, DIST_BINARY, ENGINE)],
    ['other glue', ({ root, write }) => write(root, `${SRC}/ifc_lite_context.js`, 'newer glue\n')],
    ['other Rust sources', ({ root, write }) => write(root, 'rust/core/lib.rs', 'pub fn changed() {}\n')],
    ['other build script', ({ root, write }) => write(root, 'packages/tiles3d/scripts/build-metadata-wasm.mjs', '// other flags\n')],
  ]) {
    await t.test(name, async (t) => {
      const repo = await fixture(t);
      await receiveFinishedBuild(repo);
      change(repo);
      const failed = repo.build();
      assert.equal(failed.status, 1, failed.stdout);
      assert.match(failed.stderr, /dist has no context metadata WASM/);
      assert.equal(existsSync(join(repo.root, DIST_BINARY)), false);
    });
  }
});

test('#14865 a binary older than the sources is not recorded as built from them', async (t) => {
  for (const [name, change] of [
    ['fetched, then the Rust sources changed', async ({ root, write, fetch }) => {
      await fetch();
      write(root, 'rust/core/lib.rs', 'pub fn changed() {}\n');
    }],
    ['fetched on sources that differ from the release', async ({ root, write, fetch }) => {
      write(root, 'rust/core/lib.rs', 'pub fn changed() {}\n');
      await fetch();
    }],
    ['no record beside it', ({ root, write }) => write(root, `${SRC}/${BINARY}`, CONTEXT)],
    ['the record of another binary', async ({ root, write, fetch }) => {
      await fetch();
      write(root, `${SRC}/${BINARY}`, ENGINE);
    }],
  ]) {
    await t.test(name, async (t) => {
      const repo = await fixture(t);
      await change(repo);
      const kept = repo.build();
      assert.equal(kept.status, 0, kept.stderr);
      assert.match(kept.stderr, /may be out of date|other sources than this checkout/);
      // The next build has the finished dist but not the source file: it must not vouch for the old copy.
      rmSync(join(repo.root, SRC, BINARY));
      repo.write(repo.root, 'packages/wasm/pkg/ifc-lite_bg.wasm', ENGINE);
      const rebuilt = repo.build();
      assert.equal(rebuilt.status, 1, rebuilt.stdout);
      assert.equal(existsSync(join(repo.root, DIST_BINARY)), false);
    });
  }
});

test('#14865 the fetch says when the sources differ from the release it installs', async (t) => {
  const { root, write, fetch } = await fixture(t);
  const differ = (what) => new RegExp(`this checkout's ${what} sources differ from @ifc-lite/`);
  assert.doesNotMatch((await fetch()).stderr, /Warning/);
  write(root, 'rust/core/lib.rs', 'pub fn changed() {}\n');
  // Already installed: the context WASM is known to be the release's, the engine may be a source build.
  const present = (await fetch()).stderr;
  assert.match(present, differ('tiles3d context'));
  assert.doesNotMatch(present, differ('geometry engine'));
  const forced = (await fetch({}, ['--force'])).stderr;
  assert.match(forced, differ('tiles3d context'));
  assert.match(forced, differ('geometry engine'));
  for (const name of ['wasm', 'tiles3d']) git(root, 'tag', '-d', `@ifc-lite/${name}@${VERSION}`);
  assert.match((await fetch({}, ['--force'])).stderr, /could not compare/);
});

test('#14865 an installed context WASM is compared with a release tag that is here, and never fetches one', async (t) => {
  const { root, aside, fetch } = await fixture(t);
  await fetch();
  const origin = join(aside, 'origin.git');
  git(root, 'clone', '-q', '--bare', '.', origin);
  git(root, 'remote', 'add', 'origin', origin);
  const tag = `@ifc-lite/tiles3d@${VERSION}`;
  git(root, 'tag', '-d', tag);
  const local = () => execFileSync('git', ['tag', '--list', tag], { cwd: root, encoding: 'utf8' }).trim();
  assert.match((await fetch({ npm_config_offline: 'true' })).stderr, /could not compare/);
  assert.equal(local(), '', 'the installed path asked origin for the tag');
  // A download does ask for it: origin is reachable and has the tag.
  assert.doesNotMatch((await fetch({}, ['--force'])).stderr, /Warning/);
  assert.equal(local(), tag);
});

test('a clean Vercel checkout takes the prebuilt path', async (t) => {
  const { root, bin, online } = await fixture(t);
  rmSync(join(root, 'node_modules'));
  const stub = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('pnpm', `ln -sfn '${join(REPO_ROOT, 'node_modules')}' node_modules`);
  // The source path must not reach the network or a real toolchain from here.
  for (const name of ['curl', 'rustup']) stub(name, 'echo "source build started" >&2; exit 1');
  const { stdout } = await online('bash', ['scripts/vercel-install.sh'], { HOME: root });
  assert.doesNotMatch(stdout, /falling back/);
  assert.deepEqual(readFileSync(join(root, SRC, BINARY)), CONTEXT);
});

test('in CI a build with the engine but no context WASM fails; other builds without it still pass', async (t) => {
  const { root, write, build } = await fixture(t);
  assert.equal(build().status, 0, 'a lane without any engine may go without it');
  write(root, 'packages/wasm/pkg/ifc-lite_bg.wasm', ENGINE);
  const failed = build();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /dist has no context metadata WASM/);
  assert.equal(build({ CI: '' }).status, 0, 'a local checkout without wasm-pack still builds');
  // geometry-platform.yml: another job built the engine and hands both files over.
  write(root, `${SRC}/${BINARY}`, CONTEXT);
  const handedOver = build();
  assert.equal(handedOver.status, 0, handedOver.stderr);
  assert.deepEqual(readFileSync(join(root, DIST_BINARY)), CONTEXT);
});
