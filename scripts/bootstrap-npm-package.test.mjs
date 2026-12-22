/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BOOTSTRAP_VERSION,
  assertBootstrapEligiblePackage,
  buildBootstrapManifest,
  checkNpmTrustCapability,
  createBootstrapTempDir,
  parseBootstrapArgs,
  publishCommand,
  runBootstrap,
  validatePackageName,
} from './bootstrap-npm-package.mjs';
import { trustCommand } from './lib/publish-guards.mjs';

const SCRIPT_PATH = fileURLToPath(new URL('./bootstrap-npm-package.mjs', import.meta.url));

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
  const server = createServer((req, res) => {
    const status = handler(req.url);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(status === 200 ? '{"name":"ok"}' : '{"error":"not found"}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('bootstrap-npm-package validation & arg parsing', () => {
  it('accepts valid @ifc-lite/* and create-ifc-lite names and rejects everything else', () => {
    assert.equal(validatePackageName('@ifc-lite/param-runtime'), '@ifc-lite/param-runtime');
    assert.equal(validatePackageName('@ifc-lite/drawing-2d'), '@ifc-lite/drawing-2d');
    assert.equal(validatePackageName('create-ifc-lite'), 'create-ifc-lite');

    for (const invalid of [
      '',
      '@ifc-lite/',
      '@ifc-lite/UpperCase',
      '@ifc-lite/bad_underscore',
      '@ifc-lite/foo/bar',
      '@ifc-lite/../evil',
      '@other/pkg',
      'lodash',
      'create-ifc-lite-extra',
      '@ifc-lite/pkg;rm -rf /',
    ]) {
      assert.throws(() => validatePackageName(invalid), /Invalid package name/, `expected rejection for ${JSON.stringify(invalid)}`);
    }
  });

  it('defaults to --dry-run and rejects conflicting or unknown flags', () => {
    assert.deepEqual(parseBootstrapArgs(['@ifc-lite/param-runtime']), {
      help: false,
      pkg: '@ifc-lite/param-runtime',
      execute: false,
      dryRun: true,
      trustOnly: false,
    });
    assert.deepEqual(parseBootstrapArgs(['@ifc-lite/param-runtime', '--execute']), {
      help: false,
      pkg: '@ifc-lite/param-runtime',
      execute: true,
      dryRun: false,
      trustOnly: false,
    });
    assert.deepEqual(parseBootstrapArgs(['create-ifc-lite', '--trust-only', '--execute']), {
      help: false,
      pkg: 'create-ifc-lite',
      execute: true,
      dryRun: false,
      trustOnly: true,
    });
    assert.equal(parseBootstrapArgs(['--help']).help, true);

    assert.throws(() => parseBootstrapArgs([]), /Usage:/);
    assert.throws(() => parseBootstrapArgs(['@ifc-lite/a', '--execute', '--dry-run']), /Cannot combine/);
    assert.throws(() => parseBootstrapArgs(['@ifc-lite/a', '--bogus']), /Unknown flag/);
    assert.throws(() => parseBootstrapArgs(['@ifc-lite/a', '@ifc-lite/b']), /extra positional/);
  });

  it('builds the exact minimal zero-dependency bootstrap manifest', () => {
    const manifest = buildBootstrapManifest('@ifc-lite/param-runtime');
    assert.deepEqual(manifest, {
      name: '@ifc-lite/param-runtime',
      version: BOOTSTRAP_VERSION,
      description: 'Initial bootstrap placeholder for npm Trusted Publishing',
      license: 'MPL-2.0',
      repository: {
        type: 'git',
        url: 'git+https://github.com/LTplus-AG/ifc-lite.git',
      },
    });
    assert.equal('dependencies' in manifest, false);
    assert.equal('devDependencies' in manifest, false);
    assert.equal('scripts' in manifest, false);
  });
});

describe('bootstrap-npm-package runBootstrap behavior', () => {
  it('--dry-run creates an isolated temp dir with ONLY placeholder package.json, prints manifest + commands, executes nothing, and cleans up', async () => {
    const logs = [];
    const executed = [];
    let inspectedDir = null;
    let inspectedEntries = null;
    let inspectedManifest = null;

    const result = await runBootstrap({
      pkg: '@ifc-lite/param-runtime',
      execute: false,
      fetchFn: async () => makeResponse(404),
      runCommand: (...args) => executed.push(args),
      log: (line) => logs.push(line),
      onTempDir: ({ dir, manifestPath }) => {
        inspectedDir = dir;
        inspectedEntries = readdirSync(dir);
        inspectedManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      },
    });

    assert.equal(result.mode, 'dry-run');
    assert.equal(result.verified, false);
    assert.deepEqual(executed, []);
    assert.deepEqual(inspectedEntries, ['package.json']);
    assert.deepEqual(inspectedManifest, buildBootstrapManifest('@ifc-lite/param-runtime'));
    assert.equal(existsSync(inspectedDir), false, 'temp dir must be cleaned up after dry-run');

    const output = logs.join('\n');
    assert.ok(output.includes('"version": "0.0.0-bootstrap"'));
    assert.ok(output.includes(publishCommand()));
    assert.ok(output.includes(trustCommand('@ifc-lite/param-runtime')));
  });

  it('--execute runs publish (in isolated temp dir) -> trust -> registry verification in strict order and cleans up', async () => {
    const events = [];
    let fetchCount = 0;
    let publishCwd = null;

    const result = await runBootstrap({
      pkg: '@ifc-lite/param-runtime',
      execute: true,
      verifyAttempts: 3,
      verifyDelayMs: 0,
      checkNpmTrust: () => {},
      sleepFn: async () => {},
      log: () => {},
      fetchFn: async (url) => {
        fetchCount++;
        events.push(`fetch#${fetchCount}:${url}`);
        // 1st call: initial 404 check. 2nd call: registry still propagating (404). 3rd call: live (200).
        return fetchCount <= 2 ? makeResponse(404) : makeResponse(200);
      },
      runCommand: (command, args, opts) => {
        events.push(`cmd:${command} ${args.join(' ')}`);
        if (args[0] === 'publish') {
          publishCwd = opts.cwd;
          assert.ok(publishCwd && existsSync(join(publishCwd, 'package.json')));
          assert.deepEqual(readdirSync(publishCwd), ['package.json']);
        }
      },
    });

    assert.equal(result.mode, 'execute');
    assert.equal(result.verified, true);
    assert.equal(existsSync(publishCwd), false, 'temp dir must be cleaned up after execute');
    assert.deepEqual(events, [
      'fetch#1:https://registry.npmjs.org/%40ifc-lite%2Fparam-runtime',
      'cmd:npm publish --access public --tag bootstrap',
      'cmd:npm trust github @ifc-lite/param-runtime --file release.yml --repo LTplus-AG/ifc-lite --env release-publish --allow-publish',
      'fetch#2:https://registry.npmjs.org/%40ifc-lite%2Fparam-runtime',
      'fetch#3:https://registry.npmjs.org/%40ifc-lite%2Fparam-runtime',
    ]);
  });

  it('aborts before npm trust and still cleans up temp dir if npm publish fails', async () => {
    const executed = [];
    let tempDirPath = null;
    await assert.rejects(
      () =>
        runBootstrap({
          pkg: '@ifc-lite/param-runtime',
          execute: true,
          checkNpmTrust: () => {},
          log: () => {},
          fetchFn: async () => makeResponse(404),
          onTempDir: ({ dir }) => {
            tempDirPath = dir;
          },
          runCommand: (command, args) => {
            executed.push([command, args]);
            throw new Error('2FA cancelled');
          },
        }),
      /2FA cancelled/,
    );
    assert.equal(executed.length, 1);
    assert.equal(executed[0][1][0], 'publish');
    assert.equal(existsSync(tempDirPath), false);
  });

  it('fails if post-publish verification never sees the package on npm', async () => {
    await assert.rejects(
      () =>
        runBootstrap({
          pkg: '@ifc-lite/param-runtime',
          execute: true,
          verifyAttempts: 2,
          verifyDelayMs: 0,
          checkNpmTrust: () => {},
          sleepFn: async () => {},
          log: () => {},
          fetchFn: async () => makeResponse(404),
          runCommand: () => {},
        }),
      /Post-publish verification failed/,
    );
  });

  it('refuses to bootstrap when package already exists (200) or registry errors (503) without --trust-only', async () => {
    const executed = [];
    await assert.rejects(
      () =>
        runBootstrap({
          pkg: '@ifc-lite/parser',
          execute: false,
          fetchFn: async () => makeResponse(200),
          runCommand: (...args) => executed.push(args),
          log: () => {},
        }),
      /already exists on npm.*--trust-only/,
    );
    await assert.rejects(
      () =>
        runBootstrap({
          pkg: '@ifc-lite/parser',
          execute: false,
          fetchFn: async () => makeResponse(503),
          sleepFn: async () => {},
          runCommand: (...args) => executed.push(args),
          log: () => {},
        }),
      /could not confirm HTTP 404/,
    );
    assert.deepEqual(executed, []);
  });

  it('supports --trust-only for already-published packages and refuses 404 packages', async () => {
    const logs = [];
    const dryRes = await runBootstrap({
      pkg: '@ifc-lite/parser',
      execute: false,
      trustOnly: true,
      fetchFn: async () => makeResponse(200),
      log: (line) => logs.push(line),
    });
    assert.equal(dryRes.mode, 'dry-run');
    assert.equal(dryRes.trustOnly, true);
    assert.deepEqual(dryRes.commands, [trustCommand('@ifc-lite/parser')]);
    assert.equal(logs.join('\n').includes('npm publish'), false);

    const executed = [];
    const execRes = await runBootstrap({
      pkg: '@ifc-lite/parser',
      execute: true,
      trustOnly: true,
      checkNpmTrust: () => {},
      fetchFn: async () => makeResponse(200),
      runCommand: (command, args) => executed.push(`${command} ${args.join(' ')}`),
      log: () => {},
    });
    assert.equal(execRes.mode, 'execute');
    assert.equal(execRes.verified, true);
    assert.deepEqual(executed, [trustCommand('@ifc-lite/parser')]);

    await assert.rejects(
      () =>
        runBootstrap({
          pkg: '@ifc-lite/param-runtime',
          execute: false,
          trustOnly: true,
          fetchFn: async () => makeResponse(404),
          log: () => {},
        }),
      /does not exist on npm yet \(HTTP 404\)/,
    );
  });

  it('CLI runs end-to-end offline against a local mock registry for --dry-run and rejects invalid args', async () => {
    const badRun = await runNodeAsync([SCRIPT_PATH, 'not-our-pkg']);
    assert.equal(badRun.status, 2);
    assert.match(badRun.stderr, /Invalid package name/);

    await withMockRegistryServer(
      () => 404,
      async (registryUrl) => {
        const dryRun = await runNodeAsync([SCRIPT_PATH, '@ifc-lite/param-runtime'], {
          ...process.env,
          NPM_REGISTRY_URL: registryUrl,
        });
        assert.equal(dryRun.status, 0);
        assert.match(dryRun.stdout, /"version": "0\.0\.0-bootstrap"/);
        assert.match(dryRun.stdout, /npm publish --access public --tag bootstrap/);
        assert.match(dryRun.stdout, /npm trust github @ifc-lite\/param-runtime/);
      },
    );
  });

  it('rejects private, nonexistent, and unlisted workspace packages before touching npm or commands', async () => {
    const fetchCalls = [];
    const executed = [];
    await assert.rejects(
      () =>
        runBootstrap({
          pkg: '@ifc-lite/provenance',
          execute: false,
          fetchFn: async (url) => {
            fetchCalls.push(url);
            return makeResponse(404);
          },
          runCommand: (...args) => executed.push(args),
          log: () => {},
        }),
      /marked private/,
    );
    await assert.rejects(
      () =>
        runBootstrap({
          pkg: '@ifc-lite/this-is-a-typo',
          execute: false,
          fetchFn: async (url) => {
            fetchCalls.push(url);
            return makeResponse(404);
          },
          runCommand: (...args) => executed.push(args),
          log: () => {},
        }),
      /no matching workspace package\.json/,
    );

    const workspaceDir = mkdtempSync(join(tmpdir(), 'ifc-lite-bootstrap-ws-'));
    try {
      mkdirSync(join(workspaceDir, 'packages/unlisted'), { recursive: true });
      mkdirSync(join(workspaceDir, 'scripts'), { recursive: true });
      writeFileSync(
        join(workspaceDir, 'packages/unlisted/package.json'),
        JSON.stringify({ name: '@ifc-lite/unlisted', version: '0.1.0' }),
        'utf8',
      );
      writeFileSync(
        join(workspaceDir, 'scripts/npm-trusted-publishers.json'),
        JSON.stringify({ packages: ['@ifc-lite/other'] }),
        'utf8',
      );
      assert.throws(
        () => assertBootstrapEligiblePackage('@ifc-lite/unlisted', workspaceDir),
        /not listed in scripts\/npm-trusted-publishers\.json/,
      );
      await assert.rejects(
        () =>
          runBootstrap({
            pkg: '@ifc-lite/unlisted',
            root: workspaceDir,
            execute: false,
            fetchFn: async (url) => {
              fetchCalls.push(url);
              return makeResponse(404);
            },
            runCommand: (...args) => executed.push(args),
            log: () => {},
          }),
        /not listed in scripts\/npm-trusted-publishers\.json/,
      );
    } finally {
      rmSync(workspaceDir, { recursive: true, force: true });
    }

    assert.deepEqual(fetchCalls, []);
    assert.deepEqual(executed, []);
  });

  it('preflights npm trust support before publishing on --execute', async () => {
    assert.throws(
      () =>
        checkNpmTrustCapability({
          probeCommand: (_cmd, args) =>
            args[0] === 'trust'
              ? { status: 1, stdout: '', stderr: 'Unknown command: "trust"' }
              : { status: 0, stdout: '10.9.8\n', stderr: '' },
        }),
      /installed npm \(10\.9\.8\) does not support `npm trust github` \(requires npm >= 11\.15\.0\)/,
    );

    assert.doesNotThrow(() =>
      checkNpmTrustCapability({
        probeCommand: () => ({
          status: 0,
          stdout: 'npm trust github <package> [--file <workflow>]',
          stderr: '',
        }),
      }),
    );

    const executed = [];
    let leakedDir = null;
    await assert.rejects(
      () =>
        runBootstrap({
          pkg: '@ifc-lite/param-runtime',
          execute: true,
          checkNpmTrust: () =>
            checkNpmTrustCapability({
              probeCommand: (_cmd, args) =>
                args[0] === 'trust'
                  ? { status: 1, stdout: '', stderr: 'Unknown command: "trust"' }
                  : { status: 0, stdout: '10.9.8\n', stderr: '' },
            }),
          fetchFn: async () => makeResponse(404),
          runCommand: (...args) => executed.push(args),
          onTempDir: ({ dir }) => {
            leakedDir = dir;
          },
          log: () => {},
        }),
      /does not support `npm trust github`/,
    );
    assert.deepEqual(executed, []);
    assert.equal(leakedDir, null);
  });

  it('cleans up temp dir immediately if writing placeholder manifest fails', () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'ifc-lite-bootstrap-fail-'));
    try {
      assert.throws(
        () =>
          createBootstrapTempDir('@ifc-lite/param-runtime', baseDir, () => {
            throw new Error('ENOSPC: disk full');
          }),
        /ENOSPC: disk full/,
      );
      assert.deepEqual(readdirSync(baseDir), []);
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  });
});
