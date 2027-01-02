/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { onTestFinished } from 'vitest';
import { loadConfig, type Config } from '../src/config.js';
import { createCertifyServer } from '../src/server.js';

export function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'certify-test-'));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** A release directory with a manifest but no programs. */
export function emptyRelease(): Record<string, string> {
  const directory = temporaryDirectory();
  const manifest = `${'0'.repeat(64)}  ifc-parse\n`;
  writeFileSync(join(directory, 'SHA256SUMS'), manifest);
  return { RATTLE_BIN_DIR: directory, RATTLE_IFC_COMMIT: 'c'.repeat(40), RATTLE_MANIFEST_SHA256: createHash('sha256').update(manifest).digest('hex') };
}

export async function start(env: Record<string, string>, changes: Partial<Config> = {}) {
  const config = { ...loadConfig(env), ...changes };
  const log: string[] = [];
  const server = await createCertifyServer(config, message => log.push(message));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => { server.closeAllConnections(); server.close(); });
  return { config, log, server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

export const STEP = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;ENDSEC;END-ISO-10303-21;";

/** The lines of a PDF from `pdf-lib`: compressed streams with one hexadecimal text per line. */
export function printed(pdf: Uint8Array): string[] {
  const bytes = Buffer.from(pdf);
  return Array.from(bytes.toString('latin1').matchAll(/\/Length (\d+)[^>]*>>\s*stream\r?\n/g)).flatMap(({ 0: head, 1: length, index }) => {
    const start = index + head.length, stream = bytes.subarray(start, start + Number(length));
    const text = stream[0] === 0x78 ? inflateSync(stream).toString('latin1') : '';
    return Array.from(text.matchAll(/<([0-9A-F]+)> Tj/gi), ([, hex]) => Buffer.from(hex, 'hex').toString('latin1'));
  });
}
