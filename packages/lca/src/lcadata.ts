/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * lcadata.ch adapter: KBOB editions served as `lcadata/dataset@1` documents
 * at `/api/kbob/datasets/<edition>`. The package ships no KBOB data; callers
 * load it from here (or from a file through `staticSource`).
 */

import { DatasetError, parseDataset, type LcaDataset, type LcaDataSource } from './dataset.js';
import { trimEnd } from './clean.js';

export interface LcadataOptions {
  /**
   * `current` (the default), an edition key such as `2009-1-2022-v9.0`, or its
   * KBOB label `9.0`. `latest` means `current`. Pin one for reproducible results.
   */
  version?: string;
  /** Sent as a bearer token. Reads need none; never ship a key in browser code (use a proxy `baseUrl`). */
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}

const LCADATA_BASE_URL = 'https://www.lcadata.ch';

/** A KBOB label (`9.0`) and a full edition key (`2009-1-2022-v9.0`: recommendation, then label). */
const LABEL = /^\d+(?:\.\d+)*$/;
const KEY = /^\d{4}-\d+-\d{4}-v(\d+(?:\.\d+)*)$/;

/**
 * The KBOB label of an edition: `2009-1-2022-v9.0` → `9.0`,
 * `9.0` → `9.0`, `latest` or `current` → `current`. Anything else throws
 * {@link DatasetError}, so the result is always safe in a URL or file name.
 */
export function kbobEditionLabel(version: string): string {
  const alias = version.toLowerCase();
  if (alias === 'latest' || alias === 'current') return 'current';
  if (LABEL.test(version)) return version;
  const key = KEY.exec(version);
  if (key) return key[1];
  throw new DatasetError(`'${version}' is not a KBOB edition (current, a label such as 9.0, or a key such as 2009-1-2022-v9.0)`);
}

/**
 * Whether a dataset of edition `actual` satisfies the request `requested`:
 * `current` takes any full edition key (never another string, which callers would print, #13728),
 * a full key must match exactly, and a label
 * matches itself or any full key ending in it. Throws {@link DatasetError}
 * when `requested` is not an edition (see {@link kbobEditionLabel}).
 */
