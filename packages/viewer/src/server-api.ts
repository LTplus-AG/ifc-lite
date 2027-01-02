/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * REST API route handlers for the standalone viewer HTTP server.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { OmittedSurfaceTextureSummary } from './texture-omission.js';

const MIME_IFC = 'application/octet-stream';
const MIME_JSON = 'application/json; charset=utf-8';

/** Valid command actions that the viewer understands */
export const VALID_ACTIONS = new Set([
  'colorize', 'isolate', 'xray', 'flyto', 'highlight',
  'colorizeEntities', 'isolateEntities', 'hideEntities', 'showEntities', 'resetColorEntities',
  'section', 'clearSection', 'colorByStorey', 'addGeometry',
  'showall', 'reset', 'picked', 'selectEntities', 'setView', 'removeCreated', 'camera',
]);

/** Result from the create handler */
export interface CreateResult {
  content: string;
  entities: unknown[];
  stats: { fileSize: number };
}

/** Handler for /api/create — injected by the CLI to avoid circular deps */
export type CreateHandler = (elements: Array<{
  type: string;
  params?: Record<string, unknown>;
  storey?: string;
  project?: string;
}>) => Promise<CreateResult>;

/** Request-independent server state shared with the REST API routes. */
export interface ApiRouteContext {
  fileName: string;
  createHandler?: CreateHandler;
  sseClients: ReadonlySet<ServerResponse>;
  createdSegments: string[];
  broadcast: (data: Record<string, unknown>) => void;
  omittedSurfaceTextures?: OmittedSurfaceTextureSummary;
}

/** Read full request body as string */
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString()));
    req.on('error', reject);
  });
}

/**
 * Dispatch viewer REST API routes (`/api/*`).
 * Returns `true` when the request matched and was handled, `false` otherwise.
 */
export async function handleApiRoute(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  ctx: ApiRouteContext,
): Promise<boolean> {
  const { fileName, createHandler, sseClients, createdSegments, broadcast, omittedSurfaceTextures } = ctx;

  // Command API
  if (path === '/api/command' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const command = JSON.parse(body);
      if (!command.action || !VALID_ACTIONS.has(command.action)) {
        res.writeHead(400, { 'Content-Type': MIME_JSON });
        res.end(JSON.stringify({
          ok: false,
          error: `Unknown action: ${command.action ?? '(none)'}`,
          validActions: [...VALID_ACTIONS],
        }));
        return true;
      }
      broadcast(command);
      res.writeHead(200, { 'Content-Type': MIME_JSON });
      res.end(JSON.stringify({ ok: true, action: command.action, clients: sseClients.size }));
    } catch (e: unknown) {
      res.writeHead(400, { 'Content-Type': MIME_JSON });
      res.end(JSON.stringify({ ok: false, error: (e as Error).message }));
    }
    return true;
  }

  // Create element API
  if (path === '/api/create' && req.method === 'POST') {
    if (!createHandler) {
      res.writeHead(501, { 'Content-Type': MIME_JSON });
      res.end(JSON.stringify({ ok: false, error: 'Create handler not configured' }));
      return true;
    }
    try {
      const body = await readBody(req);
      const parsed = JSON.parse(body);
      const elements = Array.isArray(parsed) ? parsed : [parsed];

      if (elements.length === 0 || !elements[0].type) {
        res.writeHead(400, { 'Content-Type': MIME_JSON });
        res.end(JSON.stringify({ ok: false, error: 'Missing "type" field' }));
        return true;
      }

      const result = await createHandler(elements);

      broadcast({ action: 'addGeometry', ifcContent: result.content });
      createdSegments.push(result.content);

      res.writeHead(200, { 'Content-Type': MIME_JSON });
      res.end(JSON.stringify({
        ok: true,
        count: elements.length,
        entities: result.entities,
        ifcSize: result.stats.fileSize,
      }));
    } catch (e: unknown) {
      res.writeHead(400, { 'Content-Type': MIME_JSON });
      res.end(JSON.stringify({ ok: false, error: (e as Error).message }));
    }
    return true;
  }

  // Clear created geometry
  if (path === '/api/clear-created' && req.method === 'POST') {
    const count = createdSegments.length;
    createdSegments.length = 0;
    broadcast({ action: 'removeCreated' });
    res.writeHead(200, { 'Content-Type': MIME_JSON });
    res.end(JSON.stringify({ ok: true, cleared: count }));
    return true;
  }

  // Export created geometry
  if (path === '/api/export' && req.method === 'GET') {
    if (createdSegments.length === 0) {
      res.writeHead(200, { 'Content-Type': MIME_JSON });
      res.end(JSON.stringify({ ok: false, error: 'No geometry has been created yet' }));
      return true;
    }
    const combined = createdSegments.join('\n');
    res.writeHead(200, {
      'Content-Type': MIME_IFC,
      'Content-Disposition': `attachment; filename="created-${fileName}"`,
      'Content-Length': Buffer.byteLength(combined).toString(),
    });
    res.end(combined);
    return true;
  }

  // Status
  if (path === '/api/status' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': MIME_JSON });
    res.end(JSON.stringify({
      ok: true,
      model: fileName,
      clients: sseClients.size,
      createdSegments: createdSegments.length,
      ...(omittedSurfaceTextures ? { omittedSurfaceTextures } : {}),
    }));
    return true;
  }

  return false;
}
