/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bootstrapCommand,
  checkNpmPackageExists,
  checkRegistryPackages,
  collectAllRegistryPackages,
  computeNewlyIntroducedPublicPackages,
  encodeNpmPackageName,
  findMissingTrustedPublishers,
  findUnresolvedCatalogSpecs,
  parseWorkspaceCatalogs,
  trustCommand,
} from './lib/publish-guards.mjs';
import {
  LIST_FILE,
  parseArgs,
  readBaseStateAtGitRef,
  resolveAutoBaseRef,
  runGuards,
  runPublishGuards,
} from './check-publish-guards.mjs';

const PUBLIC = {
  publishConfig: { access: 'public' },
  repository: { type: 'git', url: 'https://github.com/LTplus-AG/ifc-lite.git' },
};
const SCRIPT_PATH = fileURLToPath(new URL('./check-publish-guards.mjs', import.meta.url));

function writeJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).trim();
}

function createFixtureRepo({ packages, trusted }) {
  const dir = mkdtempSync(join(tmpdir(), 'ifc-lite-publish-guards-'));
  git(dir, ['init', '-b', 'main']);
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - "packages/*"\n  - "apps/*"\n  - "examples/*"\n', 'utf8');
  for (const [relPath, manifest] of Object.entries(packages)) {
    writeJson(join(dir, relPath), { ...PUBLIC, ...manifest });
  }
  writeJson(join(dir, LIST_FILE), { packages: trusted });
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'base']);
  return dir;
}

function makeMockFetch(responder) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    return responder(url, calls.length);
  };
  return { fetchFn, calls };
}

function makeResponse(status) {
  return { ok: status >= 200 && status < 300, status };
}

function runNodeAsync(args, env = process.env) {
  return new Promise((resolve) => {
    execFile(process.execPath, args, { encoding: 'utf8', env }, (error, stdout, stderr) => {
      resolve({ status: error ? (error.code ?? 1) : 0, stdout, stderr });
    });
  });
}

