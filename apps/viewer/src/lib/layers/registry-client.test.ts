/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLayerId, type IfcxFile } from '@ifc-lite/ifcx';
import { BrowserLayerStore } from './browser-store.js';
import { LayerRegistryClient, RegistryError } from './registry-client.js';

type FetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function withMockFetch<T>(impl: FetchImpl, fn: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = impl as typeof globalThis.fetch;
  return fn().finally(() => {
    globalThis.fetch = original;
  });
}

const BASE = 'http://registry.example';

test('a plain non-2xx (no `status` field) rejects with a RegistryError carrying the body error and HTTP status', async () => {
  await withMockFetch(
    async () => new Response(JSON.stringify({ error: 'layer not found' }), { status: 404 }),
    async () => {
      const client = new LayerRegistryClient(BASE);
      await assert.rejects(
        () => client.pullLayer('missing-layer'),
        (err: unknown) => {
          assert.ok(err instanceof RegistryError, 'expected a RegistryError');
          assert.equal((err as RegistryError).status, 404);
          assert.equal((err as RegistryError).message, 'layer not found');
          return true;
        },
      );
    },
  );
});

test('a non-2xx body carrying a `status` field resolves as data instead of throwing (merge outcome pass-through)', async () => {
  const outcomeBody = {
    status: 'conflicts',
    conflicts: [{ componentKey: 'pset:Pset_FireSafety' }],
  };
  await withMockFetch(
    async () => new Response(JSON.stringify(outcomeBody), { status: 409 }),
    async () => {
      const client = new LayerRegistryClient(BASE);
      const result = await client.mergeRef('main', { candidate: 'blake3:x' });
      assert.deepEqual(result, outcomeBody);
    },
  );
});

test('path segments are encodeURIComponent-encoded before reaching fetch', async () => {
  const id = 'a/b#c d';
  const captured: string[] = [];
  await withMockFetch(
    async (input) => {
      captured.push(String(input));
      return new Response(JSON.stringify({ header: { id } }), { status: 200 });
    },
    async () => {
      const client = new LayerRegistryClient(BASE);
      await client.pullLayer(id);
    },
  );
  assert.equal(captured.length, 1);
  assert.equal(captured[0], `${BASE}/api/v1/layers/a%2Fb%23c%20d`);
});

test('a non-JSON error body degrades to `{ error: text }`, surfaced as the RegistryError message', async () => {
  await withMockFetch(
    async () => new Response('Internal Server Error', { status: 500 }),
    async () => {
      const client = new LayerRegistryClient(BASE);
      await assert.rejects(
        () => client.listLayers(),
        (err: unknown) => {
          assert.ok(err instanceof RegistryError);
          assert.equal((err as RegistryError).message, 'Internal Server Error');
          assert.equal((err as RegistryError).status, 500);
          return true;
        },
      );
    },
  );
});

test('an empty success body resolves to `{}`', async () => {
  await withMockFetch(
    async () => new Response('', { status: 200 }),
    async () => {
      const client = new LayerRegistryClient(BASE);
      const result = await client.listLayers();
      assert.deepEqual(result, {});
    },
  );
});

test('getReport bypasses the JSON envelope and returns the raw text body unparsed', async () => {
  // Deliberately has whitespace a JSON.parse/stringify round-trip would
  // strip, so a regression to JSON-parsing this body is caught by content,
  // not just by type.
  const raw = '{"looks": "like json but must come back as a raw string,  unparsed"}';
  await withMockFetch(
    async () => new Response(raw, { status: 200 }),
    async () => {
      const client = new LayerRegistryClient(BASE);
      const result = await client.getReport('deadbeef');
      assert.equal(result, raw);
      assert.equal(typeof result, 'string');
    },
  );
});

