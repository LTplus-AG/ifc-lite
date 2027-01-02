/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ÖKOBAUDAT data source adapter.
 *
 * Fetches an unmodified official ÖKOBAUDAT release CSV byte-for-byte from a
 * configured `baseUrl` (default: `https://www.lcadata.ch`, which relays the
 * official BMWSB/BBSR release file with CORS; direct soda4LCA at
 * `https://www.oekobaudat.de/OEKOBAU.DAT/resource` works from Node/CLI),
 * verifies its SHA-256 digest when pinned or provided, and parses it on the
 * client side into an EN 15804 {@link LcaDataset}.
 */

import { trimEnd } from './clean.js';
import { DatasetError, type LcaDataset, type LcaDataSource } from './dataset.js';
import { withoutSecrets } from './lcadata.js';
import {
  OEKOBAUDAT_TERMS_URL,
  parseOekobaudatCsv,
  type OekobaudatParseOptions,
} from './oekobaudat-parse.js';

export interface OekobaudatReleasePin {
  readonly release: string;
  readonly dataStockUuid: string;
  readonly releasedAt: string;
  readonly sha256: string;
  readonly officialCsvUrl: string;
  readonly termsUrl: string;
}

/** Pinned official ÖKOBAUDAT release files (byte-for-byte CSV exports from oekobaudat.de). */
export const OEKOBAUDAT_RELEASES = {
  OBD_2024_III: {
    release: 'OBD_2024_III',
    dataStockUuid: 'bca3670a-8dcf-44d0-be1f-0633d9ba1a75',
    releasedAt: '2026-11-13',
    sha256: '77379823e05e9f63b068b9143afeac6a9c42885f9ed3539ebb0e9b9ecba9114a',
    officialCsvUrl: 'https://www.oekobaudat.de/OEKOBAU.DAT/resource/datastocks/bca3670a-8dcf-44d0-be1f-0633d9ba1a75/exportCSV',
    termsUrl: OEKOBAUDAT_TERMS_URL,
  },
  OBD_2021_II_A1_only: {
    release: 'OBD_2021_II_A1_only',
    dataStockUuid: '4fb60595-6b0d-4c4f-af9d-403df2bcaf30',
    releasedAt: '2021-10-28',
    sha256: 'e75a6fe77b29563fbb5ce8433490274b388b2b758e6398c89423913e8af0829b',
    officialCsvUrl: 'https://www.oekobaudat.de/OEKOBAU.DAT/resource/datastocks/4fb60595-6b0d-4c4f-af9d-403df2bcaf30/exportCSV',
    termsUrl: OEKOBAUDAT_TERMS_URL,
  },
} as const satisfies Record<string, OekobaudatReleasePin>;

export type PinnedOekobaudatRelease = keyof typeof OEKOBAUDAT_RELEASES;
export const DEFAULT_OEKOBAUDAT_RELEASE: PinnedOekobaudatRelease = 'OBD_2024_III';
export const DEFAULT_OEKOBAUDAT_BASE_URL = 'https://www.lcadata.ch';

export interface OekobaudatOptions {
  /** Pinned release name (default `OBD_2024_III`). */
  release?: string;
  /**
   * Host serving `/api/oekobaudat/releases/<release>` (default `https://www.lcadata.ch`),
   * or a soda4LCA resource base such as `https://www.oekobaudat.de/OEKOBAU.DAT/resource`
   * (Node/CLI only; oekobaudat.de rejects browser `Origin` headers with HTTP 403).
   */
  baseUrl?: string;
  /** Direct URL to an unmodified ÖKOBAUDAT CSV release file (overrides `baseUrl` path assembly). */
  url?: string;
  /** Expected hex SHA-256 of the raw release file; defaults to the pinned hash when known. Pass `false` to skip digest verification. */
  sha256?: string | false;
  /** Maximum accepted response body size in bytes. Default 128 MiB (OBD_2024_III CSV is ~50 MiB raw). */
  maxBytes?: number;
  fetch?: typeof globalThis.fetch;
}

const RELEASE_KEY = /^[A-Za-z0-9._-]+$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const ABSOLUTE = /^[a-z][a-z\d+.-]*:/i;
const DEFAULT_MAX_BYTES = 128 * 1024 * 1024;

function checkUrl(raw: string, label: string): void {
  if ([...raw].some((c) => c.charCodeAt(0) <= 0x20 || c.charCodeAt(0) === 0x7f)) {
    throw new DatasetError(`${label} must not contain spaces or control characters`);
  }
  if (/^[/\\]{2}/.test(raw)) throw new DatasetError(`${label} must be https:// or a path, not scheme-relative`);
  if (!ABSOLUTE.test(raw)) return;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new DatasetError(`${label} is not a valid URL`);
  }
  if (parsed.username || parsed.password) throw new DatasetError(`${label} must not carry credentials`);
  if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && LOOPBACK.has(parsed.hostname))) return;
  throw new DatasetError(`${label} must use https (http only for localhost), got ${parsed.protocol}//${parsed.host}`);
}

