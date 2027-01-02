/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14675: an install in the window between the npm publish and the upload of
 * the server archives gets the previous server. Later starts must replace it.
 *
 * Real files, real archives and checksums, and a real local HTTP server in
 * place of github.com. The clock and the two time limits of an attempt are fake,
 * so no test waits. All other timers stay real: fetch itself needs them.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pkg = vi.hoisted(() => ({ root: '' }));

// binary.ts finds its package folder, and with it the cache, through its own URL.
vi.mock('url', async (importOriginal) => ({
  ...(await importOriginal<typeof import('url')>()),
  fileURLToPath: () => `${pkg.root}/dist/binary.js`,
}));

const VERSION = '5.0.2';
const OLDER = '5.0.1';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

let binary: typeof import('../src/binary.js');
let server: Server;
let origin: string;
let offline: boolean;
/** What the fake github.com serves, by path; anything else is a 404. */
let routes: Map<string, Handler>;
let requests: string[];
let warnings: string[];
let cacheDir: string;
let archiveName: string;

/** A real archive holding a "server" that prints its version. */
function makeArchive(version: string): Buffer {
  const dir = mkdtempSync(join(pkg.root, 'build-'));
  const name = binary.getBinaryInfo().platform.binaryName;
  writeFileSync(join(dir, name), `#!/bin/sh\necho ${version}\n`);
  execFileSync('tar', ['-czf', 'out.tar.gz', name], { cwd: dir });
  return readFileSync(join(dir, 'out.tar.gz'));
}

const assetPath = (version: string) => `/LTplus-AG/ifc-lite/releases/download/server-v${version}/${archiveName}`;

function publish(version: string, checksumOf?: Buffer): void {
  const archive = makeArchive(version);
  const digest = createHash('sha256').update(checksumOf ?? archive).digest('hex');
  routes.set(assetPath(version), (_req, res) => {
    res.writeHead(200, { 'content-length': archive.length });
    res.end(archive);
  });
  routes.set(`${assetPath(version)}.sha256`, (_req, res) => res.end(`${digest}  ${archiveName}\n`));
}

/** The server a start would run, by its own account. */
const runningVersion = (path: string) => execFileSync(path, { encoding: 'utf8' }).trim();
const versionFile = () => readFileSync(join(cacheDir, 'version.txt'), 'utf8');
// @source-text-assertion-ok filters folder names, reads no file
const stagingDirs = () => readdirSync(cacheDir).filter((name) => name.startsWith('staging-'));
const exactRequests = () => requests.filter((path) => path === assetPath(VERSION)).length;
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

/** The attempt's own time limits (5 s to answer, 60 s in all), fired by `elapse` instead of by waiting. */
const ANSWER_LIMIT = 5_000;
const ATTEMPT_LIMIT = 60_000;
const pending = new Map<object, { due: number; fire: () => void }>();
let elapsed: number;

function fakeLimits(): void {
  const { setTimeout: realSet, clearTimeout: realClear } = globalThis;
  pending.clear();
  elapsed = 0;
  vi.stubGlobal('setTimeout', (callback: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
    const fire = () => callback(...args);
    if (ms !== ANSWER_LIMIT && ms !== ATTEMPT_LIMIT) return realSet(fire, ms);
    const timer = {};
    pending.set(timer, { due: elapsed + ms, fire });
    return timer;
  });
  vi.stubGlobal('clearTimeout', (timer?: NodeJS.Timeout) => {
    if (!timer || !pending.delete(timer)) realClear(timer);
  });
}

function elapse(ms: number): void {
  elapsed += ms;
  for (const [timer, { due, fire }] of pending) {
    if (due <= elapsed && pending.delete(timer)) fire();
  }
}

async function start(): Promise<string> {
  warnings.length = 0;
  return runningVersion(await binary.ensureBinary());
}

