/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import type { ContextSnapshotLayer } from '../../snapshot-types.js';
import { assertPinnedPragueUrl, PRAGUE_CRS, PRAGUE_NATIVE_BOUNDS, PRAGUE_VERTICAL_CRS } from './catalog.js';

export interface PragueAreaOptions {
  /** [west, south, east, north], EPSG:5514 metres, up to 1 km per side. */
  bounds: ContextBounds;
  /** Optional explicit vertical CRS assertion; anything other than EPSG:8357 (Bpv) is refused. */
  expectedVerticalCrs?: string;
  /** Optional override for catalog metadata URL (must match pinned IPR ArcGIS metadata endpoint). */
  metadataUrl?: string;
  /** Optional deadline override in milliseconds (clamped to <= 180 s; disables byte-based auto-scaling). */
  timeoutMs?: number;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}

export const MAX_SIDE = 1000;
export const PRAGUE_MAX_OUTPUT = 32 * 1024 * 1024;
export const PRAGUE_MAX_OBJECTS = 3000;
export const PRAGUE_MIN_ELEVATION = 50;
export const PRAGUE_MAX_ELEVATION = 700;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_SCALED_TIMEOUT_MS = 180_000;
const MAX_OPEN_TAG_CHARS = 16_384;

/** Fatal datum or CRS mismatch — aborts the sheet/archive rather than silently omitting buildings. */
export class PragueDatumError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PragueDatumError';
  }
}

