/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * lcadata.ch adapter: KBOB editions served as `lcadata/dataset@1` documents
 * at `/api/kbob/datasets/<edition>`. The package ships no KBOB data; callers
 * load it from here (or from a file through `staticSource`).
 */

import { DatasetError, parseDataset, type LcaDataSource } from './dataset.js';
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

/** The KBOB label lcadata.ch names an edition by: `2009-1-2022-v9.0` → `9.0`; `latest` → `current`. */
export function kbobEditionLabel(version: string): string {
  const alias = version.toLowerCase();
  if (alias === 'latest' || alias === 'current') return 'current';
  const at = version.lastIndexOf('-v');
  return at >= 0 && at + 2 < version.length ? version.slice(at + 2) : version;
}

export function lcadataSource(options: LcadataOptions = {}): LcaDataSource {
  const { version = 'current', apiKey, baseUrl = LCADATA_BASE_URL } = options;
  const edition = kbobEditionLabel(version);
  const url = `${trimEnd(baseUrl, '/')}/api/kbob/datasets/${encodeURIComponent(edition)}`;
  return {
    async load(signal) {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      // Resolved per load, so a fetch installed after construction is used.
      const response = await (options.fetch ?? globalThis.fetch)(url, { headers, signal });
      if (!response.ok) {
        // Release the connection; an unread body holds it in Node until GC. Not
        // awaited: a cancel that never settles must not delay the status error.
        void Promise.resolve()
          .then(() => response.body?.cancel?.())
          .catch(() => {
            /* swallow-ok: a body that cannot cancel (old polyfills, locked stream) must not hide the status error */
          });
        throw new DatasetError(`lcadata.ch answered ${response.status} for ${url}`);
      }
      // Read, then parse: an abort or a dropped connection keeps its own error.
      const text = await response.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch (err) {
        throw new DatasetError(`lcadata.ch sent a body that is not JSON for ${url}: ${err instanceof Error ? err.message : String(err)}`);
      }
      const dataset = parseDataset(body);
      // A full key must match exactly; a label matches any key that ends in it.
      const pinned = edition === 'current' ? true : edition === version ? kbobEditionLabel(dataset.version) === edition : dataset.version === version;
      if (!pinned) {
        throw new DatasetError(`asked lcadata.ch for '${version}', got '${dataset.version}'`);
      }
      return dataset;
    },
  };
}
