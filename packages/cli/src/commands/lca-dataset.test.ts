/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadLcaDataset } from './lca-dataset.js';

// Synthetic, so the test survives #13682 removing the repo's KBOB copy.
const SYNTHETIC = fileURLToPath(new URL('../../../lca/test/fixtures/synthetic-kbob.json', import.meta.url));
const SECRET = 'hunter2';

describe('loadLcaDataset errors (#13621)', () => {
  let server: Server;
  let origin: string;
  let cacheHome: string;
  const env = { ...process.env };

  beforeAll(async () => {
    const otherEdition = JSON.stringify({ ...JSON.parse(await readFile(SYNTHETIC, 'utf8')), version: '2030-1-2030-v9.0' });
    // Each path prefix answers one way; the request path also carries the base URL's query.
    server = createServer((req, res) => {
      const url = req.url ?? '';
      if (url.startsWith('/broken')) res.writeHead(500).end();
      else if (url.startsWith('/notjson')) res.writeHead(200).end('not json');
      else if (url.startsWith('/huge')) res.writeHead(200, { 'Content-Length': String(64 * 1024 * 1024) }).flushHeaders();
      else if (url.startsWith('/wrong')) res.writeHead(200).end(otherEdition);
      else if (url.startsWith('/moved')) res.writeHead(302, { Location: '/' }).end();
      else res.writeHead(404).end();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    cacheHome = await mkdtemp(join(tmpdir(), 'ifc-lite-lca-secrets-'));
    process.env.XDG_CACHE_HOME = cacheHome;
  });

  afterAll(async () => {
    process.env = env;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await rm(cacheHome, { recursive: true, force: true });
  });

  it('never prints a cached version that is not a KBOB edition key (#13728)', async () => {
    const dir = join(cacheHome, 'ifc-lite', 'lca');
    await mkdir(dir, { recursive: true });
    const cached = { ...JSON.parse(await readFile(SYNTHETIC, 'utf8')), version: SECRET };
    await writeFile(join(dir, 'kbob-current.json'), JSON.stringify(cached));
    process.env.IFC_LITE_LCADATA_URL = 'http://127.0.0.1:9';
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const error = await loadLcaDataset({ edition: 'current', refresh: false }).catch((err: Error) => err);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain(SECRET);
      const notes = stderr.mock.calls.join('\n');
      expect(notes).toContain('it holds an unrecognised version, not current');
      expect(notes).not.toContain(SECRET);
    } finally {
      stderr.mockRestore();
      await rm(join(dir, 'kbob-current.json'), { force: true });
    }
  });

  it('never prints the user, password or query of IFC_LITE_LCADATA_URL', async () => {
    const bases = [
      // Refused before any request.
      `http://user:${SECRET}@remote.example/?token=${SECRET}`,
      `//user:${SECRET}@remote.example/?token=${SECRET}`,
      `https://user:${SECRET}@[bad/?token=${SECRET}`,
      // URL parsing drops a leading space and inner tabs; the checks must see what fetch would.
      ` http://user:${SECRET}@127.0.0.1:9/`,
      `/\t/${SECRET}.example`,
      // Refused by fetch itself, which quotes the URL.
      `http://user:${SECRET}@127.0.0.1:9/`,
      `/relative?token=${SECRET}`,
      // Unreachable, and every way the host can answer.
      `http://127.0.0.1:9/?token=${SECRET}`,
      ...['notfound', 'broken', 'notjson', 'huge', 'wrong', 'moved'].map((path) => `${origin}/${path}?token=${SECRET}`),
    ];
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      for (const base of bases) {
        process.env.IFC_LITE_LCADATA_URL = base;
        const error = await loadLcaDataset({ refresh: true }).catch((err: Error) => err);
        expect(error, base).toBeInstanceOf(Error);
        expect((error as Error).message, base).not.toContain(SECRET);
      }
      expect(stderr.mock.calls.join('\n')).not.toContain(SECRET);
    } finally {
      stderr.mockRestore();
    }
  });
});
