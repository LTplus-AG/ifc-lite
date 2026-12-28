/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMBED_SOURCE, PROTOCOL_VERSION } from '@ifc-lite/embed-protocol';
import type { FederatedModel } from '@/store/types.js';

const store = vi.hoisted(() => ({ models: new Map<string, unknown>() }));

vi.mock('@/store/index.js', () => ({
  useViewerStore: { getState: () => store },
  toGlobalIdFromModels: (_models: unknown, _modelId: string, expressId: number) => expressId,
}));

import { initBridge, destroyBridge } from './handler.js';
import { loadPrimaryModel } from './loadModel.js';
import { assertFetchableUrl } from './urlParams.js';
import type { BridgeContext } from './commands.js';

type LoadFile = Parameters<typeof loadPrimaryModel>[0];

function makeModel(entities: number, totalTriangles: number, totalVertices: number): FederatedModel {
  return {
    ifcDataStore: { entities: { count: entities } },
    geometryResult: { totalTriangles, totalVertices },
  } as unknown as FederatedModel;
}

interface DeferredFetch {
  url: string;
  signal: AbortSignal | undefined;
  resolve: (response: Response) => void;
  reject: (error: unknown) => void;
}

function makeResponse(bytes: Uint8Array, ok = true, status = 200, statusText = 'OK'): Response {
  return {
    ok,
    status,
    statusText,
    arrayBuffer: async () => bytes.slice().buffer,
  } as unknown as Response;
}

function installDeferredFetch(): DeferredFetch[] {
  const pending: DeferredFetch[] = [];
  globalThis.fetch = vi.fn((input: string | URL | Request, init?: RequestInit) => (
    new Promise<Response>((resolve, reject) => {
      pending.push({
        url: String(input),
        signal: init?.signal ?? undefined,
        resolve,
        reject,
      });
    })
  )) as unknown as typeof fetch;
  return pending;
}

interface BridgeMessage {
  responseId?: string;
  data?: unknown;
  error?: { code: string; message: string };
}

