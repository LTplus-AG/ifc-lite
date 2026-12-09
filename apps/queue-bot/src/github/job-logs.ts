/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Log excerpts for failed queue jobs, the input `classify()` matches its
 * signatures against.
 *
 * The excerpt is a window around the FIRST failure marker in the log
 * (`not ok`, `FAIL`, `Error:`, `##[error]`, a Rust panic, a compiler
 * error), followed by the log's last lines: in turbo-wrapped jobs the
 * failing assertion sits far above the summary, while the runner's own
 * verdict can be near the end. A small set of diagnostic lines is also kept
 * across the bounded read, even when retry and cleanup bury them. Lines lose
 * GitHub's timestamp prefix, are clipped and scrubbed, so an excerpt stays
 * under ~16 KB and carries no signed URL or token.
 * GitHub returns a signed blob redirect for the job log. Follow the redirect
 * without credentials and report any download failure with its stage and status.
 */

import type { GitHubClient } from './client.js';
import type { LogStage } from '../core/job-log.js';
import { BudgetExceededError, RateLimitError } from './errors.js';

/** Where a job-log download failed. */
export type LogFetchStage = Exclude<LogStage, 'not-read'>;

export const EXCERPT_LINES = 40;
/** Last lines of the log appended after the marker window. */
export const TAIL_LINES = 12;
/** Lines kept before the first marker, for context. */
const LEAD = 10;
const MAX_LINE = 300;
/** Bytes kept from the start of the log, where the first marker is looked for. */
export const HEAD_BYTES = 1024 * 1024;
/** Bytes kept from the end of the log. */
export const TAIL_BYTES = 64 * 1024;
/** Bytes read before the download is cut off; the real tail is then fetched with a Range request. */
export const MAX_READ_BYTES = 8 * 1024 * 1024;

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;

export const FAILURE_MARKERS: readonly RegExp[] = [
  /^not ok\b/,
  /(^|\s)FAIL(\s|$)/,
  /\bError:/,
  /##\[error\]/,
  /panicked at/,
  /^error(\[E\d+\])?:/,
];

export type JobLogResult =
  | { ok: true; excerpt: string; marker: string | null; truncated: boolean }
  | { ok: false; stage: LogFetchStage; status: number | null; detail: string };

/**
 * Email redaction in linear time. The plain `[local]+@domain` pattern is
 * retried from every position inside a run of local-part characters that is
 * not followed by `@`, and each retry rescans the rest of the run: quadratic
 * in the run length. A 1 KB alphanumeric line cost ~0.6 ms, a 100 KB one
 * (base64, minified output, no newlines) ~6 s, past the Worker's CPU budget.
 * Here the whole run is consumed once and the `@domain` part is optional, so
 * the engine never backtracks into the run; runs without a domain are put
 * back unchanged. `@` is not a local-part character, so an email can only
 * start at the beginning of such a run, and the matches are exactly those of
 * the plain pattern.
 */
const EMAIL_RUN = /[A-Za-z0-9._%+-]+(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})?/g;