test('getReport returns null on 404 instead of throwing', async () => {
  await withMockFetch(
    async () => new Response('not found', { status: 404 }),
    async () => {
      const client = new LayerRegistryClient(BASE);
      const result = await client.getReport('missing-digest');
      assert.equal(result, null);
    },
  );
});

test('getReport throws RegistryError on a non-404 failure', async () => {
  await withMockFetch(
    async () => new Response('boom', { status: 503 }),
    async () => {
      const client = new LayerRegistryClient(BASE);
      await assert.rejects(
        () => client.getReport('some-digest'),
        (err: unknown) => {
          assert.ok(err instanceof RegistryError);
          assert.equal((err as RegistryError).status, 503);
          assert.equal((err as RegistryError).message, 'evidence fetch failed (503)');
          return true;
        },
      );
    },
  );
});

test('a registry refusal stops later queries for that client, including raw evidence (#13705)', async () => {
  let requests = 0;
  await withMockFetch(
    async () => {
      requests++;
      return new Response(JSON.stringify({ status: 'unauthorized' }), { status: 401 });
    },
    async () => {
      const client = new LayerRegistryClient(BASE, 'room-token');
      const unauthorized = (err: unknown) => err instanceof RegistryError && err.status === 401;
      await assert.rejects(client.listRefs(), unauthorized);
      await assert.rejects(client.getReport('blake3:report'), unauthorized);
      assert.equal(client.authorizationDenied, true);
      assert.equal(requests, 1);

      const replacement = new LayerRegistryClient(BASE, 'different-credential');
      await assert.rejects(replacement.getReport('blake3:report'), unauthorized);
      await assert.rejects(replacement.listRefs(), unauthorized);
      assert.equal(requests, 2);
    },
  );
});

test('a refused registry write leaves read access available (#13705)', async () => {
  const methods: Array<string | undefined> = [];
  await withMockFetch(
    async (_, init) => {
      methods.push(init?.method);
      return init?.method === 'GET'
        ? new Response(JSON.stringify({ refs: {} }))
        : new Response('', { status: 401 });
    },
    async () => {
      const client = new LayerRegistryClient(BASE, 'read-only');
      let notifications = 0;
      const unsubscribe = client.subscribeDenial(() => { notifications++; });
      await assert.rejects(client.putRef('main', { layers: [] }), { status: 401 });
      unsubscribe();
      assert.equal(notifications, 0);
      assert.equal(client.authorizationDenied, false);
      assert.deepEqual(await client.listRefs(), { refs: {} });
      assert.deepEqual(methods, ['PUT', 'GET']);
    },
  );
});

test('concurrent read refusals notify active registry subscribers once (#13705)', async () => {
  await withMockFetch(
    async () => new Response('', { status: 401 }),
    async () => {
      const client = new LayerRegistryClient(BASE);
      const snapshots: boolean[] = [];
      const unsubscribe = client.subscribeDenial(() => snapshots.push(client.authorizationDenied));
      const removed = client.subscribeDenial(() => snapshots.push(false));
      removed();
      await Promise.all([
        assert.rejects(client.listRefs(), { status: 401 }),
        assert.rejects(client.listLayers(), { status: 401 }),
      ]);
      unsubscribe();
      assert.deepEqual(snapshots, [true]);
    },
  );
});

