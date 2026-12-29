/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { chmodSync, readdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareWithReference } from '../src/compare.js';
import type { CompareConfig } from '../src/config.js';
import { createCertifyServer } from '../src/server.js';
import { emptyRelease, start, STEP, temporaryDirectory } from './helpers.js';

const post = (url: string, body: string, headers: Record<string, string> = {}) => fetch(url, { method: 'POST', body, headers });
const code = async (response: Response) => [response.status, ((await response.json()) as { error: { code: string } }).error.code];

describe('the HTTP API', () => {
  it('publishes the public key and its state, never the private key', async () => {
    const { url, config } = await start(emptyRelease());
    const keys = await fetch(`${url}/.well-known/ifc-certify-keys.json`);
    expect(keys.headers.get('access-control-allow-origin')).toBe('*');
    const text = await keys.text();
    expect(JSON.parse(text)).toEqual({ format: 'ifc-certify-keys/v1', issuer: 'https://certify.ifclite.dev', keys: [config.signer.publicKey] });
    expect(text).not.toContain('"d"');
    expect(await (await fetch(`${url}/api/health`)).json()).toMatchObject({ status: 'ok', ephemeralKey: true, comparison: false, keyId: config.signer.keyId });
    expect(await (await fetch(`${url}/api/scoreboard`)).json()).toMatchObject({ format: 'ifc-certify-scoreboard/v1' });
  });

  it('refuses other addresses, methods, parameters and content', async () => {
    const { url } = await start(emptyRelease());
    expect(await code(await fetch(`${url}/api/nothing`))).toEqual([404, 'not-found']);
    expect(await code(await fetch(`${url}/toString`))).toEqual([404, 'not-found']);
    expect(await code(await fetch(`${url}/api/certify`))).toEqual([405, 'method']);
    expect(await code(await post(`${url}/api/certify?format=xml`, STEP))).toEqual([400, 'bad-parameter']);
    expect(await code(await post(`${url}/api/certify?format=pdf&compare=buildingsmart`, STEP))).toEqual([400, 'bad-parameter']);
    expect(await code(await post(`${url}/api/certify`, 'PK\u0003\u0004'))).toEqual([422, 'not-step']);
    expect(await code(await post(`${url}/api/certificate.pdf`, '{'))).toEqual([400, 'bad-json']);
    expect(await code(await post(`${url}/api/certificate.pdf`, '{}'))).toEqual([422, 'bad-receipt']);
  });

  it('stops an upload at the limit, declared or streamed', async () => {
    const { url } = await start(emptyRelease(), { maxUploadBytes: 2000 });
    expect(await code(await post(`${url}/api/certify`, 'x'.repeat(2001)))).toEqual([413, 'too-large']);
    // Without a Content-Length, and without ever ending.
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const upload = request(`${url}/api/certify`, { method: 'POST' }, response => { resolve(response.statusCode); response.resume(); upload.destroy(); });
      upload.on('error', reject);
      for (let i = 0; i < 5; i++) upload.write('x'.repeat(1000));
    });
    expect(status).toBe(413);
    // The place in the queue is free again.
    for (let i = 0; i < 10; i++) expect((await post(`${url}/api/certify`, 'x'.repeat(2001))).status).toBe(413);
  });

  it('limits the rate of uploads per client, not of reads', async () => {
    const { url } = await start(emptyRelease(), { rateLimit: { requests: 2, windowMs: 60_000 } });
    for (let i = 0; i < 2; i++) expect((await post(`${url}/api/certify`, 'x')).status).toBe(422);
    const limited = await post(`${url}/api/certify`, 'x', { 'X-Forwarded-For': '9.9.9.9' });
    expect(limited.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(await code(limited)).toEqual([429, 'rate-limited']);
    expect((await fetch(`${url}/api/health`)).status).toBe(200);
  });

  it('answers browsers of the two sites only', async () => {
    const { url } = await start(emptyRelease());
    const allowed = async (origin: string) => (await fetch(`${url}/api/health`, { headers: { Origin: origin } })).headers.get('access-control-allow-origin');
    expect(await allowed('https://certify.ifclite.com')).toBe('https://certify.ifclite.com');
    expect(await allowed('https://example.org')).toBeNull();
    const preflight = await fetch(`${url}/api/certify`, { method: 'OPTIONS', headers: { Origin: 'https://certify.ifclite.dev' } });
    expect([preflight.status, preflight.headers.get('access-control-allow-methods')]).toEqual([204, 'POST']);
  });

  it('never presents a fault of the server as a result, and does not show paths', async () => {
    const env = emptyRelease();
    const { url, log } = await start(env);
    const response = await post(`${url}/api/certify`, STEP);
    const text = await response.text();
    expect(response.status).toBe(500);
    expect(text).not.toContain(env.RATTLE_BIN_DIR);
    expect(log).toHaveLength(1);
    expect(log[0]).not.toContain('FILE_SCHEMA');
  });

  it('does not start with another release', async () => {
    const { config } = await start(emptyRelease());
    await expect(createCertifyServer({ ...config, release: { ...config.release, manifestSha256: 'a'.repeat(64) } })).rejects.toThrow('SHA256SUMS');
  });
});

