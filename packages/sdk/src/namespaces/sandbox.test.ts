/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface SdkManifest {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

const manifest = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as SdkManifest;

const EXPECTED_MISSING_MESSAGE =
  'bim.sandbox needs the optional package "@ifc-lite/sandbox", which could not be loaded. ' +
  'Install it; in a browser, your bundler must also include it.';

const EXPECTED_INVALID_MODULE_MESSAGE =
  'bim.sandbox loaded "@ifc-lite/sandbox", but it does not export createSandbox. ' +
  'Either "@ifc-lite/sandbox" is not installed (and the bundler replaced it with an empty stand-in), ' +
  'or an incompatible version is installed — install "@ifc-lite/sandbox" >= 4.0.0.';

/**
 * Simulate an import failure inside `loadSandbox()` without throwing directly
 * from the `vi.doMock` factory (Vitest wraps factory throws into a generic
 * `[vitest] There was an error when mocking a module` error). Spreading the
 * mocked namespace triggers the enumerable getter inside `loadSandbox()`'s
 * `try/catch`, delivering the exact error instance to `loadSandbox()`.
 */
function mockSandboxImportFailure(error: unknown): void {
  vi.doMock('@ifc-lite/sandbox', () =>
    Object.defineProperty({}, 'createSandbox', {
      enumerable: true,
      get() {
        throw error;
      },
    }),
  );
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('Expected promise to reject, but it resolved');
}

describe('SandboxNamespace optional @ifc-lite/sandbox peer dependency (#16136)', () => {
  afterEach(() => {
    vi.doUnmock('@ifc-lite/sandbox');
    vi.resetModules();
  });

  it('declares @ifc-lite/sandbox as an optional peer dependency rather than a required dependency', () => {
    expect(manifest.dependencies?.['@ifc-lite/sandbox']).toBeUndefined();
    expect(manifest.optionalDependencies?.['@ifc-lite/sandbox']).toBeUndefined();
    expect(manifest.peerDependencies?.['@ifc-lite/sandbox']).toBe('>=4.0.0');
    expect(manifest.peerDependenciesMeta?.['@ifc-lite/sandbox']?.optional).toBe(true);
  });

  it('reports a clear error when Node cannot resolve @ifc-lite/sandbox', async () => {
    const rawError = Object.assign(
      new Error("Cannot find package '@ifc-lite/sandbox' imported from /virtual/sandbox.js"),
      { code: 'ERR_MODULE_NOT_FOUND' },
    );
    vi.resetModules();
    mockSandboxImportFailure(rawError);
    const { SandboxNamespace } = await import('./sandbox.js');
    const ns = new SandboxNamespace({});
    const caught = await captureRejection(ns.eval('1 + 1'));
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe(EXPECTED_MISSING_MESSAGE);
    expect((caught as Error).cause).toBe(rawError);
  });

  it('reports a clear error when Vite dev stubs the missing optional peer dependency', async () => {
    const rawError = new Error(
      'Could not resolve "@ifc-lite/sandbox" imported by "@ifc-lite/sdk". Is it installed?',
    );
    vi.resetModules();
    mockSandboxImportFailure(rawError);
    const { SandboxNamespace } = await import('./sandbox.js');
    const ns = new SandboxNamespace({});
    const caught = await captureRejection(ns.eval('1 + 1'));
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe(EXPECTED_MISSING_MESSAGE);
    expect((caught as Error).cause).toBe(rawError);
  });

  it('reports a clear error when Chromium rejects an unbundled bare specifier', async () => {
    for (const msg of [
      "Failed to resolve module specifier '@ifc-lite/sandbox'. Relative references must start with either \"/\", \"./\", or \"../\".",
      'Failed to resolve module specifier "@ifc-lite/sandbox". Relative references must start with either "/", "./", or "../".',
    ]) {
      const rawError = new TypeError(msg);
      vi.doUnmock('@ifc-lite/sandbox');
      vi.resetModules();
      mockSandboxImportFailure(rawError);
      const { SandboxNamespace } = await import('./sandbox.js');
      const ns = new SandboxNamespace({});
      const caught = await captureRejection(ns.eval('1 + 1'));
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toBe(EXPECTED_MISSING_MESSAGE);
      expect((caught as Error).cause).toBe(rawError);
    }
  });

  it('reports a clear error when Firefox rejects an unbundled bare specifier', async () => {
    for (const msg of [
      'The specifier \u201C@ifc-lite/sandbox\u201D was a bare specifier, but was not remapped to anything. Relative module specifiers must start with \u201C./\u201D, \u201C../\u201D or \u201C/\u201D.',
      'The specifier "@ifc-lite/sandbox" was a bare specifier, but was not remapped to anything. Relative module specifiers must start with "./", "../" or "/".',
    ]) {
      const rawError = new TypeError(msg);
      vi.doUnmock('@ifc-lite/sandbox');
      vi.resetModules();
      mockSandboxImportFailure(rawError);
      const { SandboxNamespace } = await import('./sandbox.js');
      const ns = new SandboxNamespace({});
      const caught = await captureRejection(ns.eval('1 + 1'));
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toBe(EXPECTED_MISSING_MESSAGE);
      expect((caught as Error).cause).toBe(rawError);
    }
  });

  it('reports a clear error when Safari rejects an unbundled bare specifier', async () => {
    const rawError = new TypeError(
      "Module name, '@ifc-lite/sandbox' does not resolve to a valid URL.",
    );
    vi.resetModules();
    mockSandboxImportFailure(rawError);
    const { SandboxNamespace } = await import('./sandbox.js');
    const ns = new SandboxNamespace({});
    const caught = await captureRejection(ns.eval('1 + 1'));
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe(EXPECTED_MISSING_MESSAGE);
    expect((caught as Error).cause).toBe(rawError);
  });

  it('reports a distinct error when the loaded module has no createSandbox (empty stand-in or incompatible version)', async () => {
    for (const mockModule of [{ default: {} }, { default: {}, version: '0.0.0' }]) {
      vi.doUnmock('@ifc-lite/sandbox');
      vi.resetModules();
      vi.doMock('@ifc-lite/sandbox', () => mockModule);
      const { SandboxNamespace } = await import('./sandbox.js');
      const ns = new SandboxNamespace({});
      const evalErr = await captureRejection(ns.eval('1 + 1'));
      expect(evalErr).toBeInstanceOf(Error);
      expect((evalErr as Error).message).toBe(EXPECTED_INVALID_MODULE_MESSAGE);
      expect((evalErr as Error).cause).toBeUndefined();

      const permsErr = await captureRejection(ns.getDefaultPermissions());
      expect(permsErr).toBeInstanceOf(Error);
      expect((permsErr as Error).message).toBe(EXPECTED_INVALID_MODULE_MESSAGE);
      expect((permsErr as Error).cause).toBeUndefined();
    }
  });

  it('rethrows unrelated errors from @ifc-lite/sandbox without masking them as missing-package errors', async () => {
    const runtimeError = new Error('QuickJS runtime initialization failed');
    vi.resetModules();
    mockSandboxImportFailure(runtimeError);
    const { SandboxNamespace } = await import('./sandbox.js');
    const ns = new SandboxNamespace({});
    const caught = await captureRejection(ns.eval('1 + 1'));
    expect(caught).toBe(runtimeError);
  });
});
