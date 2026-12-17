/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Registry auth in room-token deployments. Room links are capabilities for
 * one collaboration room; they are not project-membership credentials for the
 * server-wide layer registry. Registry access therefore stays closed until an
 * embedder supplies an independently trusted `authorizeRegistry` policy.
 */

import { createHmac } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createAccessControl,
  signRoomToken,
  startCollabServer,
  verifyRoomToken,
  type AccessControl,
  type CollabServerHandle,
} from '../src/index.js';

const SECRET = 'registry-room-token-secret';
const TRUSTED_REGISTRY_TOKEN = 'trusted-project-membership';
const defaultAuthenticate = vi.fn(() => ({ userId: 'room-member', role: 'admin' as const }));

function legacyReservedToken(room: string): string {
  const iat = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ room, role: 'admin', iat, exp: iat + 60, jti: room })).toString('base64url');
  const input = `${header}.${claims}`;
  return `${input}.${createHmac('sha256', SECRET).update(input).digest('base64url')}`;
}

// Security regression acf_dabddd1d555158e26bda0f191cc54d41.
describe('registry auth with room tokens', () => {
  let accessControl: AccessControl;
  let roomTokenServer: CollabServerHandle;
  let trustedRegistryServer: CollabServerHandle;
  let defaultRegistryServer: CollabServerHandle;
  let roomTokenOrigin: string;
  let trustedRegistryApi: string;
  let defaultRegistryApi: string;
  let dataDir: string;

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-registry-room-token-'));
    accessControl = createAccessControl({ secret: SECRET, dir: dataDir });
    roomTokenServer = await startCollabServer({
      port: 0,
      layerRegistry: true,
      ...accessControl.serverOptions,
    });
    roomTokenOrigin = `http://127.0.0.1:${(roomTokenServer.httpServer.address() as { port: number }).port}`;

    trustedRegistryServer = await startCollabServer({
      port: 0,
      layerRegistry: true,
      ...accessControl.serverOptions,
      authorizeRegistry: (token) =>
        token === TRUSTED_REGISTRY_TOKEN
          ? { userId: 'trusted-project-member', role: 'admin' }
          : null,
    });
    trustedRegistryApi = `http://127.0.0.1:${(trustedRegistryServer.httpServer.address() as { port: number }).port}/api/v1`;

    // The general room hook must never be consulted unless explicitly requested.
    defaultRegistryServer = await startCollabServer({
      port: 0,
      layerRegistry: true,
      authenticate: defaultAuthenticate,
    });
    defaultRegistryApi = `http://127.0.0.1:${(defaultRegistryServer.httpServer.address() as { port: number }).port}/api/v1`;
  });

  afterAll(async () => {
    await roomTokenServer.stop();
    await trustedRegistryServer.stop();
    await defaultRegistryServer.stop();
    await accessControl.flush();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const request = (base: string, token: string, pathname: string, init?: RequestInit) =>
    fetch(`${base}${pathname}`, {
      ...init,
      headers: { authorization: `Bearer ${token}` },
    });

  const postMint = (roomId: string) =>
    fetch(`${roomTokenOrigin}/collab/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ roomId, role: 'admin' }),
    });

  const mintFreshRoom = async (roomId: string): Promise<string> => {
    const response = await postMint(roomId);
    expect(response.status).toBe(200);
    return ((await response.json()) as { token: string }).token;
  };

  it('rejects fresh-room tokens from every registry route', async () => {
    const token = await mintFreshRoom('room-1');
    const writes: Array<[string, string]> = [
      ['PUT', '/refs/main'],
      ['POST', '/layers'],
      ['POST', '/refs/main/merge'],
      ['POST', '/reviews'],
    ];
    expect((await request(`${roomTokenOrigin}/api/v1`, token, '/layers')).status).toBe(401);
    for (const [method, pathname] of writes) {
      const response = await request(`${roomTokenOrigin}/api/v1`, token, pathname, {
        method,
        body: JSON.stringify({}),
      });
      expect(response.status, `${method} ${pathname}`).toBe(401);
    }
  });

  it('denies registry access without opting in to the room authenticator (#13705)', async () => {
    expect((await request(defaultRegistryApi, TRUSTED_REGISTRY_TOKEN, '/layers')).status).toBe(401);
    expect(defaultAuthenticate).not.toHaveBeenCalled();
  });

  it('denies derived authorization when no WebSocket hook was configured (#13705)', async () => {
    const server = await startCollabServer({ port: 0, layerRegistry: true, authorizeRegistry: 'authenticate' });
    try {
      const { port } = server.httpServer.address() as { port: number };
      expect((await fetch(`http://127.0.0.1:${port}/api/v1/refs`)).status).toBe(401);
    } finally {
      await server.stop();
    }
  });

  it.each(['__layer_registry__', '__blobs__'])('rejects reserved room %s on every room-token path (#13705)', async (roomId) => {
    expect((await postMint(roomId)).status).toBe(400);
    expect(() => signRoomToken({ secret: SECRET, roomId, role: 'admin' })).toThrow(/reserved/);

    const legacy = legacyReservedToken(roomId);
    expect(verifyRoomToken(legacy, { secret: SECRET })).toBeNull();
    expect(await accessControl.serverOptions.authenticate!(legacy, roomId)).toBeNull();
    expect((await request(roomTokenOrigin, legacy, '/blobs')).status).toBe(401);
    for (const operation of ['kick', 'release']) {
      const response = await fetch(`${roomTokenOrigin}/collab/${operation}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${legacy}`, 'content-type': 'application/json' },
        body: JSON.stringify({ roomId, clientId: 42 }),
      });
      expect(response.status, operation).toBe(403);
    }
    const revoke = await fetch(`${roomTokenOrigin}/collab/revoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${legacy}`, 'content-type': 'application/json' },
      body: JSON.stringify({ token: legacy }),
    });
    expect(revoke.status).toBe(400);
  });

  it('keeps a fresh-room token valid for its own collaboration room', async () => {
    const token = await mintFreshRoom('room-sync');
    expect(await accessControl.serverOptions.authenticate!(token, 'room-sync')).not.toBeNull();
    expect(await accessControl.serverOptions.authenticate!(token, 'other-room')).toBeNull();
  });

  it('allows registry use through a separately trusted project authorizer', async () => {
    expect((await request(trustedRegistryApi, TRUSTED_REGISTRY_TOKEN, '/layers')).status).toBe(200);
    expect(
      (
        await request(trustedRegistryApi, TRUSTED_REGISTRY_TOKEN, '/refs/main', {
          method: 'PUT',
          body: JSON.stringify({ layers: [] }),
        })
      ).status,
    ).toBe(201);
  });
});