/** Matches single- or double-quoted `srsName` attributes across arbitrary whitespace/newlines. */
export const SRS_NAME_ATTR = /\bsrsName\s*=\s*(["'])([\s\S]*?)\1/g;

const ALLOWED_EPSG_CODES = new Set(['5514', '8357']);
const URN_VER = '(?:0|\\d{1,2}(?:\\.\\d{1,2}){0,2})?';
const URL_VER = '(?:0|\\d{1,2}(?:\\.\\d{1,2}){0,2})';
const ANCHORED_SINGLE_5514 = new RegExp(`^(?:EPSG:5514|urn:ogc:def:crs:EPSG:${URN_VER}:5514|https?:\\/\\/www\\.opengis\\.net\\/def\\/crs\\/EPSG\\/${URL_VER}\\/5514)$`, 'i');
const ANCHORED_SINGLE_8357 = new RegExp(`^(?:EPSG:8357|urn:ogc:def:crs:EPSG:${URN_VER}:8357|https?:\\/\\/www\\.opengis\\.net\\/def\\/crs\\/EPSG\\/${URL_VER}\\/8357)$`, 'i');
const ANCHORED_COMPOUND_FORMS = [
  /^EPSG:5514\+(?:EPSG:)?8357$/i,
  new RegExp(`^urn:ogc:def:crs:EPSG:${URN_VER}:5514\\+8357$`, 'i'),
  new RegExp(`^urn:ogc:def:crs,crs:EPSG:${URN_VER}:5514,crs:EPSG:${URN_VER}:8357$`, 'i'),
  new RegExp(`^https?:\\/\\/www\\.opengis\\.net\\/def\\/crs-compound\\?1=https?:\\/\\/www\\.opengis\\.net\\/def\\/crs\\/EPSG\\/${URL_VER}\\/5514(?:&amp;|&)2=https?:\\/\\/www\\.opengis\\.net\\/def\\/crs\\/EPSG\\/${URL_VER}\\/8357$`, 'i'),
];

/**
 * Verify a declared XML `srsName` attribute against Prague's S-JTSK (`EPSG:5514`) and Baltic 1957
 * height / Bpv (`EPSG:8357`) frame using strictly anchored forms only (no substring denylist).
 * `allowUnknown` is permitted ONLY for IPR Praha's CityGRID `BD3_*` building exports.
 */
export function verifyPragueSrsName(
  srsName: string | undefined,
  label: string,
  allowUnknown = false,
): void {
  if (srsName !== undefined && /[\r\n]/.test(srsName)) {
    throw new PragueDatumError(
      `${label} CRS mismatch: multiline srsName rejected, expected ${PRAGUE_CRS} / ${PRAGUE_VERTICAL_CRS} (Bpv).`,
    );
  }
  const trimmed = srsName?.trim() ?? '';
  if (!trimmed) {
    if (allowUnknown) return;
    throw new PragueDatumError(
      `${label} CRS mismatch: empty srsName, expected ${PRAGUE_CRS} / ${PRAGUE_VERTICAL_CRS} (Bpv).`,
    );
  }
  if (/^unknown$/i.test(trimmed)) {
    if (allowUnknown) return;
    throw new PragueDatumError(
      `${label} CRS mismatch: unverified srsName "unknown", expected ${PRAGUE_CRS} / ${PRAGUE_VERTICAL_CRS} (Bpv).`,
    );
  }
  const accepted = ANCHORED_SINGLE_5514.test(trimmed)
    || ANCHORED_SINGLE_8357.test(trimmed)
    || ANCHORED_COMPOUND_FORMS.some(pattern => pattern.test(trimmed));
  if (!accepted) {
    throw new PragueDatumError(
      `${label} vertical or horizontal datum mismatch: declared "${trimmed}", expected ${PRAGUE_CRS} / ${PRAGUE_VERTICAL_CRS} (Bpv).`,
    );
  }
  const codes = [...trimmed.matchAll(/(?:EPSG:[^:\s/]*:|EPSG:|\/|\+)(\d{4,5})(?=$|[+,&])/gi)].map(m => m[1]);
  if (!codes.length || !codes.every(code => ALLOWED_EPSG_CODES.has(code))) {
    throw new PragueDatumError(
      `${label} vertical or horizontal datum mismatch: declared "${trimmed}", expected ${PRAGUE_CRS} / ${PRAGUE_VERTICAL_CRS} (Bpv).`,
    );
  }
}

export interface XmlTagScanner {
  sawSrs: boolean;
  feed(chunk: string): void;
  flush(): void;
}

/**
 * Scan complete XML opening tags across arbitrary chunk splits so padded or multiline `srsName`
 * attributes and `<!DOCTYPE` declarations can never slip past a fixed overlap window.
 */
export function createXmlTagScanner(label: string, allowUnknown: boolean): XmlTagScanner {
  let mode: 'text' | 'tag' | 'comment' | 'cdata' = 'text';
  let pending = '';
  let quote: '"' | "'" | '' = '';
  const scanner: XmlTagScanner = {
    sawSrs: false,
    feed(chunk: string) {
      let i = 0;
      while (i < chunk.length) {
        if (mode === 'text') {
          const lt = chunk.indexOf('<', i);
          if (lt < 0) return;
          mode = 'tag';
          quote = '';
          pending = '<';
          i = lt + 1;
          continue;
        }
        if (mode === 'comment' || mode === 'cdata') {
          const endToken = mode === 'comment' ? '-->' : ']]>';
          const combined = pending + chunk.slice(i);
          const endIdx = combined.indexOf(endToken);
          if (endIdx < 0) {
            pending = combined.slice(Math.max(0, combined.length - 2));
            return;
          }
          i += endIdx + endToken.length - pending.length;
          pending = '';
          mode = 'text';
          continue;
        }
        const ch = chunk[i++];
        pending += ch;
        if (pending.length > MAX_OPEN_TAG_CHARS) {
          throw new Error(`${label} XML opening tag exceeds framing budget`);
        }
        if (!quote) {
          if (pending === '<!--') { mode = 'comment'; pending = ''; continue; }
          if (pending === '<![CDATA[') { mode = 'cdata'; pending = ''; continue; }
          if (pending.length === 9 && /^<!DOCTYPE$/i.test(pending)) {
            throw new Error(`${label} contains forbidden DTD`);
          }
          if (ch === '"' || ch === "'") { quote = ch; continue; }
          if (ch === '>') {
            inspectTag(pending, label, allowUnknown, scanner);
            pending = '';
            mode = 'text';
          }
        } else if (ch === quote) {
          quote = '';
        }
      }
    },
    flush() {
      if (mode === 'tag' && pending) inspectTag(pending, label, allowUnknown, scanner);
      pending = '';
      mode = 'text';
      quote = '';
    },
  };
  return scanner;
}

function inspectTag(tag: string, label: string, allowUnknown: boolean, scanner: XmlTagScanner): void {
  if (/^<!DOCTYPE\b/i.test(tag)) throw new Error(`${label} contains forbidden DTD`);
  if (tag.startsWith('<!--') || tag.startsWith('</')) return;
  for (const match of tag.matchAll(SRS_NAME_ATTR)) {
    scanner.sawSrs = true;
    verifyPragueSrsName(match[2], label, allowUnknown);
  }
}

export function intersectsBounds(a: ContextBounds, b: ContextBounds): boolean {
  return a[0] <= b[2] && a[1] <= b[3] && a[2] >= b[0] && a[3] >= b[1];
}

export interface PragueClient {
  requests: number;
  bytes: number;
  readonly maxRequests: number;
  readonly maxBytes: number;
  remainingBytes(): number;
  exhausted(): boolean;
  getBytes(url: string, maxItemBytes: number, kind: 'metadata' | 'data'): Promise<Uint8Array>;
  openStream(url: string, maxItemBytes: number, kind: 'metadata' | 'data'): Promise<AsyncGenerator<Uint8Array>>;
}

export function isDeadlineTimeout(error: unknown, callerSignal?: AbortSignal): boolean {
  if (callerSignal?.aborted) return false;
  return error instanceof DOMException && error.name === 'TimeoutError';
}

export function pragueRequest(
  options: PragueAreaOptions,
  maxRequests: number,
  maxBytes: number,
  cache: RequestCache,
) {
  if (options.expectedVerticalCrs !== undefined && options.expectedVerticalCrs !== PRAGUE_VERTICAL_CRS) {
    throw new PragueDatumError(
      `Prague Bpv (${PRAGUE_VERTICAL_CRS}) datum mismatch: requested ${options.expectedVerticalCrs}; heights are not converted.`,
    );
  }
  const bounds: ContextBounds = [...options.bounds];
  const [w, s, e, n] = bounds;
  const [minX, minY, maxX, maxY] = PRAGUE_NATIVE_BOUNDS;
  if (bounds.length !== 4 || !bounds.every(Number.isFinite) || e <= w || n <= s
    || e - w > MAX_SIDE || n - s > MAX_SIDE || e <= minX || n <= minY || w >= maxX || s >= maxY) {
    throw new RangeError('Prague requires an EPSG:5514 extent intersecting the city envelope, up to 1 km per side');
  }
  options.signal?.throwIfAborted();
  const baseTimeoutMs = options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? Math.min(MAX_SCALED_TIMEOUT_MS, options.timeoutMs)
    : DEFAULT_TIMEOUT_MS;
  const startedAt = performance.now();
  let deadline = startedAt + baseTimeoutMs;
  const deadlineController = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const armTimer = (remainingMs: number) => {
    if (timer !== null) clearTimeout(timer);
    if (remainingMs <= 0) {
      deadlineController.abort(new DOMException('The Prague request took too long.', 'TimeoutError'));
      return;
    }
    timer = setTimeout(() => {
      deadlineController.abort(new DOMException('The Prague request took too long.', 'TimeoutError'));
    }, remainingMs);
  };
  armTimer(baseTimeoutMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadlineController.signal])
    : deadlineController.signal;
  const fetchResource = options.fetch ?? globalThis.fetch;
  const state = { requests: 0, bytes: 0 };

  const scaleDeadlineForBytes = (declaredBytes: number) => {
    if (options.timeoutMs !== undefined || declaredBytes <= 0 || deadlineController.signal.aborted) return;
    // Allow ~2 MiB/s transfer headroom on top of the 30 s base up to 180 s for large 182 MiB LoD2 sheets.
    const scaledTotal = Math.min(MAX_SCALED_TIMEOUT_MS, baseTimeoutMs + Math.ceil(declaredBytes / (2 * 1024 * 1024)) * 1000);
    const nextDeadline = startedAt + scaledTotal;
    if (nextDeadline > deadline) {
      deadline = nextDeadline;
      armTimer(Math.max(1, Math.ceil(deadline - performance.now())));
    }
  };

  const dispose = () => {
    if (timer !== null) { clearTimeout(timer); timer = null; }
  };

  const checkTime = () => {
    options.signal?.throwIfAborted();
    if (deadlineController.signal.aborted || performance.now() > deadline) {
      throw new DOMException('The Prague request took too long.', 'TimeoutError');
    }
  };

  const raceDeadline = async <T>(pending: Promise<T>): Promise<T> => {
    checkTime();
    const remainingMs = Math.max(0, deadline - performance.now());
    let opTimer: ReturnType<typeof setTimeout> | null = null;
    let onAbort: (() => void) | null = null;
    try {
      return await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
          signal.addEventListener('abort', onAbort, { once: true });
          opTimer = setTimeout(() => reject(new DOMException('The Prague request took too long.', 'TimeoutError')), remainingMs);
        }),
      ]);
    } finally {
      if (opTimer !== null) clearTimeout(opTimer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  };

  const requestOnce = async (url: string, kind: 'metadata' | 'data'): Promise<Response> => {
    assertPinnedPragueUrl(url, kind);
    checkTime();
    if (state.requests >= maxRequests) throw new RangeError('Prague request budget exhausted');
    state.requests += 1;
    const rawPromise = fetchResource(url, {
      cache,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal,
    });
    let response: Response;
    try {
      response = await raceDeadline(rawPromise);
    } catch (error) {
      void rawPromise.then(late => late.body?.cancel()).catch(() => { /* swallow-ok: late fetch cleanup after abort/timeout */ });
      throw error;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => { /* swallow-ok: draining error response body */ });
      throw new Error(`HTTP ${response.status}`);
    }
    return response;
  };

  const client: PragueClient = {
    get requests() { return state.requests; },
    get bytes() { return state.bytes; },
    maxRequests,
    maxBytes,
    remainingBytes: () => Math.max(0, maxBytes - state.bytes),
    exhausted: () => state.requests >= maxRequests || state.bytes >= maxBytes,
    async openStream(url, maxItemBytes, kind) {
      const remaining = maxBytes - state.bytes;
      const limit = Math.min(remaining, maxItemBytes);
      if (limit <= 0) throw new RangeError('Prague transfer budget exhausted');
      const response = await requestOnce(url, kind);
      const rawLength = response.headers.get('content-length');
      const contentLength = rawLength !== null && Number.isSafeInteger(Number(rawLength)) && Number(rawLength) >= 0
        ? Number(rawLength)
        : null;
      if (contentLength !== null && contentLength > limit) {
        await response.body?.cancel().catch(() => { /* swallow-ok: oversize resource skipped before reading */ });
        throw new RangeError('Prague sheet size exceeds transfer budget');
      }
      async function* chunks(): AsyncGenerator<Uint8Array> {
        if (!response.body) return;
        const reader = response.body.getReader();
        let itemBytes = 0;
        try {
          for (;;) {
            const { done, value } = await raceDeadline(reader.read());
            if (done) break;
            itemBytes += value.byteLength;
            if (itemBytes > limit || state.bytes + value.byteLength > maxBytes) {
              throw new RangeError('Prague response exceeded byte budget');
            }
            state.bytes += value.byteLength;
            yield value;
          }
        } finally {
          const cleanup = reader.cancel()
            .catch(() => { /* swallow-ok: reader cleanup after abort or budget stop */ })
            .finally(() => {
              try { reader.releaseLock(); } catch { /* swallow-ok: reader already unlocked */ }
            });
          if (deadlineController.signal.aborted || options.signal?.aborted || performance.now() > deadline) {
            void cleanup;
          } else {
            await cleanup;
          }
        }
      }
      return chunks();
    },
    async getBytes(url, maxItemBytes, kind) {
      const stream = await client.openStream(url, maxItemBytes, kind);
      const parts: Uint8Array[] = [];
      let total = 0;
      for await (const chunk of stream) {
        parts.push(chunk);
        total += chunk.byteLength;
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const part of parts) {
        merged.set(part, offset);
        offset += part.byteLength;
      }
      return merged;
    },
  };

  return { bounds, signal, callerSignal: options.signal, client, checkTime, scaleDeadlineForBytes, dispose };
}

export function coverage(bounds: ContextBounds, reasons: string[], extent: ContextBounds | null): ContextSnapshotLayer['coverage'] {
  return { status: reasons.length ? 'partial' : 'complete', requestedExtent: bounds, receivedExtent: extent, reasons };
}

export function pragueError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
