/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unit tests for Rattle distribution, SHA-256 manifest verification,
 * verified release installation, cache discovery, and Docker container transport.
 */

import { createHash } from 'node:crypto';
import { spawnSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import {
  buildDockerRunArgs, DEFAULT_RATTLE_DOCKER_IMAGE, defaultRattleCacheDir, installRattleBinaries, locateRattleBinaries, parseSha256Sums,
  RattleExecutionError, RattleIntegrityError, RattleUnavailableError, resolveDockerImage, runDockerProgram,
  validateDockerImageRef, validateWithRattle, verifyRattleManifest,
  type DockerSpawnFn,
} from '../src/rattle/index.js';

const installed = locateRattleBinaries();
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

/** What `docker cp` does: writes the files of an image into a directory of this computer. */
function copyInto(directory: string, files: Record<string, string>): FakeSpawnSpec {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text);
  return {};
}

const sumsOf = (files: Record<string, string>) => Object.entries(files).map(([name, text]) => `${sha256(text)}  ${name}\n`).join('');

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

  it('says what the programs need and names only what anyone can download', () => {
    const empty = makeTempDir('rattle-nothing-');
    const missing = locateRattleBinaries(undefined, { ...linux, env: { HOME: empty } });
    const elsewhere = locateRattleBinaries(undefined, { platform: 'darwin', arch: 'arm64', env: {} });
    expect(missing.available || elsewhere.available).toBe(false);
    expect(missing.reason).toContain('https://github.com/LTplus-AG/ifc-rattle/releases/tag/');
    expect(missing.reason).toContain('--rattle-bin');
    expect(elsewhere.reason).toContain('darwin arm64');
    for (const { reason } of [missing, elsewhere]) {
      expect(reason).toContain('Linux on x86-64 with AVX2');
      // The message offers only the release download.
      expect(reason).not.toMatch(/rattle-linux-x64|docker|ghcr/i);
    }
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
    for (const unsafe of [
      'mvd', 'mvd/../FILE.mvdbin', 'mvd//FILE.mvdbin', 'mvd/FILE/OTHER.mvdbin', 'mvd/FILE.bin',
      'mvd/FILE.mvdbin.exe', 'mvd/file.mvdbin', 'mvd/FILE%2fOTHER.mvdbin', 'mvd\\FILE.mvdbin',
    ]) expect(() => parseSha256Sums(`${h1}  ${unsafe}`), unsafe).toThrow(RattleIntegrityError);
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
      'mvd/IFC2X3_CV_2_0.mvdbin': Buffer.from('VIEW-TABLE'),
    };
    const sumsText = Object.entries(artifacts)
      .map(([name, bytes]) => `${sha256(bytes)}  ${name}`)
      .join('\n') + '\n';
    const sumsBytes = Buffer.from(sumsText, 'utf8');
    const expectedSumsSha = sha256(sumsBytes);

    const mockFetch = (overrides: Record<string, Uint8Array> = {}): typeof globalThis.fetch =>
      async (input) => {
        const url = String(input);
        const name = url.slice('https://releases.example.com/rattle/v1/'.length);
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
    expect(result.installed).toHaveLength(4);
    const view = 'mvd/IFC2X3_CV_2_0.mvdbin';
    expect(readFileSync(join(destDir, view), 'utf8')).toBe('VIEW-TABLE');
    expect(statSync(join(destDir, view)).mode & 0o111).toBe(0);
    expect((await verifyRattleManifest(destDir, sumsText)).ok).toBe(true);
    await expect(installRattleBinaries({
      destDir, releaseUrl: 'https://releases.example.com/rattle/v1',
      expectedSha256: expectedSumsSha, fetch: mockFetch({ [view]: Buffer.from('damaged view') }), files: [view],
    })).rejects.toThrow(/Checksum mismatch for mvd/);
    expect(readFileSync(join(destDir, view), 'utf8')).toBe('VIEW-TABLE');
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

  it.skipIf(process.platform === 'win32')('refuses linked MVD directories and files', async () => {
    const destDir = makeTempDir('rattle-links-');
    const outside = makeTempDir('rattle-external-');
    const name = 'IFC4_QTO.mvdbin';
    const sums = `${sha256('view')}  mvd/${name}\n`;
    const releaseUrl = 'https://releases.example.com/rattle/v0.2.0';
    symlinkSync(outside, join(destDir, 'mvd'));
    await expect(installRattleBinaries({
      destDir, releaseUrl, expectedSha256: sha256(sums),
      fetch: async input => new Response(String(input) === `${releaseUrl}/SHA256SUMS` ? sums : 'view'),
    })).rejects.toThrow(RattleIntegrityError);
    expect(existsSync(join(outside, name))).toBe(false);
    writeFileSync(join(outside, name), 'view');
    await expect(verifyRattleManifest(destDir, sums)).rejects.toThrow(RattleIntegrityError);
    rmSync(join(destDir, 'mvd'));
    mkdirSync(join(destDir, 'mvd'));
    symlinkSync(join(outside, name), join(destDir, 'mvd', name));
    await expect(verifyRattleManifest(destDir, sums)).rejects.toThrow(RattleIntegrityError);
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
  const IMAGE = DEFAULT_RATTLE_DOCKER_IMAGE;

  it('pins DEFAULT_RATTLE_DOCKER_IMAGE to an explicit v0.3.0 release tag and never :latest', () => {
    expect(DEFAULT_RATTLE_DOCKER_IMAGE).toBe('ghcr.io/ltplus-ag/ifc-lite-rattle:v0.3.0');
    expect(DEFAULT_RATTLE_DOCKER_IMAGE).not.toMatch(/:latest$/);
    expect(DEFAULT_RATTLE_DOCKER_IMAGE).toMatch(/:v\d+\.\d+\.\d+$/);
  });

  it('builds strictly isolated docker run arguments and rejects flag injection', () => {
    expect(buildDockerRunArgs(IMAGE, 'ifc-certify')).toEqual([
      'run', '--rm', '-i', '--network=none', '--read-only', '--platform=linux/amd64', '--entrypoint=',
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
      'run', '--rm', '-i', '--network=none', '--read-only', '--platform=linux/amd64', '--entrypoint=',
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

    const programs = { 'ifc-parse': 'PARSE', 'ifc-check': 'CHECK', 'ifc-certify': 'CERTIFY' };
    const { calls, spawn } = createFakeSpawn((_cmd, args) => {
      if (args[0] === 'create') return { stdout: `${'c'.repeat(64)}\n` };
      if (args[0] === 'inspect') return { stdout: `sha256:${'d'.repeat(64)}\n` };
      if (args[0] === 'cp' && args[1].includes('/usr/local/bin')) return copyInto(args[2], programs);
      if (args[0] === 'cp') return { exitCode: 1, stderr: 'Error response from daemon: Could not find the file /usr/local/share/rattle in container cccc' };
      if (args[0] === 'rm') return {};
      const tool = args.at(-1);
      if (tool === '/usr/local/bin/ifc-parse') return { stdout: parseOut, exitCode: 0 };
      if (tool === '/usr/local/bin/ifc-check') return { stdout: '', exitCode: 0 };
      if (tool === '/usr/local/bin/ifc-certify') return { stdout: certifyOut, exitCode: 0 };
      return { exitCode: 127 };
    });

    const pinnedBytes = Buffer.from(sumsOf(programs), 'utf8');

    const report = await validateWithRattle(source, {
      dockerImage: IMAGE,
      dockerTransport: { spawn },
      verifySums: pinnedBytes,
      ordinaryChecks: false,
    });

    // The image has no rule tables, so two checks stay open and the file does not pass.
    expect(report).toMatchObject({ valid: false, findings: [], notEvaluated: [{ label: 'entity WHERE rules' }, { label: 'attribute value types' }] });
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
        'entity-where': 'not-installed',
        'attribute-type': 'not-installed',
      },
    });
    expect(report.attestation.binariesUsed).toEqual(expect.arrayContaining([
      { name: 'ifc-parse', sha256: sha256('PARSE') },
      { name: 'ifc-check', sha256: sha256('CHECK') },
      { name: 'ifc-certify', sha256: sha256('CERTIFY') },
    ]));
    // Every container invocation had --network=none, --read-only, and --platform=linux/amd64.
    const runs = calls.filter(call => call.args[0] === 'run');
    expect(runs).toHaveLength(3);
    for (const call of [...runs, ...calls.filter(call => call.args[0] === 'create')]) {
      expect(call.args).toContain('--network=none');
      expect(call.args).toContain('--read-only');
      expect(call.args).toContain('--platform=linux/amd64');
    }
  });
});

describe('the programs and rule tables of a Docker image', () => {
  const IMAGE = 'any:image';
  const CONTAINER = 'c'.repeat(64);
  const IMAGE_ID = `sha256:${'d'.repeat(64)}`;
  // A direction of length zero. ifc-certify accepts it; only ifc-where, with its table, finds the broken rule.
  const source = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;#1=IFCDIRECTION((0.,0.));ENDSEC;END-ISO-10303-21;";
  const record = source.indexOf('#1');
  const answers: Record<string, string> = {
    'ifc-parse': `R 1 ${record + 3} ${record + 15} ${record} ${source.indexOf('ENDSEC;END')}\n`,
    'ifc-check': '',
    'ifc-certify': 'CERTIFY 1\nS 1 0 0 0 2 0 0 0 0 0 0 0 0 0\nR 1 174 1 0 70 77 48 0\nI 125 1 0 1\nI 126 1 0 1\n',
    'ifc-where': 'V 0 1 0\n',
    'ifc-type': 'R 1 174 0 70 77 0 1\n',
  };
  const tables: Record<string, string> = {
    'ifc4.wherebin': 'WHERE TABLE;',
    'ifc4.where.json': '{"schema":"IFC4_ADD2_TC1","compiled":1,"total":1,"rules":[{"id":0,"name":"IFCDIRECTION.MagnitudeGreaterZero","ownerClass":175}]}',
    'ifc4.typebin': 'TYPE TABLE;',
  };
  const programs = Object.fromEntries(Object.keys(answers).map(name => [name, `PROGRAM ${name}`]));
  const all = { ...programs, ...tables };
  const docker = (override: Partial<Record<'create' | 'inspect' | 'cp' | 'rm', FakeSpawnSpec>> = {}, image = programs) => createFakeSpawn((_command, args) => {
    const command = args[0] as 'create' | 'inspect' | 'cp' | 'rm' | 'run';
    if (command !== 'run' && override[command]) return override[command];
    if (command === 'create') return { stdout: `${CONTAINER}\n` };
    if (command === 'inspect') return { stdout: `${IMAGE_ID}\n` };
    if (command === 'cp') return copyInto(args[2], args[1].includes('/usr/local/bin') ? image : tables);
    return command === 'run' ? { stdout: answers[args.at(-1)!.replace('/usr/local/bin/', '')] } : {};
  });
  const validate = ({ spawn }: { spawn: DockerSpawnFn }, sums?: string) =>
    validateWithRattle(source, { dockerImage: IMAGE, dockerTransport: { spawn }, ...(sums ? { verifySums: Buffer.from(sums) } : {}) });

  it('reach ifc-where and ifc-type, so that a broken rule is found', async () => {
    const fake = docker();
    const report = await validate(fake);
    expect(report.findings).toMatchObject([{ rule: 'IfcDirection.MagnitudeGreaterZero', instance: 1 }]);
    expect(report.attestation.checks).toMatchObject({ 'entity-where': 'complete', 'attribute-type': 'complete' });
    expect(report.attestation.bundlesUsed.map(({ name, sha256: hash }) => [name, hash]).sort())
      .toEqual(Object.entries(tables).map(([name, text]) => [name, sha256(text)]).sort());
    const request = (tool: string) => fake.calls.find(({ args }) => args.at(-1) === `/usr/local/bin/${tool}` && args[0] === 'run')?.stdin.toString();
    expect(request('ifc-where')).toBe(tables['ifc4.wherebin'] + source);
    expect(request('ifc-type')).toBe(tables['ifc4.typebin'] + source);
  });

  it('are copied from a container that never runs, and nothing is left behind', async () => {
    const fake = docker();
    await validate(fake);
    const [create, inspect, copyPrograms, copyTables, ...rest] = fake.calls.map(({ args }) => args);
    expect(create).toEqual(['create', '--network=none', '--read-only', '--platform=linux/amd64', IMAGE, '/usr/local/bin/ifc-schema-check']);
    expect(inspect).toEqual(['inspect', '--type=container', '--format={{.Image}}', CONTAINER]);
    expect(copyPrograms.slice(0, 2)).toEqual(['cp', `${CONTAINER}:/usr/local/bin/.`]);
    expect(copyTables.slice(0, 2)).toEqual(['cp', `${CONTAINER}:/usr/local/share/rattle/.`]);
    expect(rest).toContainEqual(['rm', CONTAINER]);
    expect(existsSync(copyPrograms[2]) || existsSync(copyTables[2])).toBe(false);
  });

  const started = ({ calls }: ReturnType<typeof docker>) => calls.filter(({ args }) => args[0] === 'run');

  it('are accepted when all of them match the pinned manifest', async () => {
    const { attestation } = await validate(docker(), sumsOf(all));
    expect(attestation.checks).toMatchObject({ 'entity-where': 'complete', 'attribute-type': 'complete' });
  });

  const without = (name: string) => Object.fromEntries(Object.entries(all).filter(([file]) => file !== name));
  it.each<[string, Record<string, string>, Record<string, string>, RegExp]>([
    ['a table has another hash', { ...all, 'ifc4.typebin': 'another table' }, programs, /checksum mismatch for ifc4\.typebin/],
    ['the manifest has another hash for a program', { ...all, 'ifc-certify': 'another program' }, programs, /checksum mismatch for ifc-certify/],
    ['the manifest does not list a program', without('ifc-where'), programs, /missing or unpinned ifc-where/],
    ['a program in the image was changed', all, { ...programs, 'ifc-check': 'changed' }, /checksum mismatch for ifc-check/],
  ])('stop the run before any program starts when %s', async (_name, manifest, image, message) => {
    const fake = docker({}, image);
    const run = validate(fake, sumsOf(manifest));
    await expect(run).rejects.toThrow(message);
    await expect(run).rejects.toBeInstanceOf(RattleIntegrityError);
    expect(started(fake)).toEqual([]);
  });

  it('are refused when a program is a link, whose target the image and this computer resolve differently', async () => {
    const fake = createFakeSpawn((_command, args) => {
      if (args[0] === 'create') return { stdout: CONTAINER };
      if (args[0] === 'inspect') return { stdout: IMAGE_ID };
      if (args[0] === 'cp') symlinkSync('/bin/sh', join(args[2], 'ifc-certify'));
      return {};
    });
    await expect(validate(fake)).rejects.toThrow(/ifc-certify in the Docker image is not a regular file/);
    expect(started(fake)).toEqual([]);
  });

  it('are named with hashes of their own bytes, with and without a manifest', async () => {
    for (const sums of [undefined, sumsOf(all)]) {
      const { attestation } = await validate(docker(), sums);
      expect(Object.fromEntries(attestation.binariesUsed.map(({ name, sha256: hash }) => [name, hash])))
        .toEqual(Object.fromEntries(Object.entries(programs).map(([name, text]) => [name, sha256(text)])));
    }
  });

  it('run from the image that was checked, also when its tag moves to another image', async () => {
    let tagged = IMAGE_ID;
    const fake = docker();
    const spawn: DockerSpawnFn = (command, args, options) => {
      // The tag moves as soon as the container for the check exists.
      if (args[0] === 'cp') tagged = `sha256:${'e'.repeat(64)}`;
      return fake.spawn(command, args.map(arg => (arg === IMAGE ? tagged : arg)), options);
    };
    const { attestation } = await validate({ spawn }, sumsOf(all));
    expect(attestation).toMatchObject({ dockerImage: IMAGE, dockerImageId: IMAGE_ID });
    expect(started(fake)).toHaveLength(5);
    // The last two arguments are the image and the program.
    for (const { args } of started(fake)) expect(args.at(-2)).toBe(IMAGE_ID);
  });

  it.each<[string, Parameters<typeof docker>[0], RegExp]>([
    ['the image cannot be pulled', { create: { exitCode: 125, stderr: 'pull access denied' } }, /create\) failed with exit status 125: pull access denied/],
    ['Docker gives no container id', { create: { stdout: 'something else' } }, /gave no container id/],
    ['Docker gives no image id', { inspect: { stdout: 'any:image' } }, /gave no image id/],
    ['the copy fails for another reason', { cp: { exitCode: 1, stderr: 'no space left on device' } }, /cp\) failed with exit status 1: no space left/],
  ])('give an error when %s', async (_name, override, message) => {
    const fake = docker(override);
    await expect(validate(fake)).rejects.toThrow(message);
    expect(fake.calls.filter(({ args }) => args[0] === 'run')).toEqual([]);
  });

  it.skipIf((!installed.binaries['ifc-schema-check'] && !installed.binaries['ifc-certify']) || Object.keys(installed.bundles).length < 6)('give the same report as the programs in a folder', async () => {
    // Not Docker: a script that answers its five commands with the installed programs.
    const script = join(makeTempDir('rattle-docker-'), 'docker');
    writeFileSync(script, [
      '#!/bin/sh', `dir='${installed.binDir}'`, 'for last; do :; done',
      `case $1 in create) echo ${CONTAINER};; inspect) echo ${IMAGE_ID};; cp) exec cp "$dir"/ifc* "$last";; run) exec "$dir/\${last##*/}";; esac`, '',
    ].join('\n'));
    chmodSync(script, 0o755);
    const corpus = (file: string) => readFileSync(fileURLToPath(new URL(`../parity/corpus/${file}.ifc`, import.meta.url)));
    for (const [file, valid] of [['base-ifc4', true], ['broken/wall-userdefined-without-objecttype', false]] as const) {
      const container = await validateWithRattle(corpus(file), { dockerImage: IMAGE, dockerTransport: { dockerBin: script } });
      const local = await validateWithRattle(corpus(file), { binDir: installed.binDir });
      const { transport: _t, dockerImage: _i, dockerImageId: _d, ...attestation } = container.attestation;
      expect(local.attestation).toMatchObject(attestation);
      expect({ valid: container.valid, findings: container.findings }).toEqual({ valid, findings: local.findings });
    }
  }, 60_000);

  it('keep their verdict when the container cannot be removed', async () => {
    expect((await validate(docker({ rm: { exitCode: 1, stderr: 'busy' } }))).findings).toHaveLength(1);
  });

  it('runs a Docker image with ifc-schema-check and matching verifySums', async () => {
    const newAnswers: Record<string, string> = {
      'ifc-parse': answers['ifc-parse'],
      'ifc-check': answers['ifc-check'],
      'ifc-schema-check': answers['ifc-certify'],
      'ifc-where': answers['ifc-where'],
      'ifc-type': answers['ifc-type'],
    };
    const newPrograms = Object.fromEntries(Object.keys(newAnswers).map(name => [name, `PROGRAM ${name}`]));
    const fake = createFakeSpawn((_command, args) => {
      const cmd = args[0] as 'create' | 'inspect' | 'cp' | 'rm' | 'run';
      if (cmd === 'create') return { stdout: `${CONTAINER}\n` };
      if (cmd === 'inspect') return { stdout: `${IMAGE_ID}\n` };
      if (cmd === 'cp') return copyInto(args[2], args[1].includes('/usr/local/bin') ? newPrograms : tables);
      return cmd === 'run' ? { stdout: newAnswers[args.at(-1)!.replace('/usr/local/bin/', '')] } : {};
    });
    const report = await validateWithRattle(source, {
      dockerImage: IMAGE,
      dockerTransport: { spawn: fake.spawn },
      verifySums: Buffer.from(sumsOf({ ...newPrograms, ...tables })),
    });
    expect(report.findings).toMatchObject([{ rule: 'IfcDirection.MagnitudeGreaterZero', instance: 1 }]);
    expect(report.attestation.binariesUsed.map(b => b.name).sort()).toEqual(['ifc-check', 'ifc-parse', 'ifc-schema-check', 'ifc-type', 'ifc-where']);
  });

  it.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('accepts ifc-schema-check and ifc-certify locally with matching verifySums, and refuses cross-version mismatch', async () => {
    const cleanStep = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;#1=IFCDIRECTION((1.,0.));ENDSEC;END-ISO-10303-21;";
    const okCertify = '#!/bin/sh\n/bin/cat > /dev/null\necho "CERTIFY 1"\necho "S 1 0 0 0 0 0 0 0 0 0 0 0 0 0"\necho "R 1 174 1 0 70 77 48 0"\n';
    const okParse = '#!/bin/sh\n/bin/cat > /dev/null\necho "R 1 57 69 54 78"\n';
    const okCheck = '#!/bin/sh\n/bin/cat > /dev/null\nexit 0\n';

    const makeDir = (unified: 'ifc-schema-check' | 'ifc-certify') => {
      const dir = makeTempDir(`rattle-${unified}-`);
      const files: Record<string, string> = { 'ifc-parse': okParse, 'ifc-check': okCheck, [unified]: okCertify };
      for (const [name, content] of Object.entries(files)) {
        const file = join(dir, name);
        writeFileSync(file, content);
        chmodSync(file, 0o755);
      }
      const sums = Buffer.from(Object.entries(files).map(([name, content]) => `${sha256(content)}  ${name}\n`).join(''));
      return { dir, sums };
    };

    const v030 = makeDir('ifc-schema-check');
    const v020 = makeDir('ifc-certify');

    const r3 = await validateWithRattle(cleanStep, { binDir: v030.dir, verifySums: v030.sums, ordinaryChecks: false });
    expect(r3.attestation.binariesUsed.map(b => b.name).sort()).toEqual(['ifc-check', 'ifc-parse', 'ifc-schema-check']);

    const r2 = await validateWithRattle(cleanStep, { binDir: v020.dir, verifySums: v020.sums, ordinaryChecks: false });
    expect(r2.attestation.binariesUsed.map(b => b.name).sort()).toEqual(['ifc-certify', 'ifc-check', 'ifc-parse']);

    await expect(validateWithRattle(cleanStep, { binDir: v020.dir, verifySums: v030.sums, ordinaryChecks: false }))
      .rejects.toThrow(/missing or unpinned ifc-certify/);
    await expect(validateWithRattle(cleanStep, { binDir: v030.dir, verifySums: v020.sums, ordinaryChecks: false }))
      .rejects.toThrow(/missing or unpinned ifc-schema-check/);
  });
});