function buildUrl(options: OekobaudatOptions, release: string, pin: OekobaudatReleasePin | undefined): string {
  if (options.url !== undefined) {
    checkUrl(options.url, 'ÖKOBAUDAT url');
    return options.url;
  }
  const baseUrl = options.baseUrl ?? DEFAULT_OEKOBAUDAT_BASE_URL;
  checkUrl(baseUrl, 'ÖKOBAUDAT baseUrl');
  const [, basePath = '', baseTail = ''] = /^([^?#]*)(.*)$/s.exec(baseUrl) ?? [];
  const trimmed = trimEnd(basePath, '/');
  // Direct soda4LCA resource URLs expose `/datastocks/<uuid>/exportCSV`.
  if (trimmed.endsWith('/resource')) {
    if (!pin) throw new DatasetError(`unknown ÖKOBAUDAT datastock UUID for release '${release}'`);
    return `${trimmed}/datastocks/${encodeURIComponent(pin.dataStockUuid)}/exportCSV${baseTail}`;
  }
  return `${trimmed}/api/oekobaudat/releases/${encodeURIComponent(release)}${baseTail}`;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function readBytesCapped(response: Response, maxBytes: number, shownUrl: string): Promise<Uint8Array> {
  const tooLarge = () => new DatasetError(`ÖKOBAUDAT response exceeded ${maxBytes} bytes for ${shownUrl}`);
  if (Number(response.headers.get('content-length')) > maxBytes) {
    void Promise.resolve().then(() => response.body?.cancel?.()).catch(() => { /* swallow-ok: cancel response stream after limit or HTTP error */ });
    throw tooLarge();
  }
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      void reader.cancel().catch(() => { /* swallow-ok: cancel response stream after limit or HTTP error */ });
      throw tooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/**
 * Load one pinned ÖKOBAUDAT release over HTTP/HTTPS (unmodified official CSV,
 * SHA-256 verified when pinned, converted client-side).
 */
export function oekobaudatSource(options: OekobaudatOptions = {}): LcaDataSource {
  const release = options.release ?? DEFAULT_OEKOBAUDAT_RELEASE;
  if (!RELEASE_KEY.test(release)) {
    throw new DatasetError(`'${release}' is not a valid ÖKOBAUDAT release name`);
  }
  const pin = Object.hasOwn(OEKOBAUDAT_RELEASES, release)
    ? OEKOBAUDAT_RELEASES[release as PinnedOekobaudatRelease]
    : undefined;
  const expectedSha = options.sha256 === false ? undefined : (options.sha256 ?? pin?.sha256)?.toLowerCase();
  const url = buildUrl(options, release, pin);
  const shown = withoutSecrets(url);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  return {
    async load(signal) {
      let response: Response;
      try {
        response = await (options.fetch ?? globalThis.fetch)(url, {
          headers: { Accept: 'text/csv, text/plain, */*' },
          signal,
          redirect: 'error',
        });
      } catch (err) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('This operation was aborted', 'AbortError');
        if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) throw err;
        throw new DatasetError(`could not reach ÖKOBAUDAT release at ${shown}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!response.ok) {
        void Promise.resolve().then(() => response.body?.cancel?.()).catch(() => { /* swallow-ok: cancel response stream after limit or HTTP error */ });
        throw new DatasetError(
          response.status === 404
            ? `ÖKOBAUDAT release '${release}' was not found at ${shown} (404)`
            : `ÖKOBAUDAT host answered ${response.status} for ${shown}`,
          { status: response.status },
        );
      }
      const bytes = await readBytesCapped(response, maxBytes, shown);
      const actualSha = await sha256Hex(bytes);
      if (expectedSha && actualSha !== expectedSha) {
        throw new DatasetError(`ÖKOBAUDAT release '${release}' SHA-256 mismatch (expected ${expectedSha}, got ${actualSha})`);
      }
      return parseOekobaudatCsv(bytes, {
        version: release,
        release: {
          sha256: actualSha,
          sourceUrl: pin?.officialCsvUrl ?? shown,
          termsUrl: pin?.termsUrl ?? OEKOBAUDAT_TERMS_URL,
          ...(pin?.dataStockUuid && { dataStockUuid: pin.dataStockUuid }),
          ...(pin?.releasedAt && { retrievedAt: pin.releasedAt }),
        },
      });
    },
  };
}

/** Load an ÖKOBAUDAT release from local bytes/text (e.g. Node `fs.readFile` or browser File). */
export function oekobaudatFileSource(
  input: string | Uint8Array | (() => Promise<string | Uint8Array>),
  options: OekobaudatParseOptions & { sha256?: string } = { version: DEFAULT_OEKOBAUDAT_RELEASE },
): LcaDataSource {
  let cached: Promise<LcaDataset> | undefined;
  return {
    load: () => (cached ??= (async () => {
      const raw = typeof input === 'function' ? await input() : input;
      if (options.sha256) {
        const bytes = typeof raw === 'string' ? new TextEncoder().encode(raw) : raw;
        const actual = await sha256Hex(bytes);
        if (actual !== options.sha256.toLowerCase()) {
          throw new DatasetError(`ÖKOBAUDAT file SHA-256 mismatch (expected ${options.sha256.toLowerCase()}, got ${actual})`);
        }
      }
      return parseOekobaudatCsv(raw, options);
    })()),
  };
}
