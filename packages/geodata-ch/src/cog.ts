/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CachedResponse, HttpClient } from './http.js';

/** Open a COG through the package's HTTP client, so range reads share its rate limit, retries and cache. */
export async function openCog(http: Pick<HttpClient, 'get'>, url: string, options: { signal?: AbortSignal; blockSize?: number } = {}) {
  const gt = await import('geotiff');
  const { signal } = options;
  class Response extends gt.BaseResponse {
    constructor(private readonly r: CachedResponse) {
      super();
    }
    override get status(): number {
      return this.r.status;
    }
    override getHeader(name: string): string | undefined {
      return this.r.headers[name.toLowerCase()];
    }
    override async getData(): Promise<ArrayBuffer> {
      return this.r.body;
    }
  }
  class Client extends gt.BaseClient {
    override async request(init: RequestInit = {}): Promise<Response> {
      const headers = (init.headers ?? {}) as Record<string, string>;
      return new Response(await http.get(this.url, { headers, signal: init.signal ?? signal }));
    }
  }
  // 64 KiB blocks: the header and a few internal tiles per request instead of
  // geotiff's default 1 KiB header probes.
  // geotiff's implementation forwards block options here; its d.ts types only the remote half.
  const sourceOptions: import('geotiff').RemoteSourceOptions & import('geotiff').BlockedSourceOptions = {
    blockSize: options.blockSize ?? 65536,
  };
  return gt.fromCustomClient(new Client(url), sourceOptions, signal);
}

