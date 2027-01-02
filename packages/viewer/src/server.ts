/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewer HTTP server — serves the WebGL viewer and exposes a REST API
 * for external tools to send live commands.
 *
 * This module is framework-agnostic; the CLI wraps it with arg parsing
 * and stdin interaction.
 */

import { createServer, type ServerResponse } from 'node:http';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readFile, realpath, type FileHandle } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { dirname, extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getViewerHtml } from './viewer-html.js';
import { checkRequest, PAGE_FRAME_ANCESTORS } from './request-guard.js';
import { VIEWER_HOST, viewerUrl } from './url.js';
import { handleApiRoute, type CreateHandler } from './server-api.js';
import {
  scanStepStreamForOmittedTextures,
  type OmittedSurfaceTextureSummary,
} from './texture-omission.js';

export { VALID_ACTIONS, type CreateHandler, type CreateResult } from './server-api.js';

/** MIME types for served files */
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.ifc': 'application/octet-stream',
  '.json': 'application/json; charset=utf-8',
};

interface ModelSource {
  readonly path: string;
  readonly dev: bigint;
  readonly ino: bigint;
}

export interface ViewerServerOptions {
  /** Path selected at startup. Use null for an empty viewer or an already loaded model. */
  filePath: string | null;
  /** Original resolved path and file identity for a model loaded before viewer startup. */
  modelSource?: ModelSource;
  /** Display name for the model */
  fileName: string;
  /** Port to listen on (0 = auto) */
  port: number;
  /** Optional handler for /api/create endpoint */
  createHandler?: CreateHandler;
  /** Callback when server is ready */
  onReady?: (port: number, url: string) => void;
  /** Callback on server error */
  onError?: (err: NodeJS.ErrnoException) => void;
}

export interface ViewerServer {
  /** Broadcast a command to all connected viewers */
  broadcast: (data: Record<string, unknown>) => void;
  /** Active SSE client count */
  clientCount: () => number;
  /** Created IFC segments (for export) */
  createdSegments: string[];
  /** Surface textures and UV maps detected in the model that this lightweight viewer omits. */
  omittedSurfaceTextures?: {
    surfaceTextures: number;
    textureMaps: number;
    warning: string;
  };
  /** Close the server */
  close: () => void;
}

/** Resolve the path to @ifc-lite/wasm package */
export function resolvePackageDirFromModuleUrl(moduleUrl: string): string {
  return resolve(dirname(fileURLToPath(moduleUrl)), '..');
}

export function resolveWasmAssetPath(wasmDir: string, requestPath: string): string | null {
  if (!requestPath.startsWith('/wasm/')) {
    return null;
  }

  const relativePath = requestPath.slice('/wasm/'.length);
  if (!relativePath) {
    return null;
  }

  const pkgDir = resolve(wasmDir, 'pkg');
  const assetPath = resolve(pkgDir, relativePath);
  const rel = relative(pkgDir, assetPath);
  if (rel.startsWith('..') || rel === '') {
    return null;
  }

  return assetPath;
}

async function resolveWasmDir(): Promise<string> {
  try {
    // Use import.meta.resolve which understands ESM "exports" maps
    const entryUrl = import.meta.resolve('@ifc-lite/wasm');
    // entryUrl = file:///…/packages/wasm/pkg/ifc-lite.js → we need …/packages/wasm
    return resolvePackageDirFromModuleUrl(entryUrl);
  } catch {
    // Fallback: resolve from the sibling @ifc-lite/wasm package directory.
    // Legitimately silent: `import.meta.resolve` throws on runtimes that
    // don't implement it and in bundles where the specifier isn't resolvable,
    // both of which the workspace-relative layout covers. A genuinely missing
    // wasm directory surfaces as a 404 on the asset request, which is
    // reported there.
    return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'wasm');
  }
}

/** Compare descriptor identities on every platform, including at initial selection. */
async function withModelFile<T>(
  path: string, inspect: (file: FileHandle, info: BigIntStats) => Promise<T> | T,
): Promise<T> {
  if (!(await lstat(path)).isFile()) throw new Error('Select a regular model file.');
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile()) throw new Error('Select a regular model file.');
    return await inspect(file, info);
  } finally {
    await file.close();
  }
}

async function selectedModel(path: string): Promise<ModelSource> {
  const resolved = await realpath(path);
  return withModelFile(resolved, (_, { dev, ino }) => ({ path: resolved, dev, ino }));
}

/** Size and bytes must come from the same open file. Never reopen by name to stream. */
async function serveModel(source: ModelSource, res: ServerResponse): Promise<void> {
  try {
    await withModelFile(source.path, async (file, info) => {
      if (info.dev !== source.dev || info.ino !== source.ino) throw new Error('Model unavailable');
      res.writeHead(200, {
        'Content-Type': MIME['.ifc'],
        'Content-Length': info.size.toString(),
      });
      if (info.size === 0n) res.end();
      else await pipeline(file.createReadStream({ end: Number(info.size) - 1 }), res);
    });
  } catch {
    // A partial response cannot be replaced with an error body.
    if (res.headersSent || res.destroyed) res.destroy();
    else res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Model unavailable');
  }
}

