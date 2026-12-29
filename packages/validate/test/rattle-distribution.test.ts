/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unit tests for Rattle distribution, SHA-256 manifest verification,
 * verified release installation, cache discovery, and Docker container transport.
 */

import { createHash } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import {
  buildDockerRunArgs, defaultRattleCacheDir, installRattleBinaries, locateRattleBinaries, parseSha256Sums,
  RattleExecutionError, RattleIntegrityError, RattleUnavailableError, resolveDockerImage, runDockerProgram,
  validateDockerImageRef, validateWithRattle, verifyRattleManifest,
  type DockerSpawnFn,
} from '../src/rattle/index.js';

const temporary: string[] = [];
afterAll(() => temporary.forEach(dir => rmSync(dir, { recursive: true, force: true })));

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

function sha256(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

function populateCoreBinaries(dir: string, extra: Record<string, string> = {}): void {
  mkdirSync(dir, { recursive: true });
  for (const name of ['ifc-parse', 'ifc-check', 'ifc-certify']) {
    const file = join(dir, name);
    writeFileSync(file, extra[name] ?? '#!/bin/sh\n/bin/cat > /dev/null\nexit 0\n');
    chmodSync(file, 0o755);
  }
}

interface FakeSpawnSpec {
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  killed?: boolean;
  error?: NodeJS.ErrnoException;
}

function createFakeSpawn(responder: (command: string, args: readonly string[], stdin: Buffer) => FakeSpawnSpec): {
  calls: Array<{ command: string; args: readonly string[]; stdin: Buffer }>;
  spawn: DockerSpawnFn;
} {
  const calls: Array<{ command: string; args: readonly string[]; stdin: Buffer }> = [];
  const spawn: DockerSpawnFn = (command, args) => {
    const child = new EventEmitter() as ChildProcess & { killed: boolean };
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    Object.assign(child, { stdin, stdout, stderr, killed: false });

    const inputChunks: Buffer[] = [];
    stdin.on('data', (chunk: Buffer) => inputChunks.push(chunk));
    stdin.on('finish', () => {
      const stdinBuf = Buffer.concat(inputChunks);
      calls.push({ command, args, stdin: stdinBuf });
      const spec = responder(command, args, stdinBuf);
      queueMicrotask(() => {
        if (spec.error) {
          child.emit('error', spec.error);
          return;
        }
        if (spec.stdout) stdout.end(Buffer.from(spec.stdout));
        else stdout.end();
        if (spec.stderr) stderr.end(Buffer.from(spec.stderr));
        else stderr.end();
        if (spec.killed) child.killed = true;
        child.emit('close', spec.exitCode !== undefined ? spec.exitCode : 0, spec.signal ?? null);
      });
    });

    return child;
  };
  return { calls, spawn };
}

describe('locateRattleBinaries discovery precedence', () => {
  const linux = { platform: 'linux', arch: 'x64' };

  it('discovers ~/.cache/ifc-lite/rattle-bin and XDG_CACHE_HOME automatically', () => {
    const home = makeTempDir('rattle-home-');
    const cacheDir = join(home, '.cache', 'ifc-lite', 'rattle-bin');
    populateCoreBinaries(cacheDir);

    expect(defaultRattleCacheDir({ env: { HOME: home } })).toBe(cacheDir);
    const found = locateRattleBinaries(undefined, { ...linux, env: { HOME: home } });
    expect(found).toMatchObject({ available: true, binDir: cacheDir, source: 'cache' });

    const xdg = makeTempDir('rattle-xdg-');
    const xdgBin = join(xdg, 'ifc-lite', 'rattle-bin');
    populateCoreBinaries(xdgBin);
    const foundXdg = locateRattleBinaries(undefined, { ...linux, env: { HOME: home, XDG_CACHE_HOME: xdg } });
    expect(foundXdg).toMatchObject({ available: true, binDir: xdgBin, source: 'cache' });
  });

  it('prefers explicitDir over IFC_LITE_RATTLE_BIN and IFC_LITE_RATTLE_BIN over cache', () => {
    const home = makeTempDir('rattle-prec-home-');
    populateCoreBinaries(join(home, '.cache', 'ifc-lite', 'rattle-bin'));
    const envDir = makeTempDir('rattle-prec-env-');
    populateCoreBinaries(envDir);
    const explicitDir = makeTempDir('rattle-prec-explicit-');
    populateCoreBinaries(explicitDir);

    const envFound = locateRattleBinaries(undefined, { ...linux, env: { HOME: home, IFC_LITE_RATTLE_BIN: envDir } });
    expect(envFound).toMatchObject({ available: true, binDir: envDir, source: 'env' });

    const explicitFound = locateRattleBinaries(explicitDir, { ...linux, env: { HOME: home, IFC_LITE_RATTLE_BIN: envDir } });
    expect(explicitFound).toMatchObject({ available: true, binDir: explicitDir, source: 'explicit' });
  });

  it('advises --rattle-docker on macOS and Windows hosts', () => {
    const mac = locateRattleBinaries(undefined, { platform: 'darwin', arch: 'arm64', env: {} });
    expect(mac.available).toBe(false);
    expect(mac.reason).toContain('--rattle-docker');
    expect(mac.reason).toContain('IFC_LITE_RATTLE_DOCKER');
  });
});

describe('SHA256SUMS manifest verification and verified installer', () => {
  it('parses valid SHA256SUMS and rejects malformed, duplicate, or traversal entries', () => {
    const h1 = 'a'.repeat(64);
    const h2 = 'b'.repeat(64);
    expect(parseSha256Sums(`# comment\n${h1}  ifc-certify\n${h2} *ifc4.wherebin\n`)).toEqual([
      { sha256: h1, file: 'ifc-certify' },
      { sha256: h2, file: 'ifc4.wherebin' },
    ]);
    expect(() => parseSha256Sums(`${h1}  ../evil`)).toThrow(RattleIntegrityError);
    expect(() => parseSha256Sums(`${h1}  sub/dir`)).toThrow(RattleIntegrityError);
    expect(() => parseSha256Sums('not-a-hash  ifc-certify')).toThrow(RattleIntegrityError);
    expect(() => parseSha256Sums(`${h1}  ifc-certify\n${h2}  ifc-certify`)).toThrow(RattleIntegrityError);
  });

  it('verifies intact files and flags tampered, missing, or unpinned files', async () => {
    const dir = makeTempDir('rattle-sums-');
    writeFileSync(join(dir, 'ifc-certify'), 'verified-binary');
    writeFileSync(join(dir, 'ifc4.wherebin'), 'where-bundle');
    const sums = `${sha256('verified-binary')}  ifc-certify\n${sha256('where-bundle')}  ifc4.wherebin\n`;

    const ok = await verifyRattleManifest(dir, sums, { requiredFiles: ['ifc-certify', 'ifc4.wherebin'] });
    expect(ok).toMatchObject({ ok: true, mismatched: [], missing: [] });
    expect(ok.verified).toHaveLength(2);

    const unpinned = await verifyRattleManifest(dir, sums, { requiredFiles: ['ifc-certify', 'ifc-parse'] });
    expect(unpinned).toMatchObject({ ok: false, missing: ['ifc-parse'] });

    writeFileSync(join(dir, 'ifc-certify'), 'tampered-binary');
    const tampered = await verifyRattleManifest(dir, sums);
    expect(tampered.ok).toBe(false);
    expect(tampered.mismatched).toEqual([{
      file: 'ifc-certify',
      expected: sha256('verified-binary'),
      actual: sha256('tampered-binary'),
    }]);
  });

  it('installs verified binaries atomically and refuses tampered manifests or artifacts', async () => {
    const artifacts: Record<string, Uint8Array> = {
      'ifc-certify': Buffer.from('#!/bin/sh\nexit 0\n'),
      'ifc4.wherebin': Buffer.from('WHERE-BYTECODE'),
      'ifc4.typebin': Buffer.from('TYPE-TABLE'),
    };
    const sumsText = Object.entries(artifacts)
      .map(([name, bytes]) => `${sha256(bytes)}  ${name}`)
      .join('\n') + '\n';
    const sumsBytes = Buffer.from(sumsText, 'utf8');
    const expectedSumsSha = sha256(sumsBytes);

    const mockFetch = (overrides: Record<string, Uint8Array> = {}): typeof globalThis.fetch =>
      async (input) => {
        const url = String(input);
        const name = url.slice(url.lastIndexOf('/') + 1);
        const data = overrides[name] ?? (name === 'SHA256SUMS' ? sumsBytes : artifacts[name]);
        if (!data) return new Response('not found', { status: 404 });
        return new Response(new Uint8Array(data), { status: 200 });
      };

    const destDir = join(makeTempDir('rattle-install-'), 'rattle-bin');
    const result = await installRattleBinaries({
      destDir,
      releaseUrl: 'https://releases.example.com/rattle/v1',
      expectedSha256: expectedSumsSha,
      fetch: mockFetch(),
    });
    expect(result.destDir).toBe(destDir);
    expect(result.manifestSha256).toBe(expectedSumsSha);
    expect(result.installed).toHaveLength(3);
    expect(statSync(join(destDir, 'ifc-certify')).mode & 0o111).not.toBe(0);
    expect(readFileSync(join(destDir, 'ifc4.wherebin'), 'utf8')).toBe('WHERE-BYTECODE');
    expect(readFileSync(join(destDir, 'SHA256SUMS'), 'utf8')).toBe(sumsText);

    // Refuses manifest mismatch before touching destDir.
    const badManifestDest = join(makeTempDir('rattle-bad-manifest-'), 'rattle-bin');
    await expect(installRattleBinaries({
      destDir: badManifestDest,
      releaseUrl: 'https://releases.example.com/rattle/v1',
      expectedSha256: '0'.repeat(64),
      fetch: mockFetch(),
    })).rejects.toThrow(RattleIntegrityError);
    expect(existsSync(badManifestDest)).toBe(false);

    // Refuses tampered binary without leaving any file in destDir.
    const tamperedDest = join(makeTempDir('rattle-tampered-'), 'rattle-bin');
    await expect(installRattleBinaries({
      destDir: tamperedDest,
      releaseUrl: 'https://releases.example.com/rattle/v1',
      expectedSha256: expectedSumsSha,
      fetch: mockFetch({ 'ifc-certify': Buffer.from('EVIL') }),
    })).rejects.toThrow(/Checksum mismatch for ifc-certify/);
    expect(existsSync(tamperedDest)).toBe(false);

    // Refuses plain HTTP on non-loopback hosts.
    await expect(installRattleBinaries({
      destDir: tamperedDest,
      releaseUrl: 'http://releases.example.com/rattle/v1',
      expectedSha256: expectedSumsSha,
      fetch: mockFetch(),
    })).rejects.toThrow(/https/);
  });

  it('refuses to execute local binaries when verifySums fails', async () => {
    const dir = makeTempDir('rattle-verify-local-');
    const marker = join(dir, 'executed.txt');
    populateCoreBinaries(dir, {
      'ifc-parse': `#!/bin/sh\necho ran > ${JSON.stringify(marker)}\nexit 0\n`,
    });
    const wrongSums = Buffer.from(`${'0'.repeat(64)}  ifc-parse\n${'0'.repeat(64)}  ifc-check\n${'0'.repeat(64)}  ifc-certify\n`);
    const source = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;#1=IFCDIRECTION((1.,0.));ENDSEC;END-ISO-10303-21;";

    await expect(validateWithRattle(source, { binDir: dir, verifySums: wrongSums })).rejects.toBeInstanceOf(RattleIntegrityError);
    expect(existsSync(marker)).toBe(false);
  });
});

describe('Docker container transport', () => {
  const IMAGE = 'ghcr.io/ltplus-ag/ifc-lite-rattle:latest';

  it('builds strictly isolated docker run arguments and rejects flag injection', () => {
    expect(buildDockerRunArgs(IMAGE, 'ifc-certify')).toEqual([
      'run', '--rm', '-i', '--network=none', '--read-only', '--platform=linux/amd64',
      IMAGE, '/usr/local/bin/ifc-certify',
    ]);
    expect(resolveDockerImage(undefined, { IFC_LITE_RATTLE_DOCKER: IMAGE })).toBe(IMAGE);
    expect(resolveDockerImage('custom:1', { IFC_LITE_RATTLE_DOCKER: IMAGE })).toBe('custom:1');
    expect(() => validateDockerImageRef('--privileged')).toThrow(RattleExecutionError);
    expect(() => validateDockerImageRef('img with spaces')).toThrow(RattleExecutionError);
    expect(() => validateDockerImageRef('   ')).toThrow(RattleExecutionError);
  });

  it('pipes stdin, checks exit status, maps ENOENT to RattleUnavailableError, and handles timeout', async () => {
    const { calls, spawn } = createFakeSpawn((_cmd, args, stdin) => {
      const tool = args.at(-1);
      if (tool === '/usr/local/bin/ifc-parse') return { stdout: `ECHO:${stdin.toString('utf8')}`, exitCode: 0 };
      if (tool === '/usr/local/bin/ifc-check') return { exitCode: 125, stderr: 'daemon not running' };
      if (tool === '/usr/local/bin/ifc-rel') return { exitCode: null, killed: true };
      return { error: Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' }) };
    });

    const ok = await runDockerProgram(IMAGE, 'ifc-parse', [Buffer.from('hello '), Buffer.from('ifc')], [0], 5_000, { spawn });
    expect(ok.status).toBe(0);
    expect(ok.stdout.toString('utf8')).toBe('ECHO:hello ifc');
    expect(calls[0].command).toBe('docker');
    expect(calls[0].args).toEqual([
      'run', '--rm', '-i', '--network=none', '--read-only', '--platform=linux/amd64',
      IMAGE, '/usr/local/bin/ifc-parse',
    ]);

    await expect(runDockerProgram(IMAGE, 'ifc-check', [Buffer.from('x')], [0, 1], 5_000, { spawn }))
      .rejects.toThrow(/exit status 125.*daemon not running/);

    await expect(runDockerProgram(IMAGE, 'ifc-rel', [Buffer.from('x')], [0], 1_000, { spawn }))
      .rejects.toThrow(/did not finish within 1000 ms/);

    await expect(runDockerProgram(IMAGE, 'ifc-place', [Buffer.from('x')], [0], 5_000, { spawn }))
      .rejects.toBeInstanceOf(RattleUnavailableError);
  });

  it('validates an IFC file end-to-end through Docker transport and records transport attestation', async () => {
    const source = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;#1=IFCDIRECTION((1.,0.));ENDSEC;END-ISO-10303-21;";
    const recStart = source.indexOf('#1');
    const recEnd = source.indexOf('ENDSEC;END');
    const parseOut = `R 1 ${recStart + 3} ${recStart + 15} ${recStart} ${recEnd}\n`;
    const certifyOut = [
      'CERTIFY 1',
      'S 1 0 0 0 0 0 0 0 0 0 0 0 0 0',
      'R 1 174 1 0 5 6 48 0',
      'J 0',
      '',
    ].join('\n');

    const { calls, spawn } = createFakeSpawn((_cmd, args) => {
      const tool = args.at(-1);
      if (tool === '/usr/local/bin/ifc-parse') return { stdout: parseOut, exitCode: 0 };
      if (tool === '/usr/local/bin/ifc-check') return { stdout: '', exitCode: 0 };
      if (tool === '/usr/local/bin/ifc-certify') return { stdout: certifyOut, exitCode: 0 };
      return { exitCode: 127 };
    });

    const pinned = [
      `${'1'.repeat(64)}  ifc-parse`,
      `${'2'.repeat(64)}  ifc-check`,
      `${'3'.repeat(64)}  ifc-certify`,
    ].join('\n') + '\n';
    const pinnedBytes = Buffer.from(pinned, 'utf8');

    const report = await validateWithRattle(source, {
      dockerImage: IMAGE,
      dockerTransport: { spawn },
      verifySums: pinnedBytes,
    });

    expect(report.valid).toBe(true);
    expect(report.attestation).toMatchObject({
      engine: 'rattle',
      transport: 'docker',
      dockerImage: IMAGE,
      manifestSha256: sha256(pinnedBytes),
      schemaFamily: 'IFC4',
      checks: {
        integrity: 'complete',
        'field-ledger': 'complete',
        'shape-wr11': 'complete',
        inverse: 'complete',
        unique: 'complete',
        'single-project': 'complete',
        placement: 'complete',
      },
    });
    expect(report.attestation.binariesUsed).toEqual(expect.arrayContaining([
      { name: 'ifc-parse', sha256: '1'.repeat(64) },
      { name: 'ifc-check', sha256: '2'.repeat(64) },
      { name: 'ifc-certify', sha256: '3'.repeat(64) },
    ]));
    // Every container invocation had --network=none, --read-only, and --platform=linux/amd64.
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.args).toContain('--network=none');
      expect(call.args).toContain('--read-only');
      expect(call.args).toContain('--platform=linux/amd64');
    }
  });
});
