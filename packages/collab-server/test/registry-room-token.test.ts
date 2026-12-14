/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Registry auth in room-token deployments. Room links are capabilities for
 * one collaboration room; they are not project-membership credentials for the
 * server-wide layer registry. Registry access therefore stays closed until an
 * embedder supplies an independently trusted `authorizeRegistry` policy.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAccessControl,
  signRoomToken,
  startCollabServer,
  type AccessControl,
  type CollabServerHandle,
} from '../src/index.js';

const SECRET = 'registry-room-token-secret';
const TRUSTED_REGISTRY_TOKEN = 'trusted-project-membership';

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

    // An embedder that drops the deny-all override falls back to the default
    // authorizer, which asks `authenticate` about the registry pseudo-room.
    defaultRegistryServer = await startCollabServer({
      port: 0,
      layerRegistry: true,
      ...accessControl.serverOptions,
      authorizeRegistry: undefined,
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

  const mintFreshRoom = async (roomId: string): Promise<string> => {
    const response = await fetch(`${roomTokenOrigin}/collab/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ roomId, role: 'admin' }),
    });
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

  it('refuses the reserved pseudo-rooms at mint and at authenticate', async () => {
    for (const roomId of ['__layer_registry__', '__blobs__']) {
      const minted = await fetch(`${roomTokenOrigin}/collab/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ roomId, role: 'admin' }),
      });
      expect(minted.status, roomId).toBe(400);

      const forged = signRoomToken({ secret: SECRET, roomId, role: 'admin' });
      expect(await accessControl.serverOptions.authenticate!(forged, roomId), roomId).toBeNull();
    }

    const registryToken = signRoomToken({ secret: SECRET, roomId: '__layer_registry__', role: 'admin' });
    const put = await request(defaultRegistryApi, registryToken, '/refs/main', {
      method: 'PUT',
      body: JSON.stringify({ layers: [] }),
    });
    expect(put.status).toBe(401);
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
