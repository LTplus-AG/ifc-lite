/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import {
  fnv128,
  HttpBlobStore,
  LayeredBlobStore,
  MemoryBlobStore,
} from '../src/geometry/blob-store.js';

describe('blob store', () => {
  it('fnv128 returns 32 lowercase hex chars and is deterministic', () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const a = fnv128(bytes);
    const b = fnv128(bytes);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(fnv128(new Uint8Array([1, 2, 3]))).not.toBe(a);
  });

  it('MemoryBlobStore round-trips bytes content-addressed', async () => {
    const store = new MemoryBlobStore();
    const data = new TextEncoder().encode('hello, world');
    const meta = await store.put(data, 'text/plain');
    expect(meta.byteLength).toBe(data.byteLength);
    expect(meta.contentType).toBe('text/plain');

    expect(await store.has(meta.hash)).toBe(true);
    const got = await store.get(meta.hash);
    expect(got).not.toBeNull();
    expect(new TextDecoder().decode(got!)).toBe('hello, world');

    expect(await store.list()).toEqual([meta.hash]);
    expect(await store.delete(meta.hash)).toBe(true);
    expect(await store.has(meta.hash)).toBe(false);
  });

  it('MemoryBlobStore deduplicates identical bytes', async () => {
    const store = new MemoryBlobStore();
    const a = await store.put(new Uint8Array([1, 2, 3]));
    const b = await store.put(new Uint8Array([1, 2, 3]));
    expect(a.hash).toBe(b.hash);
    expect((await store.list()).length).toBe(1);
  });

  it('MemoryBlobStore refreshes uploadedAt on a re-put of already-known content', async () => {
    // Order matters: put() the SAME bytes on the SAME store instance twice,
    // months apart. blob-gc's grace-window check (planBlobSweep in gc.ts)
    // reads stat().uploadedAt to decide whether an unreferenced-right-now
    // blob is too young to sweep — a re-PUT is exactly how a client
    // refreshes that clock when it re-references a blob (see the
    // blob-gc-worker.ts race-protection comment). A store that keeps the
    // FIRST put's timestamp forever would let the sweep condemn a blob the
    // instant after it was legitimately re-uploaded.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2020-01-01T00:00:00.000Z'));
      const store = new MemoryBlobStore();
      const bytes = new Uint8Array([1, 2, 3]);
      const first = await store.put(bytes);
      expect(first.uploadedAt).toBe('2020-01-01T00:00:00.000Z');

      vi.setSystemTime(new Date('2020-06-01T00:00:00.000Z'));
      const second = await store.put(bytes); // same content, re-uploaded months later
      expect(second.hash).toBe(first.hash);
      expect(second.uploadedAt).toBe('2020-06-01T00:00:00.000Z');

      // What blob-gc actually reads on its next sweep must agree with what
      // put() just told the caller — not the original upload time.
      const stat = await store.stat(first.hash);
      expect(stat?.uploadedAt).toBe('2020-06-01T00:00:00.000Z');
    } finally {
      vi.useRealTimers();
    }
  });

  it('LayeredBlobStore reads from local first, falls through to remote, caches on hit', async () => {
    const local = new MemoryBlobStore();
    const remote = new MemoryBlobStore();
    const data = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    const meta = await remote.put(data); // pre-seed remote only
    const layered = new LayeredBlobStore(local, remote);

    expect(await local.has(meta.hash)).toBe(false);
    const got = await layered.get(meta.hash);
    expect(got).toEqual(data);
    // give the cache write a tick.
    await new Promise((r) => setTimeout(r, 0));
    expect(await local.has(meta.hash)).toBe(true);
  });

  it('LayeredBlobStore writes go to both backends', async () => {
    const local = new MemoryBlobStore();
    const remote = new MemoryBlobStore();
    const layered = new LayeredBlobStore(local, remote);
    const meta = await layered.put(new Uint8Array([0x01, 0x02]));
    expect(await local.has(meta.hash)).toBe(true);
    expect(await remote.has(meta.hash)).toBe(true);
  });

  it('reports a remote upload failure and keeps the blob available locally (#13260)', async () => {
    const local = new MemoryBlobStore();
    const failure = new Error('remote write denied');
    const remote = new MemoryBlobStore();
    vi.spyOn(remote, 'put').mockRejectedValue(failure);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const layered = new LayeredBlobStore(local, remote);
      const data = new Uint8Array([0x01, 0x02]);
      const meta = await layered.put(data);
      expect(await local.get(meta.hash)).toEqual(data);
      expect(await remote.get(meta.hash)).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Remote write failed'), failure);
    } finally {
      warn.mockRestore();
    }
  });

  it('serves a remote hit even when the local cache write fails and reports the error (#13260)', async () => {
    const local = new MemoryBlobStore();
    const failure = new Error('local quota exceeded');
    vi.spyOn(local, 'put').mockRejectedValue(failure);
    const remote = new MemoryBlobStore();
    const data = new Uint8Array([0x01, 0x02]);
    const meta = await remote.put(data);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const layered = new LayeredBlobStore(local, remote);
      expect(await layered.get(meta.hash)).toEqual(data);
      expect(await local.get(meta.hash)).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Local cache write failed'), failure);
    } finally {
      warn.mockRestore();
    }
  });

  it('propagates cancellation of the remote upload despite a completed local write (#13260)', async () => {
    const controller = new AbortController();
    const reason = new Error('upload cancelled');
    const local = new MemoryBlobStore();
    let sawForwardedSignal = false;
    const remote = new HttpBlobStore({
      baseUrl: 'https://example.test',
      fetch: async (_url, init) => {
        if (init?.signal !== controller.signal) {
          throw new Error('the upload did not receive its abort signal');
        }
        sawForwardedSignal = true;
        controller.abort(reason);
        init.signal.throwIfAborted();
        throw new Error('expected aborted signal to throw');
      },
    });
    const layered = new LayeredBlobStore(local, remote);
    const bytes = new Uint8Array([1, 2, 3]);
    await expect(layered.put(bytes, undefined, { signal: controller.signal })).rejects.toBe(reason);
    expect(sawForwardedSignal).toBe(true);
    expect(await local.get(fnv128(bytes))).toEqual(bytes);
  });

  it('HttpBlobStore PUT/GET/HEAD/DELETE/list against an in-memory fetch', async () => {
    const inner = new MemoryBlobStore();
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : (input as Request).url ?? input.toString());
      const path = url.pathname;
      if (path === '/blobs') {
        if ((init?.method ?? 'GET') === 'GET') {
          const hashes = await inner.list();
          return new Response(JSON.stringify({ hashes }), { status: 200 });
        }
      }
      const m = path.match(/^\/blobs\/(.+)$/);
      if (!m) return new Response(null, { status: 404 });
      const hash = m[1];
      switch (init?.method ?? 'GET') {
        case 'PUT': {
          const body = init!.body as Uint8Array;
          const meta = await inner.put(body, init!.headers && (init!.headers as Record<string, string>)['content-type']);
          return new Response(JSON.stringify(meta), { status: 201 });
        }
        case 'GET': {
          const v = await inner.get(hash);
          if (!v) return new Response(null, { status: 404 });
          // `BodyInit` demands an `ArrayBufferView<ArrayBuffer>`; a plain
          // `Uint8Array` is `Uint8Array<ArrayBufferLike>`. Re-wrapping the
          // bytes narrows the buffer type without changing the payload.
          return new Response(new Uint8Array(v), { status: 200 });
        }
        case 'HEAD': {
          const exists = await inner.has(hash);
          return new Response(null, { status: exists ? 200 : 404 });
        }
        case 'DELETE': {
          const ok = await inner.delete(hash);
          return new Response(null, { status: ok ? 204 : 404 });
        }
      }
      return new Response(null, { status: 405 });
    };

    const http = new HttpBlobStore({
      baseUrl: 'http://blob.test',
      fetch: fetchImpl as typeof fetch,
    });
    const meta = await http.put(new Uint8Array([9, 9, 9]));
    expect(meta.hash).toMatch(/^[a-f0-9]{32}$/);
    expect(await http.has(meta.hash)).toBe(true);
    const got = await http.get(meta.hash);
    expect(got).toEqual(new Uint8Array([9, 9, 9]));
    expect(await http.list()).toContain(meta.hash);
    expect(await http.delete(meta.hash)).toBe(true);
    expect(await http.get(meta.hash)).toBeNull();
  });
});