/** Removes credentials and personal data a log line might carry. */
export function scrub(line: string): string {
  return line
    .replace(/\b(gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,})/g, '***')
    .replace(/\b(Bearer|token)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 ***')
    .replace(/([?&](?:sig|se|sp|sv|sr|skoid|sktid|skt|ske|sks|skv)=)[^&\s"']+/gi, '$1***')
    .replace(EMAIL_RUN, (run: string, domain: string | undefined) => (domain === undefined ? run : '<email>'));
}

function clean(line: string): string {
  const s = scrub(line.replace(TIMESTAMP, '').replace(/\r$/, ''));
  return s.length > MAX_LINE ? `${s.slice(0, MAX_LINE - 1)}…` : s;
}

function lines(text: string): string[] {
  const all = text.split('\n').map(clean);
  while (all.length > 0 && all[all.length - 1] === '') all.pop();
  return all;
}

function firstMarker(all: readonly string[]): number {
  return all.findIndex((l) => FAILURE_MARKERS.some((m) => m.test(l)));
}

/** The first failure-marker line of a log, trimmed and scrubbed, or null. */
export function firstMarkerLine(log: string): string | null {
  const all = lines(log);
  const i = firstMarker(all);
  return i < 0 ? null : all[i].trim();
}

/** The first failure window plus the log tail, supplied separately for oversized logs. */
export function excerptAroundFirstFailure(log: string, count = EXCERPT_LINES, tail?: string): string {
  const all = lines(log);
  const first = firstMarker(all);
  if (first < 0 && tail === undefined) return all.slice(-count).join('\n');
  const start = first < 0 ? Math.max(0, all.length - count) : Math.max(0, first - LEAD);
  const window = all.slice(start, start + count);
  if (tail === undefined) {
    const end = start + window.length;
    if (end >= all.length) return window.join('\n');
    const from = Math.max(end, all.length - TAIL_LINES);
    return [...window, ...(from > end ? ['…'] : []), ...all.slice(from)].join('\n');
  }
  const tailLines = lines(tail).slice(-TAIL_LINES);
  return [...window, '…', ...tailLines].join('\n');
}

const RETAINED_DIAGNOSTICS = [
  /^##\[error\]Process completed with exit code 137\.\r?$/,
  /^\s+error: 'Command failed: git status --porcelain'\r?$/,
];

interface MarkerMatch {
  window: string[];
  marker: string;
  /** Non-trailing-blank lines observed after `window` ended (`Infinity` on unread cancellation). */
  afterWindow: number;
}

/**
 * Scans streamed chunks for the first failure marker across the entire read up
 * to `MAX_READ_BYTES` (not just `HEAD_BYTES`), keeping `LEAD` context lines before
 * it and up to `EXCERPT_LINES` total lines without buffering the skipped middle.
 */
class MarkerScanner {
  private readonly decoder = new TextDecoder('utf-8', { fatal: false });
  private parts: string[] = [];
  private lead: string[] = [];
  private window: string[] | null = null;
  private markerLine: string | null = null;
  private afterWindow = 0;
  private trailingBlank = 0;
  readonly diagnostics = new Map<number, string>();

  push(chunk: Uint8Array): void {
    const text = this.decoder.decode(chunk, { stream: true });
    let from = 0;
    let nl = text.indexOf('\n', from);
    while (nl >= 0) {
      const seg = text.slice(from, nl);
      const raw = this.parts.length > 0 ? (this.parts.push(seg), this.parts.join('')) : seg;
      this.parts = [];
      this.feed(raw);
      from = nl + 1;
      nl = text.indexOf('\n', from);
    }
    if (from < text.length) this.parts.push(text.slice(from));
  }

  finish(eof = true): MarkerMatch | null {
    if (eof) {
      const tail = this.decoder.decode();
      if (tail.length > 0) this.parts.push(tail);
      if (this.parts.length > 0) this.feed(this.parts.join(''));
    }
    if (eof && this.window !== null && this.afterWindow === 0) {
      while (this.window.at(-1) === '') this.window.pop();
    }
    this.parts = [];
    return this.window && this.markerLine ? { window: this.window, marker: this.markerLine, afterWindow: eof ? this.afterWindow : Infinity } : null;
  }

  private feed(raw: string): void {
    const line = raw.replace(TIMESTAMP, '');
    const diagnostic = RETAINED_DIAGNOSTICS.findIndex((pattern) => pattern.test(line));
    if (diagnostic < 0 && this.done()) return;
    const cleaned = clean(raw);
    if (diagnostic >= 0) this.diagnostics.set(diagnostic, cleaned);
    if (!this.done()) this.feedCleaned(cleaned);
  }

  private done(): boolean {
    return this.window !== null && this.window.length >= EXCERPT_LINES && this.afterWindow > TAIL_LINES;
  }

  private feedCleaned(line: string): void {
    if (this.window !== null) {
      if (this.window.length < EXCERPT_LINES) this.window.push(line);
      else if (line === '') this.trailingBlank += 1;
      else {
        this.afterWindow += this.trailingBlank + 1;
        this.trailingBlank = 0;
      }
      return;
    }
    if (FAILURE_MARKERS.some((m) => m.test(line))) {
      this.markerLine = line.trim();
      this.window = [...this.lead, line];
      this.lead = [];
      return;
    }
    this.lead.push(line);
    if (this.lead.length > LEAD) this.lead.shift();
  }
}

interface Body {
  head: string;
  /** The separately read end of the log, when it was too large to keep whole. */
  tail?: string;
  /** Excerpt around the first failure marker seen while streaming chunks up to `MAX_READ_BYTES`. */
  firstMatch?: MarkerMatch | null;
  truncated: boolean;
  diagnostics?: readonly string[];
  /** The log passed the read cap and its end could not be read: no terminal verdict to classify from. */
  tailMissing?: { stage: LogFetchStage; status: number | null; detail: string };
}

/**
 * Reads at most `MAX_READ_BYTES`, keeping the first `HEAD_BYTES` and the last
 * `TAIL_BYTES`. `before` is the byte just ahead of the kept tail (null when
 * there is none), so a tail that begins on a line boundary keeps its first line.
 */
async function readBounded(res: Response): Promise<{ head: Uint8Array; tail: Uint8Array | null; before: number | null; over: boolean; firstMatch: MarkerMatch | null; diagnostics: string[] }> {
  const headParts: Uint8Array[] = [];
  let headLen = 0;
  let tailParts: Uint8Array[] = [];
  let tailLen = 0;
  let total = 0;
  let before: number | null = null;
  if (!res.body) return { head: new Uint8Array(0), tail: null, before: null, over: false, firstMatch: null, diagnostics: [] };
  const scanner = new MarkerScanner();
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    scanner.push(value);
    total += value.byteLength;
    let chunk = value;
    if (headLen < HEAD_BYTES) {
      const take = chunk.subarray(0, HEAD_BYTES - headLen);
      headParts.push(take);
      headLen += take.byteLength;
      chunk = chunk.subarray(take.byteLength);
    }
    if (chunk.byteLength > 0) {
      if (tailParts.length === 0 && before === null && headLen > 0) before = headParts[headParts.length - 1].at(-1) ?? null;
      tailParts.push(chunk);
      tailLen += chunk.byteLength;
      while (tailParts.length > 1 && tailLen - tailParts[0].byteLength >= TAIL_BYTES) {
        tailLen -= tailParts[0].byteLength;
        before = tailParts[0].at(-1) ?? before;
        tailParts = tailParts.slice(1);
      }
    }
    if (total > MAX_READ_BYTES) {
      await reader.cancel().catch(() => {
        /* swallow-ok: the bytes past the cap are not wanted; a failed cancel only leaves the stream to GC */
      });
      return { head: concat(headParts), tail: null, before: null, over: true, firstMatch: scanner.finish(false), diagnostics: [...scanner.diagnostics.values()] };
    }
  }
  const tail = tailLen > 0 ? concat(tailParts) : null;
  const firstMatch = scanner.finish();
  const result = { head: concat(headParts), tail, before, over: false, firstMatch, diagnostics: [...scanner.diagnostics.values()] };
  if (tail && tail.byteLength > TAIL_BYTES) {
    const cut = tail.byteLength - TAIL_BYTES;
    return { ...result, tail: tail.subarray(cut), before: tail[cut - 1] };
  }
  return result;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

const decode = (b: Uint8Array): string => new TextDecoder('utf-8', { fatal: false }).decode(b);
const NEWLINE = 0x0a;
/** A tail read from the middle of a log may start mid-line: drop that partial line, unless the byte before it ended a line. */
const fromLineStart = (tail: Uint8Array, before: number | null): string => {
  const s = decode(tail);
  return before === NEWLINE ? s : s.slice(s.indexOf('\n') + 1);
};

async function readBody(client: GitHubClient, res: Response, url: string | null): Promise<Body> {
  const { head, tail, before, over, firstMatch, diagnostics } = await readBounded(res);
  const headText = decode(head);
  if (!over) {
    if (tail === null) return { head: headText, firstMatch, diagnostics, truncated: false };
    // The log was larger than head + tail: the middle was dropped.
    return { head: headText, tail: fromLineStart(tail, before), firstMatch, diagnostics, truncated: true };
  }
  // Too large to read through: ask storage for the real end. One byte more
  // than kept says whether the kept tail starts on a line boundary.
  if (url === null) return { head: headText, firstMatch, truncated: true, tailMissing: { stage: 'logs-request', status: null, detail: 'log larger than the read cap and served without a link to read its end' } };
  let status: number | null = null;
  let detail = 'log larger than the read cap and its end could not be read';
  try {
    const r = await fetchSigned(client, url, { range: `bytes=-${TAIL_BYTES + 1}` });
    status = r.status;
    if (r.status === 206) {
      const { head: end, diagnostics: tailDiagnostics } = await readBounded(r);
      const tail = fromLineStart(end.subarray(1), end.length > 0 ? end[0] : null);
      return { head: headText, tail, firstMatch, diagnostics: [...diagnostics, ...tailDiagnostics], truncated: true };
    }
    await r.body?.cancel().catch(() => {
      /* swallow-ok: an unused range answer; a failed cancel only leaves the stream to GC */
    });
  } catch (error) {
    detail = `${detail}: ${messageOf(error)}`;
  }
  return { head: headText, firstMatch, truncated: true, tailMissing: { stage: 'blob-fetch', status, detail } };
}

function withDiagnostics(excerpt: string, diagnostics: readonly string[] = []): string {
  if (diagnostics.length === 0) return excerpt;
  const excerptLines = excerpt.split('\n');
  const missing = [...new Set(diagnostics)].filter((line) => !excerptLines.includes(line));
  return missing.length === 0 ? excerpt : [excerpt, '…', ...missing].join('\n');
}

function result(body: Body): JobLogResult {
  // Never classify a log whose terminal verdict was not read.
  if (body.tailMissing) return fail(body.tailMissing.stage, body.tailMissing.status, body.tailMissing.detail);
  if (body.truncated && body.tail !== undefined && body.firstMatch) {
    const { window, marker, afterWindow } = body.firstMatch;
    const keepTail = afterWindow > 0 ? lines(body.tail).slice(-Math.min(afterWindow, TAIL_LINES)) : [];
    return { ok: true, excerpt: withDiagnostics([...window, ...(afterWindow > TAIL_LINES ? ['…'] : []), ...keepTail].join('\n'), body.diagnostics), marker, truncated: true };
  }
  const excerpt = excerptAroundFirstFailure(body.head, EXCERPT_LINES, body.tail);
  const marker = firstMarkerLine(body.head) ?? (body.tail !== undefined ? firstMarkerLine(body.tail) : null);
  return { ok: true, excerpt: withDiagnostics(excerpt, body.diagnostics), marker, truncated: body.truncated };
}

const fail = (stage: LogFetchStage, status: number | null, detail: string): JobLogResult => ({ ok: false, stage, status, detail: scrub(detail).slice(0, 200) });

/**
 * Downloads one job's log and returns its excerpt and first marker line, or
 * where the download failed. Rate-limit and budget errors propagate: the tick
 * stops reading, it does not classify around them.
 */
export async function readJobLog(client: GitHubClient, api: string, jobId: number): Promise<JobLogResult> {
  let res: Response;
  try {
    res = await client.getManualRedirect(`${api}/actions/jobs/${jobId}/logs`);
  } catch (error) {
    if (isQuotaError(error)) throw error;
    return fail('logs-request', null, messageOf(error));
  }
  let url: string | null = null;
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {
      /* swallow-ok: the redirect body is never read; a failed cancel only leaves the stream to GC */
    });
    const location = res.headers.get('location');
    if (!location) return fail('redirect', res.status, 'redirect without a Location header');
    url = location;
    try {
      res = await fetchSigned(client, location);
    } catch (error) {
      return fail('blob-fetch', null, messageOf(error));
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return fail('blob-fetch', res.status, text.slice(0, 200) || res.statusText);
    }
  } else if (!res.ok) {
    // 404: no such job or no access; 410: the log expired (retention).
    const text = await res.text().catch(() => '');
    return fail('logs-request', res.status, text.slice(0, 200) || res.statusText);
  }
  try {
    return result(await readBody(client, res, url));
  } catch (error) {
    return fail('parse', res.status, messageOf(error));
  }
}

function isQuotaError(error: unknown): boolean {
  return error instanceof RateLimitError || error instanceof BudgetExceededError;
}

/** Fetch a signed blob URL without sending API credentials or headers. */
export function fetchSigned(client: GitHubClient, url: string, headers: Record<string, string> = {}): Promise<Response> {
  if (new URL(url).hostname.endsWith('api.github.com')) throw new Error('fetchSigned is for signed download links, not the API');
  return client.rawFetch(url, { method: 'GET', redirect: 'follow', headers });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
