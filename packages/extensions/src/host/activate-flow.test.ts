/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * End-to-end activation flow tests using the in-memory sandbox factory.
 *
 * These tests verify that the full pipeline — bundle loaded, source
 * wrapped, ctx injected, entry function invoked — produces the
 * expected outcomes. The viewer-side QuickJS factory follows the same
 * contract; tests there will swap in `createSandbox` from
 * `@ifc-lite/sandbox`.
 */

import { describe, expect, it, vi } from 'vitest';
import { parseCapability } from '../capability/parse.js';
import type { Bundle, ExtensionManifest } from '../types.js';
import { createMemorySandboxFactory } from './memory-factory.js';
import { EntrySourceError, ExtensionRuntime } from './runtime.js';

function p(raw: string) {
  const r = parseCapability(raw);
  if (!r.ok) throw new Error(r.errors[0].message);
  return r.value;
}

function makeBundle(source: string | undefined, opts: { deactivate?: string } = {}): Bundle {
  const files = new Map<string, { path: string; bytes: Uint8Array; text?: string }>();
  files.set('manifest.json', {
    path: 'manifest.json',
    bytes: new TextEncoder().encode('{}'),
    text: '{}',
  });
  if (source !== undefined) {
    files.set('src/activate.js', {
      path: 'src/activate.js',
      bytes: new TextEncoder().encode(source),
      text: source,
    });
  }
  if (opts.deactivate !== undefined) {
    files.set('src/deactivate.js', {
      path: 'src/deactivate.js',
      bytes: new TextEncoder().encode(opts.deactivate),
      text: opts.deactivate,
    });
  }
  const manifest: ExtensionManifest = {
    manifestVersion: 1,
    id: 'com.example.flow',
    name: 'Flow Test',
    description: 'Activation flow fixture.',
    version: '0.0.1',
    engines: { ifcLiteSdk: '>=0.0.0' },
    capabilities: ['model.read'],
    activation: ['onStartup'],
    entry: {
      ...(source !== undefined ? { activate: 'src/activate.js' } : {}),
      ...(opts.deactivate !== undefined ? { deactivate: 'src/deactivate.js' } : {}),
    },
  };
  return { manifest, files, source: { kind: 'memory' } };
}

describe('ExtensionRuntime.activate — entry execution', () => {
  it('runs entry.activate with ctx populated from sdk', async () => {
    const factory = createMemorySandboxFactory();
    const sdk = { greet: () => 'hello' };
    const runtime = new ExtensionRuntime({ factory, sdk });
    const bundle = makeBundle(
      'function activate(ctx) { return ctx.bim.greet(); }',
    );
    const record = await runtime.activate('com.example.flow', [p('model.read')], bundle);
    expect(record.activateResult?.value).toBe('hello');
  });

  it('returns undefined activateResult when entry.activate is absent', async () => {
    const runtime = new ExtensionRuntime({ factory: createMemorySandboxFactory() });
    const bundle = makeBundle(undefined);
    const record = await runtime.activate('com.example.flow', [], bundle);
    expect(record.activateResult).toBeUndefined();
  });

  it('captures console logs from activate', async () => {
    const runtime = new ExtensionRuntime({ factory: createMemorySandboxFactory() });
    const bundle = makeBundle(
      'function activate(ctx) { console.log("activating"); }',
    );
    const record = await runtime.activate('com.example.flow', [], bundle);
    expect(record.activateResult?.logs?.[0].message).toBe('activating');
  });

  it('disposes sandbox and propagates EntrySourceError on bad source', async () => {
    const factory = createMemorySandboxFactory();
    const runtime = new ExtensionRuntime({ factory });
    const bundle = makeBundle('export default function activate(ctx) {}');
    await expect(
      runtime.activate('com.example.flow', [], bundle),
    ).rejects.toBeInstanceOf(EntrySourceError);
    expect(runtime.isActive('com.example.flow')).toBe(false);
  });

  it('disposes sandbox if the entry script throws', async () => {
    const runtime = new ExtensionRuntime({ factory: createMemorySandboxFactory() });
    const bundle = makeBundle('function activate(ctx) { throw new Error("nope"); }');
    await expect(
      runtime.activate('com.example.flow', [], bundle),
    ).rejects.toThrow('nope');
    expect(runtime.isActive('com.example.flow')).toBe(false);
  });

  it('rejects when entry.activate path does not exist in bundle', async () => {
    const runtime = new ExtensionRuntime({ factory: createMemorySandboxFactory() });
    const bundle = makeBundle(undefined);
    bundle.manifest.entry.activate = 'src/missing.js';
    await expect(
      runtime.activate('com.example.flow', [], bundle),
    ).rejects.toThrow(/not found in bundle/);
    expect(runtime.isActive('com.example.flow')).toBe(false);
  });

  it('idempotence still holds when activate has executed', async () => {
    const factory = createMemorySandboxFactory();
    const runtime = new ExtensionRuntime({ factory });
    const bundle = makeBundle('function activate(ctx) { return 1; }');
    const a = await runtime.activate('com.example.flow', [], bundle);
    const b = await runtime.activate('com.example.flow', [], bundle);
    expect(a).toBe(b);
    // activateResult should remain whatever the first run produced.
    expect(a.activateResult?.value).toBe(1);
  });
});

