/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Parquet stream timing logs stay quiet by default in Node, route to stderr
 * under IFC_DEBUG=true, and keep `console.log` in browser/worker bundles even
 * when a process shim is present without `window`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { consumeParquetStream } from './parquet-stream-events.js';

function sseResponse(): Response {
  const body = [
    'data: {"type":"start","total_estimate":0,"cache_key":"0123456789abcdef0123"}\n\n',
    'data: {"type":"complete","stats":{"total_meshes":0,"total_vertices":0,"total_triangles":0,"parse_time_ms":0,"geometry_time_ms":0,"total_time_ms":0,"from_cache":false},"metadata":{"schema_version":"IFC4","entity_count":0,"geometry_entity_count":0,"coordinate_info":{"origin_shift":[0,0,0],"is_geo_referenced":false}}}\n\n',
  ].join('');
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('server-client Node diagnostic routing', () => {
  it('stays quiet in Node by default and writes timing lines to stderr only under IFC_DEBUG=true', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const prev = process.env.IFC_DEBUG;

    try {
      delete process.env.IFC_DEBUG;
      await consumeParquetStream(sseResponse(), () => {}, 0);
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();

      process.env.IFC_DEBUG = 'true';
      await consumeParquetStream(sseResponse(), () => {}, 0);
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('[client] Stream started:'));
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('[client] Stream complete:'));
    } finally {
      if (prev === undefined) delete process.env.IFC_DEBUG;
      else process.env.IFC_DEBUG = prev;
    }
  });

  it('keeps console.log in a windowless browser worker bundle with a process shim', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const g = globalThis as Record<string, unknown>;
    const hadWindow = 'window' in g;
    const prevWindow = g.window;
    const prevProcess = g.process;

    try {
      delete g.window;
      g.process = { versions: { node: '22.0.0' }, env: { IFC_DEBUG: 'true' } };
      await consumeParquetStream(sseResponse(), () => {}, 0);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('[client] Stream started:'));
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      g.process = prevProcess;
      if (hadWindow) g.window = prevWindow;
      else delete g.window;
    }
  });
});