test('pullLayer and pushLayer keep every digit of large integers (#15106)', async () => {
  const BIG = '1234567890123456789';
  const base: IfcxFile = {
    header: {
      id: '',
      ifcxVersion: 'ifcx_alpha',
      dataVersion: '1',
      author: 'a',
      timestamp: '2026-12-24T00:00:00Z',
    },
    imports: [],
    schemas: {},
    data: [{ path: 'w', attributes: { 'bsi::ifc::prop::NumberOfStoreys': { type: 'IfcInteger', value: BIG } } }],
  };
  const id = computeLayerId(base);
  const rawWire = `{"header":{"id":"${id}","ifcxVersion":"ifcx_alpha","dataVersion":"1","author":"a","timestamp":"2026-12-24T00:00:00Z"},"imports":[],"schemas":{},"data":[{"path":"w","attributes":{"bsi::ifc::prop::NumberOfStoreys":${BIG}}}]}`;
  const posted: string[] = [];

  await withMockFetch(
    async (_, init) => {
      if (init?.method === 'POST') {
        posted.push(String(init.body ?? ''));
        return new Response(JSON.stringify({ id }), { status: 201 });
      }
      return new Response(rawWire, { status: 200 });
    },
    async () => {
      const client = new LayerRegistryClient(BASE);
      const pulled = await client.pullLayer(id);
      assert.deepEqual(pulled.data[0].attributes?.['bsi::ifc::prop::NumberOfStoreys'], {
        type: 'IfcInteger',
        value: BIG,
      });
      assert.equal(computeLayerId(pulled), id);

      await client.pushLayer(pulled);
      assert.equal(posted.length, 1);
      assert.ok(posted[0].includes(`"bsi::ifc::prop::NumberOfStoreys":${BIG}`), posted[0]);
      assert.ok(!posted[0].includes('1234567890123456800'), posted[0]);
    },
  );
});

test('pullLayer, BrowserLayerStore (structuredClone), and pushLayer preserve legacy numeric typed records (#15106)', async () => {
  const ROUND_TRIP = 1234567890123456800;
  const legacyBase: IfcxFile = {
    header: {
      id: '',
      ifcxVersion: 'ifcx_alpha',
      dataVersion: '1',
      author: 'a',
      timestamp: '2026-12-24T00:00:00Z',
    },
    imports: [],
    schemas: {},
    data: [
      {
        path: 'w',
        attributes: {
          'bsi::ifc::v5a::Pset_A::Tag': { type: 'IfcInteger', value: ROUND_TRIP },
          'bsi::ifc::prop::Count': { type: 'IfcInteger', value: ROUND_TRIP },
          'user::Count': { type: 'IfcInteger', value: ROUND_TRIP },
        },
      },
    ],
  };
  const legacyId = computeLayerId(JSON.parse(JSON.stringify(legacyBase)) as IfcxFile);
  const legacyWire = JSON.stringify({ ...legacyBase, header: { ...legacyBase.header, id: legacyId } });
  const posted: string[] = [];

  await withMockFetch(
    async (_, init) => {
      if (init?.method === 'POST') {
        posted.push(String(init.body ?? ''));
        return new Response(JSON.stringify({ id: legacyId }), { status: 201 });
      }
      return new Response(legacyWire, { status: 200 });
    },
    async () => {
      const client = new LayerRegistryClient(BASE);
      const pulled = await client.pullLayer(legacyId);
      assert.equal(computeLayerId(pulled), legacyId);

      // BrowserLayerStore verifies computeLayerId and runs structuredClone on store and load.
      const store = await BrowserLayerStore.open();
      assert.equal(store.storeLayer(pulled), legacyId);
      const cloned = store.loadLayer(legacyId);
      assert.equal(computeLayerId(cloned), legacyId);
      assert.deepEqual(cloned.data[0].attributes, {
        'bsi::ifc::v5a::Pset_A::Tag': { type: 'IfcInteger', value: ROUND_TRIP },
        'bsi::ifc::prop::Count': { type: 'IfcInteger', value: ROUND_TRIP },
        'user::Count': { type: 'IfcInteger', value: ROUND_TRIP },
      });

      await client.pushLayer(cloned);
      assert.equal(posted.length, 1);
      assert.ok(posted[0].includes(`"bsi::ifc::v5a::Pset_A::Tag":{"type":"IfcInteger","value":${ROUND_TRIP}}`), posted[0]);
      assert.ok(posted[0].includes(`"bsi::ifc::prop::Count":{"type":"IfcInteger","value":${ROUND_TRIP}}`), posted[0]);
    },
  );
});
