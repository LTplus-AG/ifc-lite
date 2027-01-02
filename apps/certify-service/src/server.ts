/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The HTTP API. Uploaded files stay in memory, and nothing about them is logged. */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { keySet, KEYS_PATH, signReceipt, verifyReceipt, type CertifyKey, type CertifyReceipt } from '@ifc-lite/certify-receipt/node';
import { readBody } from './body.js';
import { certify } from './certify.js';
import { compareWithReference } from './compare.js';
import type { Config } from './config.js';
import { HttpError } from './errors.js';
import { clientKey, JobQueue, RateLimiter } from './limits.js';
import { renderCertificate } from './pdf.js';

const RECEIPT_LIMIT = 32 * 1024 * 1024;
const FORMATS = ['json', 'receipt', 'pdf'] as const;

interface Reply {
  status?: number;
  type: string;
  body: string | Uint8Array;
  headers?: Record<string, string>;
}

const json = (value: unknown, headers?: Record<string, string>): Reply => ({ type: 'application/json; charset=utf-8', body: JSON.stringify(value), ...(headers ? { headers } : {}) });
const pdf = async (receipt: CertifyReceipt): Promise<Reply> => ({
  type: 'application/pdf', body: await renderCertificate(receipt),
  headers: { 'Content-Disposition': `attachment; filename="${receipt.model.sha256.slice(0, 12)}.certificate.pdf"` },
});

function oneOf<T extends string>(params: URLSearchParams, name: string, allowed: readonly T[]): T | undefined {
  const value = params.get(name);
  if (value === null) return undefined;
  if (!allowed.includes(value as T)) throw new HttpError(400, 'bad-parameter', `${name} must be ${allowed.join(' or ')}`);
  return value as T;
}

/** The programs must be the pinned release before the first request is served. */
async function checkRelease({ binDir, release }: Config): Promise<void> {
  const actual = createHash('sha256').update(await readFile(join(binDir, 'SHA256SUMS'))).digest('hex');
  if (actual !== release.manifestSha256) throw new Error(`SHA256SUMS in RATTLE_BIN_DIR has the hash ${actual}, but release ${release.commit} has ${release.manifestSha256}`);
}