export function matchesEdition(requested: string, actual: string): boolean {
  const label = kbobEditionLabel(requested);
  if (label === 'current') return KEY.test(actual);
  if (KEY.test(requested)) return actual === requested;
  return actual === label || KEY.exec(actual)?.[1] === label;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
/** A KBOB edition is about 0.4 MB; anything far larger is not one, and is not read into memory. */
const MAX_BODY_BYTES = 16 * 1024 * 1024;

function cancelQuietly(response: Response): void {
  // Not awaited: a cancel that never settles must not delay the error the caller is about to get.
  void Promise.resolve()
    .then(() => response.body?.cancel?.())
    .catch(() => {
      /* swallow-ok: a body that cannot cancel (old polyfills, locked stream) must not hide the real error */
    });
}

/** The body as text, refused once it passes {@link MAX_BODY_BYTES}, declared or streamed. */
async function readCapped(response: Response, url: string): Promise<string> {
  const tooLarge = () => new DatasetError(`lcadata.ch sent more than ${MAX_BODY_BYTES} bytes for ${url}`);
  if (Number(response.headers.get('content-length')) > MAX_BODY_BYTES) {
    cancelQuietly(response);
    throw tooLarge();
  }
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      void reader.cancel().catch(() => {
        /* swallow-ok: the size refusal below is what matters */
      });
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
  return new TextDecoder().decode(bytes);
}

const SCHEME = '[a-z][a-z\\d+.-]*:';
const ABSOLUTE = new RegExp(`^${SCHEME}`, 'i');
const URL_IN_TEXT = new RegExp(`${SCHEME}//[^\\s'"()<>]+`, 'gi');
/**
 * A query or fragment right after a URL or path, to the next space: a fetch error may quote pathname + search
 * with no scheme, or a normalized href that no exact match finds, and a query may hold `(` or `'`.
 */
const QUERY_IN_TEXT = /([^\s'"()<>?#])[?#]\S*/g;

/** A URL or path fit for an error message: no user, password, query or fragment, which may hold a key. */
export function withoutSecrets(href: string): string {
  return href.split(/[?#]/)[0].replace(new RegExp(`^(${SCHEME}//)[^/@]*@`, 'i'), '$1');
}

/** An error's message, with the cause a refused redirect or connection keeps its reason in. */
function messageWithCause(err: unknown): string {
  if (!(err instanceof Error)) {
    try {
      return String(err);
    } catch {
      return 'an unprintable error';
    }
  }
  // An AggregateError may carry only a code.
  const { cause } = err;
  const why = cause instanceof Error ? cause.message || (cause as { code?: string }).code : undefined;
  return why && !err.message.includes(why) ? `${err.message}: ${why}` : err.message;
}

/** An absolute base must be https (http only on this machine); a path stays same-origin. */
function checkBaseUrl(baseUrl: string): void {
  // URL parsing drops leading and trailing spaces and control characters, and tab, CR and LF anywhere, so the
  // checks below would test a different URL than fetch requests. Refused outright, not echoed.
  if ([...baseUrl].some((c) => c.charCodeAt(0) <= 0x20 || c.charCodeAt(0) === 0x7f)) {
    throw new DatasetError('lcadata base URL must not contain spaces or control characters');
  }
  // `//host`, and `/\host` or `\\host` that WHATWG URL parsing reads the same way.
  if (/^[/\\]{2}/.test(baseUrl)) throw new DatasetError('lcadata base URL must be https:// or a path, not scheme-relative (//host)');
  if (!ABSOLUTE.test(baseUrl)) return;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new DatasetError('lcadata base URL is not a URL');
  }
  // fetch refuses them anyway, and quotes the whole URL when it does. Not echoed here either.
  if (url.username || url.password) {
    throw new DatasetError('lcadata base URL must not carry a user or password; pass apiKey instead');
  }
  if (url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))) return;
  throw new DatasetError(`lcadata base URL must be https (http only for localhost), got ${url.protocol}//${url.host}`);
}

/**
 * A source for one KBOB edition on lcadata.ch (or a mirror at `baseUrl`). Throws
 * {@link DatasetError} at once for a bad `baseUrl` or `version`. `load()` rejects with DatasetError for a
 * failed request, an HTTP error or a bad document, naming the URL without secrets; an abort keeps its own error.
 */
export function lcadataSource(options: LcadataOptions = {}): LcaDataSource {
  const { version = 'current', apiKey, baseUrl = LCADATA_BASE_URL } = options;
  // Checked here, so a bad base or edition throws before any request and apart from network errors.
  checkBaseUrl(baseUrl);
  const edition = kbobEditionLabel(version);
  // A full key is asked for as is; lcadata.ch serves a key and its label alike.
  // The dataset path goes on the base's path; a query or fragment (a proxy's key, say) stays after it (#13714).
  const [, basePath = '', baseTail = ''] = /^([^?#]*)(.*)$/s.exec(baseUrl) ?? [];
  const datasetPath = `/api/kbob/datasets/${encodeURIComponent(edition === 'current' ? edition : version)}`;
  const url = `${trimEnd(basePath, '/')}${datasetPath}${baseTail}`;
  const shown = withoutSecrets(url);
  // A control character would make fetch reject the header, quoting it.
  if (apiKey !== undefined && [...apiKey].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) {
    throw new DatasetError('apiKey must not contain control characters such as a newline');
  }
  /** Text from fetch or the server, fit for an error: the URL only as `shown`, no other URL's secrets, no key. */
  const redact = (text: string): string => {
    // The exact URL, then the key before any pattern could cut it short (a `#` in it, say), then queries, then user info.
    let scrubbed = text.split(url).join(shown);
    if (apiKey) scrubbed = scrubbed.split(apiKey).join('<apiKey>');
    return scrubbed.replace(QUERY_IN_TEXT, '$1').replace(URL_IN_TEXT, withoutSecrets);
  };

  async function fetchDataset(signal?: AbortSignal): Promise<LcaDataset> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    // Resolved per load, so a fetch installed after construction is used.
    // No redirect is followed, so no request (or key) ever reaches a host other than the one asked.
    const response = await (options.fetch ?? globalThis.fetch)(url, { headers, signal, redirect: 'error' });
    if (!response.ok) {
      // Release the connection; an unread body holds it in Node until GC.
      cancelQuietly(response);
      const { status } = response;
      throw new DatasetError(
        status === 404 ? `lcadata.ch has no KBOB edition '${version}' (404 for ${shown})` : `lcadata.ch answered ${status} for ${shown}`,
        { status },
      );
    }
    const text = await readCapped(response, shown);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      // JSON.parse quotes the body, which may echo anything the server was sent.
      throw new DatasetError(`lcadata.ch sent a body that is not JSON for ${shown}`);
    }
    // Nothing the server sent is quoted from here on: it may echo the request, query and all.
    let dataset: LcaDataset;
    try {
      dataset = parseDataset(body);
    } catch {
      throw new DatasetError(`lcadata.ch sent a document for ${shown} that is not a valid lcadata/dataset@1 dataset`);
    }
    if (!matchesEdition(version, dataset.version)) {
      throw new DatasetError(`asked lcadata.ch for '${version}', got another edition`);
    }
    return dataset;
  }

  return {
    async load(signal) {
      try {
        return await fetchDataset(signal);
      } catch (err) {
        // Once the caller's signal fired, the rejection is its reason, whatever error raced it. An abort or
        // timeout from elsewhere keeps its name, so callers can tell a cancel from a failure, but not a secret.
        if (signal?.aborted) throw signal.reason ?? new DOMException('This operation was aborted', 'AbortError');
        if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
          // Its cause may quote the URL too: rebuilt without it when anything needed redacting.
          const clean = redact(messageWithCause(err)) === messageWithCause(err);
          throw clean ? err : new DOMException(redact(err.message), err.name);
        }
        // Everything else is redacted at this boundary: fetch's own errors quote the URL and headers, key and all.
        if (err instanceof DatasetError) throw new DatasetError(redact(err.message), { status: err.status });
        throw new DatasetError(`could not reach ${shown}: ${redact(messageWithCause(err))}`);
      }
    },
  };
}