describe.skipIf(process.platform === 'win32')('starting with an older fallback server (#14675)', () => {
  beforeAll(async () => {
    pkg.root = mkdtempSync(join(tmpdir(), 'server-bin-'));
    writeFileSync(join(pkg.root, 'package.json'), JSON.stringify({ version: VERSION }));
    binary = await import('../src/binary.js');
    ({ cacheDir } = binary.getBinaryInfo());
    ({ archiveName } = binary.getBinaryInfo().platform);
    expect(cacheDir.startsWith(pkg.root)).toBe(true);

    server = createServer((req, res) => {
      const path = (req.url ?? '').split('?')[0];
      requests.push(path);
      const handler = routes.get(path);
      if (handler) handler(req, res);
      else res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(pkg.root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      // Port 1 refuses connections, which is what an offline machine sees.
      realFetch(url.replace(/^https:\/\/(api\.)?github\.com/, offline ? 'http://127.0.0.1:1' : origin), init));
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    fakeLimits();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    warnings = [];
    vi.spyOn(console, 'warn').mockImplementation((text: string) => void warnings.push(text));
    offline = false;
    requests = [];
    routes = new Map();

    // Install during the gap: only the older release has archives.
    publish(OLDER);
    const url = (name: string) => `https://github.com/LTplus-AG/ifc-lite/releases/download/server-v${OLDER}/${name}`;
    routes.set('/repos/LTplus-AG/ifc-lite/releases', (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify([{
        tag_name: `server-v${OLDER}`,
        assets: [archiveName, `${archiveName}.sha256`].map((name) => ({ name, browser_download_url: url(name) })),
      }]));
    });
    rmSync(cacheDir, { recursive: true, force: true });
    await binary.downloadBinary();
    expect(versionFile()).toBe(`${VERSION}\nfallback ${OLDER}\n`);
    requests.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('archive missing, then available: a later start runs the right server', async () => {
    expect(await start()).toBe(OLDER);
    expect(warnings.join('\n')).toMatch(/server-v5\.0\.2 has no binary for this platform yet/);

    publish(VERSION);
    advance(11 * MINUTE);
    expect(await start()).toBe(VERSION);
    expect(warnings).toEqual([]);
    expect(versionFile()).toBe(VERSION);
    expect(readdirSync(cacheDir).sort()).toEqual([binary.getBinaryInfo().platform.binaryName, 'version.txt'].sort());

    // Settled: no further request.
    requests.length = 0;
    advance(DAY);
    expect(await start()).toBe(VERSION);
    expect(requests).toEqual([]);
  });

  it('offline: starts with the older server and says why', async () => {
    offline = true;
    expect(await start()).toBe(OLDER);
    expect(warnings.join('\n')).toMatch(/v5\.0\.2 could not be fetched: .+ The first start after .+Z tries again/);

    offline = false;
    publish(VERSION);
    advance(11 * MINUTE);
    expect(await start()).toBe(VERSION);
  });

  it('download breaks off halfway: the older server is untouched and still runs', async () => {
    const archive = makeArchive(VERSION);
    routes.set(assetPath(VERSION), (_req, res) => {
      res.writeHead(200, { 'content-length': archive.length });
      res.write(archive.subarray(0, archive.length / 2), () => res.destroy());
    });
    expect(await start()).toBe(OLDER);
    expect(versionFile()).toBe(`${VERSION}\nfallback ${OLDER}\n`);
    expect(stagingDirs()).toEqual([]);

    // The same through the manual download command.
    await expect(binary.downloadBinary()).rejects.toThrow();
    expect(runningVersion(binary.getBinaryPath())).toBe(OLDER);
    expect(stagingDirs()).toEqual([]);

    publish(VERSION);
    advance(11 * MINUTE);
    expect(await start()).toBe(VERSION);
  });

  it('archive never comes: attempts thin out to one a day', async () => {
    const waits = [10, 20, 40, 80, 160, 320, 640, 1280, 1440, 1440, 1440].map((minutes) => minutes * MINUTE);
    await binary.ensureBinary();
    for (const [i, wait] of waits.entries()) {
      expect(exactRequests()).toBe(i + 1);
      advance(wait - 1);
      await binary.ensureBinary();
      expect(exactRequests()).toBe(i + 1);
      advance(1);
      await binary.ensureBinary();
    }
    expect(exactRequests()).toBe(waits.length + 1);
    expect(runningVersion(binary.getBinaryPath())).toBe(OLDER);
    // Every start in between still names the reason.
    expect(warnings.at(-1)).toMatch(/has no binary for this platform yet/);
  });

  it.each([
    ['wrong', () => publish(VERSION, Buffer.from('other bytes')), /Checksum verification failed/],
    ['missing', () => { publish(VERSION); routes.delete(`${assetPath(VERSION)}.sha256`); }, /No SHA-256 checksum is available/],
  ])('%s checksum: keeps the older server and says why', async (_name, arrange, reason) => {
    arrange();
    expect(await start()).toBe(OLDER);
    // @source-text-assertion-ok the warning a start prints, not file text
    expect(warnings.join('\n')).toMatch(reason);
    expect(versionFile()).toBe(`${VERSION}\nfallback ${OLDER}\n`);
  });

  it('leaves no time limit running after a start', async () => {
    await start();
    publish(VERSION);
    advance(11 * MINUTE);
    await start();
    expect(pending.size).toBe(0);
  });

  it('no answer: gives up after 5 seconds and closes the connection', async () => {
    let closed!: Promise<unknown>;
    const asked = new Promise<void>((resolve) => {
      routes.set(assetPath(VERSION), (req) => {
        closed = new Promise((done) => req.socket.once('close', done));
        resolve();
      });
    });
    const started = start();
    await asked;
    elapse(5_000);
    expect(await started).toBe(OLDER);
    expect(warnings.join('\n')).toMatch(/GitHub did not answer within 5 seconds/);
    await closed;
  });

  it('slow download: gives up after 60 seconds and closes the connection', async () => {
    const archive = makeArchive(VERSION);
    let closed!: Promise<unknown>;
    routes.set(assetPath(VERSION), (req, res) => {
      closed = new Promise((done) => req.socket.once('close', done));
      res.writeHead(200, { 'content-length': archive.length });
      res.write(archive.subarray(0, 10));
    });
    let progressed!: () => void;
    const firstBytes = new Promise<void>((resolve) => { progressed = resolve; });
    let settled = false;
    const ensured = binary.ensureBinary(() => progressed()).finally(() => { settled = true; });
    await firstBytes;
    elapse(59_000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    elapse(1_000);
    expect(runningVersion(await ensured)).toBe(OLDER);
    expect(warnings.join('\n')).toMatch(/took longer than 60 seconds/);
    await closed;
  });

  it('time runs out before unpacking, without a timer firing: keeps the older server', async () => {
    publish(VERSION);
    const checksum = `${assetPath(VERSION)}.sha256`;
    const serve = routes.get(checksum)!;
    // The clock passes the deadline, but no timer gets to fire.
    routes.set(checksum, (req, res) => { advance(MINUTE); serve(req, res); });
    expect(await start()).toBe(OLDER);
    expect(warnings.join('\n')).toMatch(/took longer than 60 seconds/);
    expect(versionFile()).toBe(`${VERSION}\nfallback ${OLDER}\n`);
  });

  it('time runs out while unpacking: does not replace the older server afterwards', async () => {
    publish(VERSION);
    vi.stubEnv('IFC_DEBUG', 'true');
    vi.spyOn(console, 'error').mockImplementation((text: string) => {
      if (text === 'Extracting archive...') advance(MINUTE);
    });
    expect(await start()).toBe(OLDER);
    expect(warnings.join('\n')).toMatch(/took longer than 60 seconds/);
    expect(versionFile()).toBe(`${VERSION}\nfallback ${OLDER}\n`);
  });

  it('a hanging unpacker is stopped at the deadline', async () => {
    // Loaded here because the module is new: the other tests must also load on older code.
    const { installArchive } = await import('../src/staged-install.js');
    const tools = mkdtempSync(join(pkg.root, 'tools-'));
    writeFileSync(join(tools, 'unzip'), '#!/bin/sh\nexec sleep 4\n', { mode: 0o755 });
    vi.stubEnv('PATH', `${tools}:${process.env.PATH}`);
    publish(VERSION);
    const stagingDir = mkdtempSync(join(pkg.root, 'hanging-'));
    const archivePath = join(stagingDir, archiveName);
    writeFileSync(archivePath, makeArchive(VERSION));
    const digest = createHash('sha256').update(readFileSync(archivePath)).digest('hex');
    routes.set(`${assetPath(VERSION)}.sha256`, (_req, res) => res.end(`${digest}\n`));

    const { platform, binaryPath } = binary.getBinaryInfo();
    const startedAt = performance.now();
    await expect(installArchive({
      stagingDir, archivePath, binaryPath,
      assetUrl: `https://github.com${assetPath(VERSION)}`,
      platformInfo: { ...platform, archiveType: 'zip' },
      versionFile: join(cacheDir, 'version.txt'),
      sidecar: VERSION,
      deadline: Date.now() + 300,
    })).rejects.toThrow(/unzip ETIMEDOUT/);
    expect(performance.now() - startedAt).toBeLessThan(3_000);
    expect(runningVersion(binaryPath)).toBe(OLDER);
    expect(versionFile()).toBe(`${VERSION}\nfallback ${OLDER}\n`);
  });

  it('a first install has no such limit', async () => {
    rmSync(cacheDir, { recursive: true, force: true });
    publish(VERSION);
    const serve = routes.get(assetPath(VERSION))!;
    let release!: () => void;
    const asked = new Promise<void>((resolve) => {
      routes.set(assetPath(VERSION), (req, res) => { release = () => serve(req, res); resolve(); });
    });
    const started = start();
    await asked;
    elapse(10 * MINUTE);
    expect(pending.size).toBe(0);
    release();
    expect(await started).toBe(VERSION);
  });

  it.skipIf(process.getuid?.() === 0)('read-only folder: does not go online at all', async () => {
    publish(VERSION);
    chmodSync(cacheDir, 0o555);
    try {
      expect(await start()).toBe(OLDER);
      expect(warnings.join('\n')).toMatch(/cache folder is not writable/);
      expect(requests).toEqual([]);
    } finally {
      chmodSync(cacheDir, 0o755);
    }
  });

  it('installed server cannot be replaced (Windows, still running): keeps it and says so', async () => {
    // A non-empty folder in its place refuses the rename on every platform. The
    // version file must still name the older server: it is written last.
    const path = binary.getBinaryPath();
    rmSync(path);
    mkdirSync(join(path, 'in-use'), { recursive: true });
    publish(VERSION);
    await expect(binary.ensureBinary()).resolves.toBe(path);
    expect(warnings.join('\n')).toMatch(/could not be replaced, perhaps because it is still running/);
    expect(existsSync(join(path, 'in-use'))).toBe(true);
    expect(versionFile()).toBe(`${VERSION}\nfallback ${OLDER}\n`);
    rmSync(path, { recursive: true });
  });

  it('crash after the server was replaced, before the version file: the next attempt settles it', async () => {
    publish(VERSION);
    expect(await start()).toBe(VERSION);
    writeFileSync(join(cacheDir, 'version.txt'), `${VERSION}\nfallback ${OLDER}\n`);
    requests.length = 0;
    expect(await start()).toBe(VERSION);
    expect(exactRequests()).toBe(1);
    expect(versionFile()).toBe(VERSION);
  });

  it('two installs at once use separate folders; only old leftovers are cleared', async () => {
    const crashed = join(cacheDir, 'staging-crashed');
    const other = join(cacheDir, 'staging-other-process');
    mkdirSync(crashed);
    mkdirSync(other);
    const longAgo = new Date(Date.now() - 2 * DAY);
    utimesSync(crashed, longAgo, longAgo);
    publish(VERSION);

    await Promise.all([binary.downloadBinary(), binary.downloadBinary()]);
    expect(runningVersion(binary.getBinaryPath())).toBe(VERSION);
    expect(statSync(binary.getBinaryPath()).mode & 0o111).not.toBe(0);
    expect(stagingDirs()).toEqual(['staging-other-process']);
  });
});