describe('compareWithReference', () => {
  function tool(script: string, changes: Partial<CompareConfig> = {}): CompareConfig {
    const directory = temporaryDirectory();
    const file = join(directory, 'tool with space.sh');
    writeFileSync(file, `#!/bin/sh\n${script}\n`);
    chmodSync(file, 0o755);
    return { command: [file, '--json'], timeoutMs: 5000, memoryMiB: 1024, tempRoot: temporaryDirectory(), ...changes };
  }
  const source = Buffer.from(STEP);
  const finding = JSON.stringify({ level: 'error', type: 'entity_rule', attribute: 'IfcWall.WR1', instance: '#9=IfcWall()', message: 'x' });

  it('hands the tool the exact file, a clean environment, and removes the file', async () => {
    process.env.CERTIFY_TEST_SECRET = 'secret';
    const config = tool(`[ "$(cat "$2")" = "${STEP}" ] && [ "$1" = --json ] && [ -z "$CERTIFY_TEST_SECRET" ] || exit 9\necho 'No validation issues found.'`);
    expect(await compareWithReference(source, [], config)).toMatchObject({ status: 'complete', matched: 0, rows: [] });
    expect(readdirSync(config.tempRoot)).toEqual([]);
    delete process.env.CERTIFY_TEST_SECRET;
  });

  it('reads findings, and never takes a broken tool for a clean result', async () => {
    expect(await compareWithReference(source, [], tool(`echo '${finding}'; exit 1`))).toMatchObject({ status: 'complete', onlyReference: 1 });
    for (const script of ['exit 1', 'exit 0', `echo '${finding}'; exit 255`, `echo '${finding}'; exit 0`, "echo '{broken'; exit 1"]) {
      expect(await compareWithReference(source, [], tool(script)), script).toMatchObject({ status: 'failed' });
    }
    expect(await compareWithReference(source, [], undefined)).toMatchObject({ status: 'unavailable' });
  });

  it('stops a tool that runs too long, with its children', async () => {
    const config = tool('sleep 30 & sleep 30', { timeoutMs: 200 });
    const started = Date.now();
    expect(await compareWithReference(source, [], config)).toMatchObject({ status: 'timed-out' });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(readdirSync(config.tempRoot)).toEqual([]);
  });

  it('enforces the memory limit', async () => {
    const config = tool(`exec '${process.execPath}' -e 'Buffer.alloc(512 * 1024 * 1024, 1); console.log("No validation issues found.")'`, { memoryMiB: 256 });
    expect(await compareWithReference(source, [], config)).toMatchObject({ status: 'failed' });
  });
});