describe('a program that cannot be started', () => {
  // In a process of its own: a timer that outlives the error keeps that process alive, and nothing in it can see that.
  const validateInOwnProcess = (options: string) => spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', `
    import { validateWithRattle } from './src/rattle/index.ts';
    const source = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;#1=IFCDIRECTION((1.,0.));ENDSEC;END-ISO-10303-21;";
    await validateWithRattle(source, ${options}).catch(error => console.log(error.name));
  `], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', timeout: 20_000 });

  it('ends at once when Docker is missing', () => {
    const { stdout, signal, stderr } = validateInOwnProcess("{ dockerImage: 'any:image', dockerTransport: { dockerBin: 'no-such-docker' } }");
    expect({ stdout: stdout.trim(), signal }, stderr).toEqual({ stdout: 'RattleUnavailableError', signal: null });
  }, 30_000);

  it.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('ends at once when a local program does not start', () => {
    const dir = makeTempDir('rattle-no-interpreter-');
    populateCoreBinaries(dir, { 'ifc-check': '#!/no/such/interpreter\n' });
    const { stdout, signal, stderr } = validateInOwnProcess(`{ binDir: ${JSON.stringify(dir)} }`);
    expect({ stdout: stdout.trim(), signal }, stderr).toEqual({ stdout: 'RattleExecutionError', signal: null });
  }, 30_000);
});