describe('ExtensionRuntime.deactivateWithBundle — entry execution', () => {
  it('runs entry.deactivate then disposes', async () => {
    const factory = createMemorySandboxFactory();
    const runtime = new ExtensionRuntime({ factory });
    const bundle = makeBundle(
      'function activate(ctx) {}',
      { deactivate: 'function deactivate(ctx) { console.log("bye"); }' },
    );
    await runtime.activate('com.example.flow', [], bundle);
    await runtime.deactivateWithBundle('com.example.flow', bundle);
    expect(runtime.isActive('com.example.flow')).toBe(false);
  });

  it('disposes even when deactivate throws', async () => {
    const factory = createMemorySandboxFactory();
    const runtime = new ExtensionRuntime({ factory });
    const bundle = makeBundle(
      'function activate(ctx) {}',
      { deactivate: 'function deactivate(ctx) { throw new Error("oops"); }' },
    );
    await runtime.activate('com.example.flow', [], bundle);
    await expect(
      runtime.deactivateWithBundle('com.example.flow', bundle),
    ).resolves.toBeUndefined();
    expect(runtime.isActive('com.example.flow')).toBe(false);
  });

  it('no-op when deactivate path is absent', async () => {
    const factory = createMemorySandboxFactory();
    const runtime = new ExtensionRuntime({ factory });
    const bundle = makeBundle('function activate(ctx) {}');
    await runtime.activate('com.example.flow', [], bundle);
    await runtime.deactivateWithBundle('com.example.flow', bundle);
    expect(runtime.isActive('com.example.flow')).toBe(false);
  });

  it('no-op for unknown extension id', async () => {
    const runtime = new ExtensionRuntime({ factory: createMemorySandboxFactory() });
    const bundle = makeBundle('function activate(ctx) {}');
    await expect(
      runtime.deactivateWithBundle('not-active', bundle),
    ).resolves.toBeUndefined();
  });

  it('warns and still disposes when deactivate entry fails validation', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const runtime = new ExtensionRuntime({ factory: createMemorySandboxFactory() });
      const bundle = makeBundle('function activate(ctx) {}', {
        deactivate: 'function deactivate( {',
      });
      await runtime.activate('com.example.flow', [], bundle);
      await runtime.deactivateWithBundle('com.example.flow', bundle);
      expect(runtime.isActive('com.example.flow')).toBe(false);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('failed validation'),
        expect.anything(),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('warns on rejected async deactivate hooks without blocking disposal', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const runtime = new ExtensionRuntime({ factory: createMemorySandboxFactory() });
      const bundle = makeBundle('function activate(ctx) {}', {
        deactivate: 'async function deactivate() { throw new Error("async boom"); }',
      });
      await runtime.activate('com.example.flow', [], bundle);
      await runtime.deactivateWithBundle('com.example.flow', bundle);
      expect(runtime.isActive('com.example.flow')).toBe(false);
      await Promise.resolve();
      await Promise.resolve();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Async deactivate entry failed'),
        expect.objectContaining({ message: 'async boom' }),
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe('ExtensionRuntime — sdk plumbing', () => {
  it('passes the runtime sdk through ctx.bim', async () => {
    const sdk = { ping: () => 'pong' };
    const runtime = new ExtensionRuntime({ factory: createMemorySandboxFactory(), sdk });
    const bundle = makeBundle(
      'function activate(ctx) { return ctx.bim.ping(); }',
    );
    const record = await runtime.activate('com.example.flow', [], bundle);
    expect(record.activateResult?.value).toBe('pong');
  });

  it('ctx.bim is undefined when no sdk is provided', async () => {
    const runtime = new ExtensionRuntime({ factory: createMemorySandboxFactory() });
    const bundle = makeBundle(
      'function activate(ctx) { return typeof ctx.bim; }',
    );
    const record = await runtime.activate('com.example.flow', [], bundle);
    expect(record.activateResult?.value).toBe('undefined');
  });
});

describe('ExtensionRuntime.disposeAll — partial failure isolation (#15240)', () => {
  it('continues disposing remaining sandboxes when one fails and re-runs activate on restart', async () => {
    const baseFactory = createMemorySandboxFactory();
    const disposedIds: string[] = [];
    const counts = new Map<string, number>();
    let failFirstA = true;
    const runtime = new ExtensionRuntime({
      factory: {
        async create(opts) {
          const handle = await baseFactory.create(opts);
          return {
            run: (src, runOpts) => handle.run(src, runOpts),
            setGlobal: (name, value) => handle.setGlobal(name, value),
            get isDisposed() {
              return handle.isDisposed;
            },
            async dispose() {
              if (opts.extensionId === 'com.example.a' && failFirstA) {
                failFirstA = false;
                throw new Error('sandbox a dispose boom');
              }
              disposedIds.push(opts.extensionId);
              await handle.dispose();
            },
          };
        },
      },
      sdk: {
        bump(id: string) {
          counts.set(id, (counts.get(id) ?? 0) + 1);
          return counts.get(id);
        },
      },
    });

    const bundleA = makeBundle('function activate(ctx) { return ctx.bim.bump("com.example.a"); }');
    const bundleB = makeBundle('function activate(ctx) { return ctx.bim.bump("com.example.b"); }');

    const firstA = await runtime.activate('com.example.a', [], bundleA);
    const firstB = await runtime.activate('com.example.b', [], bundleB);
    expect(firstA.activateResult?.value).toBe(1);
    expect(firstB.activateResult?.value).toBe(1);

    await expect(runtime.disposeAll()).rejects.toThrow('sandbox a dispose boom');

    expect(runtime.isActive('com.example.a')).toBe(false);
    expect(runtime.isActive('com.example.b')).toBe(false);
    expect(runtime.list()).toEqual([]);
    expect(disposedIds).toEqual(['com.example.b']);

    // Restart must create a fresh sandbox for com.example.b and re-run activate().
    const secondB = await runtime.activate('com.example.b', [], bundleB);
    expect(secondB).not.toBe(firstB);
    expect(secondB.activateResult?.value).toBe(2);
  });

  it('collects multiple disposal failures into an AggregateError after attempting every sandbox', async () => {
    const baseFactory = createMemorySandboxFactory();
    const disposedIds: string[] = [];
    const errA = new Error('sandbox a boom');
    const errC = new Error('sandbox c sync boom');
    const runtime = new ExtensionRuntime({
      factory: {
        async create(opts) {
          const handle = await baseFactory.create(opts);
          return {
            run: (src, runOpts) => handle.run(src, runOpts),
            setGlobal: (name, value) => handle.setGlobal(name, value),
            dispose() {
              if (opts.extensionId === 'com.example.a') return Promise.reject(errA);
              if (opts.extensionId === 'com.example.c') throw errC;
              disposedIds.push(opts.extensionId);
              return handle.dispose();
            },
          };
        },
      },
    });

    await runtime.activate('com.example.a', []);
    await runtime.activate('com.example.b', []);
    await runtime.activate('com.example.c', []);

    let caught: unknown;
    try {
      await runtime.disposeAll();
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AggregateError);
    if (!(caught instanceof AggregateError)) throw new Error('expected AggregateError');
    expect(caught.errors).toEqual([errA, errC]);
    expect(runtime.list()).toEqual([]);
    expect(disposedIds).toEqual(['com.example.b']);
  });

  it('still disposes an activation that finished draining after an earlier sandbox throws', async () => {
    const baseFactory = createMemorySandboxFactory();
    const disposedIds: string[] = [];
    let releaseB!: () => void;
    const gateB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    let bStarted!: () => void;
    const bCreateStarted = new Promise<void>((resolve) => {
      bStarted = resolve;
    });

    const runtime = new ExtensionRuntime({
      factory: {
        async create(opts) {
          if (opts.extensionId === 'com.example.b') {
            bStarted();
            await gateB;
          }
          const handle = await baseFactory.create(opts);
          return {
            run: (src, runOpts) => handle.run(src, runOpts),
            setGlobal: (name, value) => handle.setGlobal(name, value),
            async dispose() {
              if (opts.extensionId === 'com.example.a') {
                throw new Error('sandbox a boom');
              }
              disposedIds.push(opts.extensionId);
              await handle.dispose();
            },
          };
        },
      },
    });

    await runtime.activate('com.example.a', []);
    const pendingB = runtime.activate('com.example.b', []);
    await bCreateStarted;

    const disposePromise = runtime.disposeAll();
    releaseB();
    await pendingB;

    await expect(disposePromise).rejects.toThrow('sandbox a boom');
    expect(runtime.list()).toEqual([]);
    expect(disposedIds).toEqual(['com.example.b']);
  });
});
