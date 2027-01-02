/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Embedded `BlobGcWorker.runOnce()` stays quiet by default in Node and writes
 * sweep summaries to stderr only under IFC_DEBUG=true, keeping stdout clean.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FsBlobStorage } from '../src/blob-route.js';
import { BlobGcWorker } from '../src/blob-gc-worker.js';

let dataDir = '';
let storage: FsBlobStorage | null = null;

afterEach(async () => {
  vi.restoreAllMocks();
  try {
    await storage?.ready;
  } finally {
    storage = null;
    if (dataDir) {
      fs.rmSync(dataDir, { recursive: true, force: true });
      dataDir = '';
    }
  }
});

describe('BlobGcWorker Node diagnostic routing', () => {
  it('stays quiet by default and writes sweep summaries to stderr only under IFC_DEBUG=true', async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blob-gc-stderr-'));
    fs.mkdirSync(path.join(dataDir, 'blobs'), { recursive: true });
    storage = new FsBlobStorage(dataDir);
    const worker = new BlobGcWorker({ dataDir, storage });

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const prev = process.env.IFC_DEBUG;

    try {
      delete process.env.IFC_DEBUG;
      await worker.runOnce();
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();

      process.env.IFC_DEBUG = 'true';
      await worker.runOnce();
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('[blob-gc] swept'));
    } finally {
      if (prev === undefined) delete process.env.IFC_DEBUG;
      else process.env.IFC_DEBUG = prev;
    }
  });
});