async function withMockRegistryServer(handler, fn) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    const status = handler(req.url);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(status === 200 ? '{"name":"ok"}' : '{"error":"not found"}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await fn(baseUrl, requests);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('publish-guards pure helpers', () => {
  it('computes newly added, un-privatized, and newly listed trusted-publisher packages while excluding grandfathered ones', () => {
    const baseManifests = [
      { path: 'packages/existing/package.json', json: { name: '@ifc-lite/existing', version: '1.0.0' } },
      { path: 'packages/param-runtime/package.json', json: { name: '@ifc-lite/param-runtime', version: '0.1.0' } },
      { path: 'packages/internal/package.json', json: { name: '@ifc-lite/internal', version: '0.1.0', private: true } },
    ];
    const currentManifests = [
      ...baseManifests.slice(0, 2),
      { path: 'packages/internal/package.json', json: { name: '@ifc-lite/internal', version: '0.1.0', private: false } },
      { path: 'packages/brand-new/package.json', json: { name: '@ifc-lite/brand-new', version: '0.1.0' } },
      { path: 'packages/still-private/package.json', json: { name: '@ifc-lite/still-private', version: '0.1.0', private: true } },
    ];
    const baseListed = ['@ifc-lite/existing', '@ifc-lite/param-runtime'];
    const currentListed = [...baseListed, '@ifc-lite/listed-only'];

    const introduced = computeNewlyIntroducedPublicPackages(currentManifests, baseManifests, currentListed, baseListed);
    assert.deepEqual(introduced, [
      '@ifc-lite/brand-new',
      '@ifc-lite/internal',
      '@ifc-lite/listed-only',
    ]);
  });

  it('collects all public packages and trusted-publisher entries for full-workspace scan', () => {
    const manifests = [
      { path: 'packages/a/package.json', json: { name: '@ifc-lite/a' } },
      { path: 'packages/p/package.json', json: { name: '@ifc-lite/priv', private: true } },
    ];
    const listed = ['@ifc-lite/a', '@ifc-lite/param-runtime'];
    assert.deepEqual(collectAllRegistryPackages(manifests, listed), ['@ifc-lite/a', '@ifc-lite/param-runtime']);
  });

  it('checks catalog specs and missing trusted publishers', () => {
    const catalogs = parseWorkspaceCatalogs('catalog:\n  zod: ^3.0.0\n');
    const manifests = [
      { path: 'packages/ok/package.json', json: { name: '@ifc-lite/ok', dependencies: { zod: 'catalog:' } } },
      { path: 'packages/bad/package.json', json: { name: '@ifc-lite/bad', dependencies: { esbuild: 'catalog:' } } },
    ];
    const catalogProblems = findUnresolvedCatalogSpecs(manifests, catalogs);
    assert.equal(catalogProblems.length, 1);
    assert.match(catalogProblems[0], /esbuild/);

    const { problems, stale } = findMissingTrustedPublishers(manifests, ['@ifc-lite/ok', '@ifc-lite/retired']);
    assert.equal(problems.length, 1);
    assert.match(problems[0], new RegExp(trustCommand('@ifc-lite/bad').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.deepEqual(stale, ['@ifc-lite/retired']);
  });

  it('#13830 refuses a public package whose publishConfig or repository would stop the stable release', () => {
    const manifests = {
      ok: PUBLIC,
      'own-dir': { ...PUBLIC, repository: { ...PUBLIC.repository, directory: 'packages/own-dir' } },
      internal: { private: true, publishConfig: undefined, repository: undefined },
      'no-access': { publishConfig: undefined },
      extra: { publishConfig: { access: 'public', tag: 'next' } },
      'no-repository': { repository: undefined },
      fork: { repository: { type: 'git', url: 'https://github.com/someone/ifc-lite.git' } },
      'wrong-dir': { repository: { ...PUBLIC.repository, directory: 'packages/other' } },
    };
    const dir = createFixtureRepo({
      packages: Object.fromEntries(
        Object.entries(manifests).map(([name, rest]) => [`packages/${name}/package.json`, { name: `@ifc-lite/${name}`, ...rest }]),
      ),
      trusted: Object.keys(manifests).map((name) => `@ifc-lite/${name}`),
    });
    try {
      const problems = runGuards(dir).configProblems ?? [];
      assert.deepEqual(problems.map((p) => p.match(/^packages\/([^/]+)\/package\.json: \S+ needs "(\w+)"/).slice(1)).sort(), [
        ['extra', 'publishConfig'],
        ['fork', 'repository'],
        ['no-access', 'publishConfig'],
        ['no-repository', 'repository'],
        ['wrong-dir', 'repository'],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('#13830 every public package in this repository passes the publishConfig and repository guard', () => {
    assert.deepEqual(runGuards(join(dirname(SCRIPT_PATH), '..')).configProblems, []);
  });

  it('fails hard on confirmed HTTP 404 without retrying and includes the bootstrap remedy command', async () => {
    const { fetchFn, calls } = makeMockFetch(() => makeResponse(404));
    const delays = [];
    const res = await checkRegistryPackages(['@ifc-lite/unbootstrapped'], {
      fetchFn,
      retries: 2,
      baseDelayMs: 100,
      sleepFn: async (ms) => delays.push(ms),
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `https://registry.npmjs.org/${encodeNpmPackageName('@ifc-lite/unbootstrapped')}`);
    assert.deepEqual(delays, []);
    assert.equal(res.warnings.length, 0);
    assert.equal(res.missing.length, 1);
    assert.ok(res.missing[0].includes('HTTP 404'));
    assert.ok(res.missing[0].includes(bootstrapCommand('@ifc-lite/unbootstrapped')));
  });

  it('retries transient 5xx responses with backoff and recovers if npm comes back 200', async () => {
    const statuses = [503, 502, 200];
    const { fetchFn, calls } = makeMockFetch((_url, attempt) => makeResponse(statuses[attempt - 1]));
    const delays = [];
    const result = await checkNpmPackageExists('@ifc-lite/flaky', {
      fetchFn,
      retries: 2,
      baseDelayMs: 50,
      sleepFn: async (ms) => delays.push(ms),
    });
    assert.equal(result.status, 'exists');
    assert.equal(calls.length, 3);
    assert.deepEqual(delays, [50, 100]);
  });

  it('warns instead of failing when transient 5xx or network errors persist across retries', async () => {
    const { fetchFn: fetch500, calls: calls500 } = makeMockFetch(() => makeResponse(503));
    const res500 = await checkRegistryPackages(['@ifc-lite/outage'], {
      fetchFn: fetch500,
      retries: 2,
      baseDelayMs: 1,
      sleepFn: async () => {},
    });
    assert.equal(calls500.length, 3);
    assert.equal(res500.missing.length, 0);
    assert.equal(res500.warnings.length, 1);
    assert.match(res500.warnings[0], /HTTP 503/);

    const { fetchFn: fetchErr, calls: callsErr } = makeMockFetch(() => {
      throw new Error('ECONNRESET');
    });
    const resErr = await checkRegistryPackages(['@ifc-lite/offline-net'], {
      fetchFn: fetchErr,
      retries: 2,
      baseDelayMs: 1,
      sleepFn: async () => {},
    });
    assert.equal(callsErr.length, 3);
    assert.equal(resErr.missing.length, 0);
    assert.equal(resErr.warnings.length, 1);
    assert.match(resErr.warnings[0], /ECONNRESET/);
  });
});

describe('check-publish-guards git diff & CLI modes', () => {
  it('parses CLI flags and rejects unknown or malformed arguments', () => {
    assert.deepEqual(parseArgs(['--root', '/tmp/x', '--base', 'origin/main', '--check-registry', '--offline'], '/default'), {
      root: '/tmp/x',
      base: 'origin/main',
      checkRegistry: true,
      offline: true,
    });
    assert.throws(() => parseArgs(['--unknown']), /Unknown argument/);
    assert.throws(() => parseArgs(['--base']), /--base requires a value/);
    assert.throws(() => parseArgs(['--root', '--offline']), /--root requires a value/);
  });

  it('does not fail diff-scoped check on a grandfathered missing package, but fails when a new or un-privatized package is 404', async () => {
    const dir = createFixtureRepo({
      packages: {
        'packages/existing/package.json': { name: '@ifc-lite/existing', version: '1.0.0' },
        'packages/param-runtime/package.json': { name: '@ifc-lite/param-runtime', version: '0.1.0' },
        'packages/secret/package.json': { name: '@ifc-lite/secret', version: '0.1.0', private: true },
      },
      trusted: ['@ifc-lite/existing', '@ifc-lite/param-runtime'],
    });
    try {
      const baseSha = git(dir, ['rev-parse', 'HEAD']);

      // Unrelated edit on existing package -> zero registry queries, grandfathered param-runtime ignored.
      writeJson(join(dir, 'packages/existing/package.json'), { name: '@ifc-lite/existing', version: '1.0.1' });
      const { fetchFn: unrelatedFetch, calls: unrelatedCalls } = makeMockFetch(() => makeResponse(404));
      const unrelatedRes = await runPublishGuards({
        root: dir,
        base: baseSha,
        fetchFn: unrelatedFetch,
        baseDelayMs: 0,
      });
      assert.equal(unrelatedRes.registryMode, 'diff');
      assert.deepEqual(unrelatedRes.candidates, []);
      assert.equal(unrelatedCalls.length, 0);
      assert.equal(unrelatedRes.registryMissing.length, 0);

      // Add a brand-new public package AND un-privatize an existing private package.
      writeJson(join(dir, 'packages/new-pkg/package.json'), { name: '@ifc-lite/new-pkg', version: '0.1.0' });
      writeJson(join(dir, 'packages/secret/package.json'), { name: '@ifc-lite/secret', version: '0.1.0', private: false });
      writeJson(join(dir, LIST_FILE), {
        packages: ['@ifc-lite/existing', '@ifc-lite/param-runtime', '@ifc-lite/new-pkg', '@ifc-lite/secret'],
      });

      const { fetchFn: diffFetch, calls: diffCalls } = makeMockFetch((url) =>
        url.includes(encodeNpmPackageName('@ifc-lite/secret')) ? makeResponse(200) : makeResponse(404),
      );
      const diffRes = await runPublishGuards({
        root: dir,
        base: baseSha,
        fetchFn: diffFetch,
        baseDelayMs: 0,
      });
      assert.deepEqual(diffRes.candidates, ['@ifc-lite/new-pkg', '@ifc-lite/secret']);
      assert.equal(diffCalls.length, 2);
      assert.equal(diffRes.registryMissing.length, 1);
      assert.ok(diffRes.registryMissing[0].includes('@ifc-lite/new-pkg'));
      assert.ok(diffRes.registryMissing[0].includes('node scripts/bootstrap-npm-package.mjs @ifc-lite/new-pkg --execute'));

      // Full-workspace --check-registry catches grandfathered @ifc-lite/param-runtime too.
      const { fetchFn: fullFetch, calls: fullCalls } = makeMockFetch((url) =>
        url.includes(encodeNpmPackageName('@ifc-lite/param-runtime')) || url.includes(encodeNpmPackageName('@ifc-lite/new-pkg'))
          ? makeResponse(404)
          : makeResponse(200),
      );
      const fullRes = await runPublishGuards({
        root: dir,
        checkRegistry: true,
        fetchFn: fullFetch,
        baseDelayMs: 0,
      });
      assert.equal(fullRes.registryMode, 'full');
      assert.deepEqual(fullRes.candidates, [
        '@ifc-lite/existing',
        '@ifc-lite/new-pkg',
        '@ifc-lite/param-runtime',
        '@ifc-lite/secret',
      ]);
      assert.equal(fullCalls.length, 4);
      assert.equal(fullRes.registryMissing.length, 2);

      // --offline skips registry checks even with --check-registry and --base.
      const { fetchFn: offlineFetch, calls: offlineCalls } = makeMockFetch(() => makeResponse(404));
      const offlineRes = await runPublishGuards({
        root: dir,
        base: baseSha,
        checkRegistry: true,
        offline: true,
        fetchFn: offlineFetch,
      });
      assert.equal(offlineRes.registryMode, 'offline');
      assert.equal(offlineCalls.length, 0);
      assert.equal(offlineRes.registryMissing.length, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('auto-activates diff-scoped check on CI pull_request merge commits and skips outside PRs', async () => {
    const dir = createFixtureRepo({
      packages: {
        'packages/existing/package.json': { name: '@ifc-lite/existing', version: '1.0.0' },
        'packages/param-runtime/package.json': { name: '@ifc-lite/param-runtime', version: '0.1.0' },
      },
      trusted: ['@ifc-lite/existing', '@ifc-lite/param-runtime'],
    });
    try {
      // Simulate a PR branch adding a new public package, then a GitHub merge commit (HEAD^1 = main, HEAD^2 = pr).
      git(dir, ['checkout', '-b', 'pr-branch']);
      writeJson(join(dir, 'packages/fresh/package.json'), { name: '@ifc-lite/fresh', version: '0.1.0' });
      writeJson(join(dir, LIST_FILE), { packages: ['@ifc-lite/existing', '@ifc-lite/param-runtime', '@ifc-lite/fresh'] });
      git(dir, ['add', '.']);
      git(dir, ['commit', '-m', 'add fresh package']);
      git(dir, ['checkout', 'main']);
      git(dir, ['merge', '--no-ff', 'pr-branch', '-m', 'Merge pull request']);

      assert.equal(resolveAutoBaseRef(dir, { GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main' }), 'HEAD^1');
      assert.equal(resolveAutoBaseRef(dir, { GITHUB_EVENT_NAME: 'push' }), null);
      assert.equal(resolveAutoBaseRef(dir, {}), null);

      const baseState = readBaseStateAtGitRef(dir, 'HEAD^1');
      assert.equal(baseState.manifests.length, 2);

      const { fetchFn, calls } = makeMockFetch(() => makeResponse(404));
      const prRes = await runPublishGuards({
        root: dir,
        env: { GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main' },
        fetchFn,
        baseDelayMs: 0,
      });
      assert.equal(prRes.registryMode, 'diff-auto');
      assert.equal(prRes.baseRef, 'HEAD^1');
      assert.deepEqual(prRes.candidates, ['@ifc-lite/fresh']);
      assert.equal(calls.length, 1);
      assert.equal(prRes.registryMissing.length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('CLI exits 1 on confirmed 404 with ::error:: and exits 0 with ::warning:: on transient 503', async () => {
    const dir = createFixtureRepo({
      packages: {
        'packages/existing/package.json': { name: '@ifc-lite/existing', version: '1.0.0' },
      },
      trusted: ['@ifc-lite/existing'],
    });
    try {
      const baseSha = git(dir, ['rev-parse', 'HEAD']);
      writeJson(join(dir, 'packages/brand-new/package.json'), {
        name: '@ifc-lite/brand-new', version: '0.1.0', ...PUBLIC,
      });
      writeJson(join(dir, LIST_FILE), { packages: ['@ifc-lite/existing', '@ifc-lite/brand-new'] });

      await withMockRegistryServer(
        () => 404,
        async (registryUrl) => {
          const run = await runNodeAsync([SCRIPT_PATH, '--root', dir, '--base', baseSha], {
            ...process.env,
            NPM_REGISTRY_URL: registryUrl,
          });
          assert.equal(run.status, 1);
          assert.match(run.stdout, /::error title=Unbootstrapped npm package::/);
          assert.match(run.stdout, /node scripts\/bootstrap-npm-package\.mjs @ifc-lite\/brand-new --execute/);
        },
      );

      await withMockRegistryServer(
        () => 503,
        async (registryUrl) => {
          const run = await runNodeAsync([SCRIPT_PATH, '--root', dir, '--base', baseSha], {
            ...process.env,
            NPM_REGISTRY_URL: registryUrl,
          });
          assert.equal(run.status, 0);
          assert.match(run.stdout, /::warning title=npm registry check skipped::/);
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('releases streaming HTTP response bodies promptly so concurrency and timeouts hold', async () => {
    let activeStreams = 0;
    let maxActiveStreams = 0;
    let canceledStreams = 0;
    const streamRes = await checkRegistryPackages(
      ['@ifc-lite/stream-a', '@ifc-lite/stream-b', '@ifc-lite/stream-c'],
      {
        concurrency: 1,
        retries: 0,
        fetchFn: async () => {
          activeStreams++;
          maxActiveStreams = Math.max(maxActiveStreams, activeStreams);
          return {
            ok: true,
            status: 200,
            body: new ReadableStream({
              cancel() {
                canceledStreams++;
                activeStreams--;
              },
            }),
          };
        },
      },
    );
    assert.equal(streamRes.checked, 3);
    assert.equal(maxActiveStreams, 1);
    assert.equal(activeStreams, 0);
    assert.equal(canceledStreams, 3);

    let inFlight = 0;
    let maxInFlight = 0;
    const sockets = new Set();
    const server = createServer((req, res) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        inFlight--;
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
      res.writeHead(200, { 'content-type': 'application/json', 'transfer-encoding': 'chunked' });
      res.write('{"partial":');
    });
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const res = await checkRegistryPackages(
        ['@ifc-lite/stream-a', '@ifc-lite/stream-b', '@ifc-lite/stream-c', '@ifc-lite/stream-d'],
        {
          registryUrl: `http://127.0.0.1:${port}`,
          concurrency: 1,
          timeoutMs: 2000,
          retries: 0,
        },
      );
      assert.equal(res.checked, 4);
      assert.equal(res.missing.length, 0);
      assert.equal(res.warnings.length, 0);
      assert.ok(maxInFlight < 4, `expected responses to close rather than accumulate all 4 (got ${maxInFlight})`);

      const deadline = Date.now() + 1000;
      while (inFlight > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(inFlight, 0, 'all open streaming responses must close once released');
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('emits a diagnostic warning when automatic PR base-state read fails', async () => {
    const dir = createFixtureRepo({
      packages: {
        'packages/existing/package.json': { name: '@ifc-lite/existing', version: '1.0.0' },
      },
      trusted: ['@ifc-lite/existing'],
    });
    try {
      // Corrupt trusted-publishers list on main (HEAD^1), fix it on pr-branch, and merge with --no-ff.
      writeFileSync(join(dir, LIST_FILE), '{invalid json\n', 'utf8');
      git(dir, ['add', LIST_FILE]);
      git(dir, ['commit', '-m', 'corrupt base list']);

      git(dir, ['checkout', '-b', 'pr-fix']);
      writeJson(join(dir, LIST_FILE), { packages: ['@ifc-lite/existing'] });
      git(dir, ['add', LIST_FILE]);
      git(dir, ['commit', '-m', 'repair list in PR']);

      git(dir, ['checkout', 'main']);
      git(dir, ['merge', '--no-ff', 'pr-fix', '-m', 'Merge pull request']);

      const res = await runPublishGuards({
        root: dir,
        env: { GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main' },
      });
      assert.equal(res.registryMode, 'skipped-base-error');
      assert.equal(res.registryWarnings.length, 1);
      assert.match(res.registryWarnings[0], /Automatic npm registry check skipped: failed to read base state at HEAD\^1/);

      const cliRun = await runNodeAsync([SCRIPT_PATH, '--root', dir], {
        ...process.env,
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_BASE_REF: 'main',
      });
      assert.equal(cliRun.status, 0);
      assert.match(cliRun.stdout, /::warning title=npm registry check skipped::Automatic npm registry check skipped/);
      assert.match(cliRun.stdout, /base read error/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
