/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** lcadata.ch adapter: KBOB editions served as `lcadata/dataset@1` documents. */

import { DatasetError, parseDataset, type LcaDataSource } from './dataset.js';
import { trimChar } from './normalize.js';

export interface LcadataOptions {
  /** Edition key such as `2009-1-2022-v8.02`, or `latest`. Pin one for reproducible results. */
  version?: string;
  /** Sent as a bearer token. Never ship a key in browser code; use a proxy `baseUrl` there. */
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}

const LCADATA_BASE_URL = 'https://www.lcadata.ch';

export function lcadataSource(options: LcadataOptions = {}): LcaDataSource {
  const { version = 'latest', apiKey, baseUrl = LCADATA_BASE_URL } = options;
  const url = `${trimChar(baseUrl, '/')}/api/v1/datasets/kbob/${encodeURIComponent(version)}`;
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
      if (version !== 'latest' && dataset.version !== version) {
        throw new DatasetError(`asked lcadata.ch for '${version}', got '${dataset.version}'`);
      }
      return dataset;
    },
  };
}