export async function createCertifyServer(config: Config, log: (message: string) => void = message => console.error(message)): Promise<Server> {
  await checkRelease(config);
  const limiter = new RateLimiter(config.rateLimit);
  const queue = new JobQueue(config.concurrency, config.maxQueued);
  const keys: CertifyKey[] = [config.signer.publicKey, ...config.retiredKeys];

  async function check(request: IncomingMessage, params: URLSearchParams): Promise<Reply> {
    const format = oneOf(params, 'format', FORMATS) ?? 'json';
    const compare = oneOf(params, 'compare', ['buildingsmart'] as const);
    if (compare && format !== 'json') throw new HttpError(400, 'bad-parameter', 'compare needs format=json, because its result is not part of the receipt');
    const release = queue.admit();
    try {
      const source = await readBody(request, config.maxUploadBytes);
      if (!/^\s*ISO-10303-21\s*;/.test(source.toString('latin1', 0, 1024).replace(/^\u00ef\u00bb\u00bf|\/\*[\s\S]*?\*\//g, ''))) {
        throw new HttpError(422, 'not-step', 'The file is not an IFC STEP file. Send the plain .ifc file, not .ifczip or .ifcxml.');
      }
      return await queue.run(async () => {
        const { body, findings } = await certify(source, config);
        const receipt = signReceipt(body, config.signer);
        if (format === 'pdf') return pdf(receipt);
        if (format === 'receipt') return json(receipt);
        return json({ receipt, ...(compare ? { comparison: await compareWithReference(source, findings, config.compare) } : {}) });
      });
    } finally {
      release();
    }
  }

  async function certificate(request: IncomingMessage): Promise<Reply> {
    const release = queue.admit();
    try {
      let input: unknown;
      try {
        input = JSON.parse((await readBody(request, RECEIPT_LIMIT)).toString('utf8'));
      } catch (error) {
        if (error instanceof SyntaxError) throw new HttpError(400, 'bad-json', 'The body is not JSON');
        throw error;
      }
      // Only this service's own receipts, so nobody can print a certificate for a result that never existed.
      const { steps, problems, receipt } = await verifyReceipt(input, { keys, issuers: [config.issuer] });
      if (!receipt || steps.signature !== 'ok' || problems.length) throw new HttpError(422, 'bad-receipt', problems.join('. ') || 'The receipt is not valid');
      return await queue.run(() => pdf(receipt));
    } finally {
      release();
    }
  }

  const health = () => json({
    status: 'ok', issuer: config.issuer, keyId: config.signer.keyId, ephemeralKey: config.ephemeralKey, rattleIfcCommit: config.release.commit,
    manifestSha256: config.release.manifestSha256, maxUploadBytes: config.maxUploadBytes, comparison: config.compare !== undefined,
  }, { 'Cache-Control': 'no-store' });

  const routes: Record<string, { method: 'GET' | 'POST'; run: (request: IncomingMessage, params: URLSearchParams) => Reply | Promise<Reply> }> = {
    '/api/certify': { method: 'POST', run: check },
    '/api/certificate.pdf': { method: 'POST', run: certificate },
    '/api/health': { method: 'GET', run: health },
    '/api/scoreboard': {
      method: 'GET',
      run: async () => ({ type: 'application/json; charset=utf-8', body: await readFile(config.scoreboardPath), headers: { 'Cache-Control': 'public, max-age=300' } }),
    },
    [KEYS_PATH]: { method: 'GET', run: () => json(keySet(config.issuer, keys), { 'Cache-Control': 'public, max-age=300' }) },
  };

  async function answer(request: IncomingMessage): Promise<Reply> {
    const url = new URL(request.url ?? '/', 'http://service.invalid');
    const route = Object.hasOwn(routes, url.pathname) ? routes[url.pathname] : undefined;
    if (!route) throw new HttpError(404, 'not-found', 'There is nothing at this address');
    if (request.method === 'OPTIONS') return { status: 204, type: 'text/plain', body: '', headers: { 'Access-Control-Allow-Methods': route.method, 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' } };
    if (request.method !== route.method && !(request.method === 'HEAD' && route.method === 'GET')) throw new HttpError(405, 'method', `Use ${route.method}`, { Allow: route.method });
    if (route.method === 'POST') limiter.take(clientKey(request, config.proxyHops));
    return route.run(request, url.searchParams);
  }

  function failure(error: unknown): Reply {
    if (error instanceof HttpError) return { ...json({ error: { code: error.code, message: error.message } }, error.headers), status: error.status };
    // The message can name a path of this host, but never holds content of an upload.
    log(`certify-service: ${error instanceof Error ? `${error.name}: ${error.message.slice(0, 300)}` : 'unknown error'}`);
    return { ...json({ error: { code: 'internal', message: 'The check could not be completed. No statement is made about the file.' } }), status: 500 };
  }

  function send(request: IncomingMessage, response: ServerResponse, { status = 200, type, body, headers }: Reply): void {
    const { origin } = request.headers;
    const open = request.url?.split('?')[0] === KEYS_PATH;
    const bytes = typeof body === 'string' ? Buffer.from(body) : body;
    response.writeHead(status, {
      ...(status === 204 ? {} : { 'Content-Type': type, 'Content-Length': bytes.byteLength }),
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'Cross-Origin-Resource-Policy': 'cross-origin',
      ...(open ? { 'Access-Control-Allow-Origin': '*' } : { Vary: 'Origin', ...(origin && config.allowedOrigins.includes(origin) ? { 'Access-Control-Allow-Origin': origin } : {}) }),
      ...headers,
    });
    response.end(request.method === 'HEAD' || status === 204 ? undefined : bytes);
  }

  const server = createServer({ requestTimeout: 120_000, headersTimeout: 15_000, keepAliveTimeout: 5000 }, (request, response) => {
    void answer(request).catch(failure).then(reply => {
      if (response.destroyed) return;
      send(request, response, reply);
      // An upload that was refused midway is not read to its end.
      if (!request.complete) response.once('finish', () => request.destroy());
    }).catch(error => { failure(error); response.destroy(); });
  });
  server.maxConnections = 1024;
  return server;
}
