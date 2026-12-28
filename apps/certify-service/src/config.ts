/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Configuration from the environment. A wrong value stops the start instead of weakening the service. */

import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ISSUER, generateSigningKey, loadSigningKey, parsePublicKeys, TRUSTED_ISSUERS, type CertifyKey, type SigningKey,
} from '@ifc-lite/certify-receipt/node';

/** The rattle-ifc release this service was built for. `SHA256SUMS` of any other release is refused. */
export const PINNED_RELEASE = {
  commit: '4cf7173ec75c3cd780f5653ee37256a817b00d3d',
  manifestSha256: 'f4bea33ba1837f212f30c0e4b6dc9c293eee60d8d4dd922cf2c9faa484b3ed3c',
} as const;

export interface Release {
  commit: string;
  manifestSha256: string;
}

export interface CompareConfig {
  /** Program and arguments. The path of the model is added at the end. No shell expands them. */
  command: [string, ...string[]];
  timeoutMs: number;
  memoryMiB: number;
  tempRoot: string;
}

export interface Config {
  host: string;
  port: number;
  binDir: string;
  release: Release;
  issuer: string;
  signer: SigningKey;
  /** The key was made at startup and is lost at the end. Never in production. */
  ephemeralKey: boolean;
  /** Keys of earlier signers, so their receipts stay verifiable. */
  retiredKeys: CertifyKey[];
  maxUploadBytes: number;
  maxFindings: number;
  timeoutMs: number;
  concurrency: number;
  maxQueued: number;
  rateLimit: { requests: number; windowMs: number };
  /** Reverse proxies in front of the service. 0 ignores `X-Forwarded-For`. */
  proxyHops: number;
  allowedOrigins: readonly string[];
  scoreboardPath: string;
  compare?: CompareConfig;
}

type Env = Record<string, string | undefined>;

function integer(env: Env, name: string, fallback: number, min: number, max: number): number {
  const text = env[name];
  if (text === undefined || text === '') return fallback;
  const value = Number(text);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer from ${min} to ${max}, not ${JSON.stringify(text)}`);
  return value;
}

function release(env: Env): Release {
  const { RATTLE_IFC_COMMIT: commit, RATTLE_MANIFEST_SHA256: manifestSha256 } = env;
  if (!commit && !manifestSha256) return { ...PINNED_RELEASE };
  // The commit in a receipt is only true together with the manifest it belongs to.
  if (!/^[0-9a-f]{40}$/.test(commit ?? '') || !/^[0-9a-f]{64}$/.test(manifestSha256 ?? '')) {
    throw new Error('RATTLE_IFC_COMMIT and RATTLE_MANIFEST_SHA256 must be set together, as lowercase hex');
  }
  return { commit: commit!, manifestSha256: manifestSha256! };
}

function command(text: string): [string, ...string[]] {
  const parts: unknown = text.trim().startsWith('[') ? JSON.parse(text) : text.trim().split(/\s+/);
  if (!Array.isArray(parts) || parts.length === 0 || !parts.every((part): part is string => typeof part === 'string' && part !== '')) {
    throw new Error('BSMART_VALIDATOR_CMD must be a command line or a JSON list of strings');
  }
  return parts as [string, ...string[]];
}

function issuer(env: Env): string {
  const url = new URL(env.CERTIFY_ISSUER || DEFAULT_ISSUER);
  if (url.protocol !== 'https:' || url.origin !== (env.CERTIFY_ISSUER || DEFAULT_ISSUER)) throw new Error('CERTIFY_ISSUER must be an https origin without a path');
  return url.origin;
}

export function loadConfig(env: Env = process.env): Config {
  if (!env.RATTLE_BIN_DIR) throw new Error('RATTLE_BIN_DIR must name the directory with the verified programs and SHA256SUMS');
  const pem = env.CERTIFY_SIGNING_KEY_PEM?.replace(/\\n/g, '\n');
  if (!pem && env.NODE_ENV === 'production') throw new Error('CERTIFY_SIGNING_KEY_PEM is required in production');
  return {
    host: env.HOST || '0.0.0.0',
    port: integer(env, 'PORT', 3006, 0, 65535),
    binDir: resolve(env.RATTLE_BIN_DIR),
    release: release(env),
    issuer: issuer(env),
    signer: pem ? loadSigningKey(pem) : generateSigningKey(),
    ephemeralKey: !pem,
    retiredKeys: env.CERTIFY_RETIRED_KEYS_FILE ? parsePublicKeys(readFileSync(env.CERTIFY_RETIRED_KEYS_FILE, 'utf8')) : [],
    maxUploadBytes: integer(env, 'MAX_UPLOAD_BYTES', 50 * 1024 * 1024, 1024, 1024 ** 3),
    maxFindings: integer(env, 'MAX_RECEIPT_FINDINGS', 5000, 1, 100_000),
    timeoutMs: integer(env, 'PROGRAM_TIMEOUT_MS', 60_000, 100, 600_000),
    concurrency: integer(env, 'MAX_CONCURRENT_CHECKS', 2, 1, 64),
    maxQueued: integer(env, 'MAX_QUEUED_CHECKS', 6, 0, 1000),
    rateLimit: { requests: integer(env, 'RATE_LIMIT_REQUESTS', 20, 1, 100_000), windowMs: integer(env, 'RATE_LIMIT_WINDOW_MS', 60_000, 1000, 86_400_000) },
    proxyHops: integer(env, 'TRUST_PROXY_HOPS', 0, 0, 10),
    allowedOrigins: env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(',').map(origin => origin.trim()).filter(Boolean) : TRUSTED_ISSUERS,
    scoreboardPath: env.SCOREBOARD_PATH || fileURLToPath(new URL('../../certify-web/public/scoreboard-data.json', import.meta.url)),
    ...(env.BSMART_VALIDATOR_CMD ? {
      compare: {
        command: command(env.BSMART_VALIDATOR_CMD),
        timeoutMs: integer(env, 'BSMART_TIMEOUT_MS', 60_000, 100, 600_000),
        memoryMiB: integer(env, 'BSMART_MEMORY_MIB', 2048, 64, 65_536),
        tempRoot: join(env.CERTIFY_TMPDIR || tmpdir()),
      },
    } : {}),
  };
}