// ─── put() abort support (#2798) ───────────────────────────────────────────
// A HUNG upload is worse than a failed one. A rejection is counted, retried,
// and can trip a caller's failure ceiling; a request that never settles
// produces no failure at all, so nothing retries, no ceiling trips, and a
// geometry seed simply never resolves while the UI reports work in progress.

describe('HttpBlobStore.put honours an AbortSignal', () => {
  const bytes = new Uint8Array([1, 2, 3]);

  it('passes the signal through to fetch', async () => {
    let seen: AbortSignal | undefined;
    const store = new HttpBlobStore({
      baseUrl: 'https://example.test',
      fetch: (async (_u: string, init?: RequestInit) => {
        seen = init?.signal ?? undefined;
        return new Response(null, { status: 201 });
      }) as unknown as typeof fetch,
    });

    const ac = new AbortController();
    await store.put(bytes, 'application/octet-stream', { signal: ac.signal });
    expect(seen, 'signal never reached fetch').toBe(ac.signal);
  });

  it('a put that never settles rejects once aborted', async () => {
    // The whole point: without this the promise below is still pending after
    // the timeout and the caller has nothing to count.
    const store = new HttpBlobStore({
      baseUrl: 'https://example.test',
      fetch: ((_u: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        })) as unknown as typeof fetch,
    });

    const ac = new AbortController();
    const pending = store.put(bytes, undefined, { signal: ac.signal });
    ac.abort();
    await expect(pending).rejects.toThrow(/abort/i);
  });

  it('omits the signal entirely when none is given', async () => {
    // Passing `signal: undefined` is not the same as omitting it for every
    // fetch implementation, so the option must not appear at all.
    let had = true;
    const store = new HttpBlobStore({
      baseUrl: 'https://example.test',
      fetch: (async (_u: string, init?: RequestInit) => {
        had = init !== undefined && 'signal' in init;
        return new Response(null, { status: 201 });
      }) as unknown as typeof fetch,
    });
    await store.put(bytes);
    expect(had).toBe(false);
  });
});