function installBridgeWindow(loadFile: LoadFile) {
  const posted: BridgeMessage[] = [];
  const listeners = new Set<(e: MessageEvent) => void>();
  const parent = {
    postMessage: (msg: BridgeMessage) => { posted.push(msg); },
  };
  (globalThis as Record<string, unknown>).window = {
    location: { origin: 'https://embed.example' },
    addEventListener: (type: string, fn: (e: MessageEvent) => void) => {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener: (type: string, fn: (e: MessageEvent) => void) => {
      if (type === 'message') listeners.delete(fn);
    },
    parent,
  };

  const ctx: BridgeContext = {
    getState: () => ({
      models: store.models,
      pendingCameraRotation: null,
      setCameraRotation: () => {},
      geometryResult: null,
    }) as unknown as ReturnType<BridgeContext['getState']>,
    loadModelFromUrl: async (url: string) => loadPrimaryModel(
      loadFile,
      { url, validateUrl: assertFetchableUrl } as unknown as File,
    ),
    loadModelFromBuffer: async (buffer: ArrayBuffer, name?: string) => loadPrimaryModel(
      loadFile,
      new File([buffer], name || 'model.ifc'),
    ),
    addModelFromUrl: async () => ({ modelId: 'fed', entities: 1, triangles: 1, vertices: 1 }),
    setBackgroundColor: () => {},
    setOverlays: () => {},
  };
  initBridge(ctx);

  const dispatch = (type: string, data: unknown, requestId: string) => {
    const event = {
      data: { source: EMBED_SOURCE, version: PROTOCOL_VERSION, type, data, requestId },
      origin: 'https://host.example',
      source: parent,
    } as unknown as MessageEvent;
    for (const fn of listeners) fn(event);
  };
  return { posted, dispatch };
}

describe('viewer-embed primary-load generation & abort safety (#15616)', () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as Record<string, unknown>).window;

  beforeEach(() => {
    store.models = new Map();
  });

  afterEach(() => {
    if (typeof window !== 'undefined') destroyBridge();
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }
    vi.restoreAllMocks();
  });

  it('aborts and drops a late URL fetch when loadModelBuffer succeeds first', async () => {
    const pendingFetches = installDeferredFetch();
    const loadedFiles: string[] = [];
    let activeModelName: string | null = null;
    const loadFile: LoadFile = async (file, target) => {
      loadedFiles.push(file.name);
      activeModelName = file.name;
      store.models = new Map([[target!.modelId!, makeModel(file.name === 'b.ifc' ? 23 : 19, 12, 24)]]);
    };

    // t = 0 s: host starts loadModel(urlA)
    const loadA = loadPrimaryModel(loadFile, { url: 'https://models.test/urlA.ifc' } as unknown as File);
    await Promise.resolve();
    expect(pendingFetches).toHaveLength(1);
    expect(pendingFetches[0].signal?.aborted).toBe(false);

    // t = 32 s: after SDK timeout, host calls loadModelBuffer(bufB)
    const statsB = await loadPrimaryModel(loadFile, new File([new Uint8Array([1, 2, 3])], 'b.ifc'));
    expect(statsB).toEqual({ entities: 23, triangles: 12, vertices: 24 });
    expect(pendingFetches[0].signal?.aborted).toBe(true);

    // t = 40 s: even if fetch ignores AbortSignal and resolves late with urlA, it must NOT call loadFile
    pendingFetches[0].resolve(makeResponse(new Uint8Array([9, 9, 9])));
    await expect(loadA).rejects.toMatchObject({ name: 'SupersededPrimaryLoadError' });

    expect(loadedFiles).toEqual(['b.ifc']);
    expect(activeModelName).toBe('b.ifc');
  });

  it('keeps an in-flight URL load intact when a subsequent URL fails validation, then aborts it on a valid replacement URL', async () => {
    const pendingFetches = installDeferredFetch();
    const loadedFiles: string[] = [];
    const loadFile: LoadFile = async (file, target) => {
      loadedFiles.push(file.name);
      store.models = new Map([[target!.modelId!, makeModel(10, 5, 15)]]);
    };

    const validateUrl = (raw: string) => {
      if (!raw.startsWith('https://')) throw new Error(`Unsupported URL scheme: ${raw}`);
      return raw;
    };

    const loadA = loadPrimaryModel(loadFile, { url: 'https://models.test/a.ifc', validateUrl } as unknown as File);
    await Promise.resolve();
    expect(pendingFetches).toHaveLength(1);

    // Rejected invalid URL must not abort loadA.
    await expect(
      loadPrimaryModel(loadFile, { url: 'javascript:alert(1)', validateUrl } as unknown as File),
    ).rejects.toThrow(/Unsupported URL scheme/);
    expect(pendingFetches[0].signal?.aborted).toBe(false);

    // Valid replacement URL B aborts loadA and loads B.
    const loadB = loadPrimaryModel(loadFile, { url: 'https://models.test/b.ifc', validateUrl } as unknown as File);
    await Promise.resolve();
    expect(pendingFetches).toHaveLength(2);
    expect(pendingFetches[0].signal?.aborted).toBe(true);
    expect(pendingFetches[1].signal?.aborted).toBe(false);

    pendingFetches[1].resolve(makeResponse(new Uint8Array([2, 2, 2])));
    await expect(loadB).resolves.toEqual({ entities: 10, triangles: 5, vertices: 15 });

    // Late resolution of A still drops cleanly without touching loadFile.
    pendingFetches[0].resolve(makeResponse(new Uint8Array([1, 1, 1])));
    await expect(loadA).rejects.toMatchObject({ name: 'SupersededPrimaryLoadError' });
    expect(loadedFiles).toEqual(['b.ifc']);
  });

  it('routes LOAD_MODEL and LOAD_MODEL_BUFFER through loadPrimaryModel so late urlA fails as superseded without overwriting bufB', async () => {
    const pendingFetches = installDeferredFetch();
    const loadedFiles: string[] = [];
    const loadFile: LoadFile = async (file, target) => {
      loadedFiles.push(file.name);
      const isB = file.name === 'model.ifc';
      store.models = new Map([[target!.modelId!, makeModel(isB ? 23 : 19, isB ? 60 : 12, isB ? 120 : 24)]]);
    };
    const { posted, dispatch } = installBridgeWindow(loadFile);

    dispatch('LOAD_MODEL', { url: 'https://models.test/urlA.ifc' }, 'req-a');
    await Promise.resolve();
    expect(pendingFetches).toHaveLength(1);

    dispatch('LOAD_MODEL_BUFFER', new ArrayBuffer(8), 'req-b');
    await new Promise((r) => setTimeout(r, 10));

    expect(pendingFetches[0].signal?.aborted).toBe(true);
    const respB = posted.find((m) => m.responseId === 'req-b');
    expect(respB?.error).toBeUndefined();
    expect(respB?.data).toEqual({ entities: 23, triangles: 60, vertices: 120 });

    // Late fetch resolution for urlA must not invoke loadFile or reply with stale success.
    pendingFetches[0].resolve(makeResponse(new Uint8Array([9, 9, 9])));
    await new Promise((r) => setTimeout(r, 10));

    const respA = posted.find((m) => m.responseId === 'req-a');
    expect(respA?.data).toBeUndefined();
    expect(respA?.error?.code).toBe('COMMAND_FAILED');
    expect(respA?.error?.message).toMatch(/superseded/i);
    expect(loadedFiles).toEqual(['model.ifc']);
  });

  it('keeps an in-flight bridge LOAD_MODEL succeeding when an invalid URL LOAD_MODEL arrives mid-fetch', async () => {
    const pendingFetches = installDeferredFetch();
    const loadFile: LoadFile = async (_file, target) => {
      store.models = new Map([[target!.modelId!, makeModel(19, 12, 24)]]);
    };
    const { posted, dispatch } = installBridgeWindow(loadFile);

    dispatch('LOAD_MODEL', { url: 'https://models.test/validA.ifc' }, 'req-a');
    await Promise.resolve();
    expect(pendingFetches).toHaveLength(1);

    // Invalid scheme rejected before claiming a generation -> validA must stay live and succeed.
    dispatch('LOAD_MODEL', { url: 'file:///x.ifc' }, 'req-bad');
    await new Promise((r) => setTimeout(r, 10));

    const respBad = posted.find((m) => m.responseId === 'req-bad');
    expect(respBad?.error?.code).toBe('COMMAND_FAILED');
    expect(respBad?.error?.message).toMatch(/Unsupported URL scheme/);
    expect(pendingFetches[0].signal?.aborted).toBe(false);

    pendingFetches[0].resolve(makeResponse(new Uint8Array([1, 2, 3])));
    await new Promise((r) => setTimeout(r, 10));

    const respA = posted.find((m) => m.responseId === 'req-a');
    expect(respA?.error).toBeUndefined();
    expect(respA?.data).toEqual({ entities: 19, triangles: 12, vertices: 24 });
  });

  it('still resolves model A on screen when a newer URL B 404s while A is finishing loadFile', async () => {
    let finishLoadA!: () => void;
    const loadFile: LoadFile = async (file, target) => {
      await new Promise<void>((resolve) => { finishLoadA = resolve; });
      store.models = new Map([[target!.modelId!, makeModel(41, 80, 160)]]);
      expect(file.name).toBe('a.ifc');
    };
    globalThis.fetch = vi.fn(async () => makeResponse(new Uint8Array(0), false, 404, 'Not Found')) as unknown as typeof fetch;

    const loadA = loadPrimaryModel(loadFile, new File([new Uint8Array([1, 2, 3])], 'a.ifc'));
    await Promise.resolve();

    // Newer URL B claims a newer generation during A's parse, then fails with HTTP 404 without calling loadFile.
    const loadB = loadPrimaryModel(loadFile, {
      url: 'https://models.test/missing.ifc',
      formatHttpError: (res: Response) => `HTTP ${res.status}`,
    } as unknown as File);
    await expect(loadB).rejects.toThrow('HTTP 404');

    // A actually finished on screen; it must resolve with its stats rather than falsely reporting superseded.
    finishLoadA();
    await expect(loadA).resolves.toEqual({ entities: 41, triangles: 80, vertices: 160 });
  });

  it('propagates real HTTP errors on the active load without classifying them as superseded', async () => {
    globalThis.fetch = vi.fn(async () => makeResponse(new Uint8Array(0), false, 404, 'Not Found')) as unknown as typeof fetch;
    const loadFile: LoadFile = vi.fn(async () => {});

    const err = await loadPrimaryModel(loadFile, {
      url: 'https://models.test/missing.ifc',
      formatHttpError: (res: Response) => `HTTP ${res.status}`,
    } as unknown as File).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).name).toBe('Error');
    expect((err as Error).message).toBe('HTTP 404');
    expect(loadFile).not.toHaveBeenCalled();
  });
});