async function inspectModelOmittedTextures(
  source: ModelSource,
): Promise<OmittedSurfaceTextureSummary | undefined> {
  try {
    return await withModelFile(source.path, async (file, info) => {
      if (info.dev !== source.dev || info.ino !== source.ino || info.size === 0n) {
        return undefined;
      }
      return await scanStepStreamForOmittedTextures(
        file.createReadStream({ end: Number(info.size) - 1, autoClose: false }),
      );
    });
  } catch {
    // swallow-ok: unavailable or replaced model files are reported as 403 when /model.ifc is requested
    return undefined;
  }
}

export async function startViewerServer(opts: ViewerServerOptions): Promise<ViewerServer> {
  const { filePath, fileName, port: requestedPort, createHandler } = opts;
  const model = opts.modelSource ? { ...opts.modelSource } : filePath ? await selectedModel(filePath) : null;
  const omittedSurfaceTextures = model ? await inspectModelOmittedTextures(model) : undefined;

  const wasmDir = await resolveWasmDir();

  // Read WASM assets
  const wasmJs = await readFile(resolve(wasmDir, 'pkg', 'ifc-lite.js'));
  const wasmBinary = await readFile(resolve(wasmDir, 'pkg', 'ifc-lite_bg.wasm'));
  const wasmJsCached = wasmJs.toString().replace(
    /new URL\('ifc-lite_bg\.wasm', import\.meta\.url\)/g,
    "new URL('/wasm/ifc-lite_bg.wasm', location.origin)",
  );

  const viewerHtml = getViewerHtml(fileName);

  // SSE clients
  const sseClients: Set<ServerResponse> = new Set();

  function broadcast(data: Record<string, unknown>): void {
    const payload = `data: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      res.write(payload);
    }
  }

  // Track IFC content created via /api/create for export
  const createdSegments: string[] = [];

  const server = createServer(async (req, res) => {
    const verdict = checkRequest(req);
    if (verdict.refuse !== false) {
      res.writeHead(403, { 'Content-Type': 'text/plain' }).end(`Forbidden: ${verdict.refuse}`);
      return;
    }

    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const path = url.pathname;

    if (verdict.corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', verdict.corsOrigin);
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Routes
    if (path === '/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Content-Security-Policy': PAGE_FRAME_ANCESTORS });
      res.end(viewerHtml);
      return;
    }

    if (path === '/model.ifc' && req.method === 'GET') {
      if (!model) {
        res.writeHead(204);
        res.end();
        return;
      }
      await serveModel(model, res);
      return;
    }

    if (path === '/wasm/ifc-lite.js' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': MIME['.js'] });
      res.end(wasmJsCached);
      return;
    }

    if (path === '/wasm/ifc-lite_bg.wasm' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': MIME['.wasm'],
        'Content-Length': wasmBinary.byteLength.toString(),
      });
      res.end(wasmBinary);
      return;
    }

    if (path.startsWith('/wasm/snippets/') && req.method === 'GET') {
      const assetPath = resolveWasmAssetPath(wasmDir, path);
      if (!assetPath) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
        return;
      }
      try {
        const asset = await readFile(assetPath);
        res.writeHead(200, {
          'Content-Type': MIME[extname(assetPath)] ?? 'application/octet-stream',
          'Content-Length': asset.byteLength.toString(),
        });
        res.end(asset);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
      }
      return;
    }

    // SSE endpoint
    if (path === '/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      });
      res.write('data: {"action":"connected"}\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (await handleApiRoute(req, res, path, {
      fileName,
      createHandler,
      sseClients,
      createdSegments,
      broadcast,
      omittedSurfaceTextures,
    })) {
      return;
    }

    // 404
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (opts.onError) {
      opts.onError(err);
    }
  });

  // A throwing `onReady` runs outside any try/catch the caller can see, so
  // reject (after closing the already-bound socket) instead of hanging.
  return new Promise((promiseResolve, promiseReject) => {
    // A bind failure (e.g. EADDRINUSE) emits `error` and never runs the
    // `listen` callback, so reject here or the promise hangs. Nothing is
    // bound on this path, so there is nothing to close.
    const onListenError = (err: NodeJS.ErrnoException) => promiseReject(err);
    server.once('error', onListenError);

    // Loopback only: the server has no authentication.
    server.listen(requestedPort, VIEWER_HOST, () => {
      server.off('error', onListenError);
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : requestedPort;
      const url = viewerUrl(port);

      if (opts.onReady) {
        try {
          opts.onReady(port, url);
        } catch (err) {
          server.close();
          promiseReject(err);
          return;
        }
      }

      promiseResolve({
        broadcast,
        clientCount: () => sseClients.size,
        createdSegments,
        ...(omittedSurfaceTextures ? { omittedSurfaceTextures } : {}),
        close: () => server.close(),
      });
    });
  });
}
