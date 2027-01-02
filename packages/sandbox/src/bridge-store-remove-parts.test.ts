/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Sandbox bridge exposure and permission gating for `bim.store.removeWithParts` (#16138). */

import { describe, expect, it } from 'vitest';
import type { BimContext, EntityRef, RemoveWithPartsOptions, RemoveWithPartsResult } from '@ifc-lite/sdk';
import { NAMESPACE_SCHEMAS } from './bridge-schema.js';
import { createSandbox } from './sandbox.js';

describe('bim.store.removeWithParts sandbox bridge (#16138)', () => {
  it('registers removeWithParts in NAMESPACE_SCHEMAS under the store namespace', () => {
    const storeNs = NAMESPACE_SCHEMAS.find((ns) => ns.name === 'store');
    expect(storeNs?.permission).toBe('store');
    const method = storeNs?.methods.find((m) => m.name === 'removeWithParts');
    expect(method).toBeDefined();
    expect(method?.args).toEqual(['dump', 'dump']);
    expect(method?.paramNames).toEqual(['entity', 'options']);
  });

  it('forwards calls (with and without preview), accepts BimEntity or EntityRef, and ignores map index', async () => {
    const calls: Array<{ ref: EntityRef; options: RemoveWithPartsOptions | undefined }> = [];
    const mockSdk = {
      store: {
        removeWithParts: (ref: EntityRef, options?: RemoveWithPartsOptions): RemoveWithPartsResult => {
          calls.push({ ref, options });
          const preview = options?.preview === true;
          return {
            removed: [ref, { modelId: ref.modelId, expressId: ref.expressId + 100 }],
            kept: [{ ref: { modelId: ref.modelId, expressId: ref.expressId + 200 }, reason: 'Also a part of living whole #25' }],
            preview,
          };
        },
      },
    } as unknown as BimContext;

    const sandbox = await createSandbox(mockSdk, {
      permissions: { store: true, query: false, viewer: false, mutate: false, model: false, lens: false, export: false, files: false },
    });
    try {
      const previewRes = await sandbox.eval(
        `bim.store.removeWithParts({ ref: { modelId: 'm1', expressId: 20 } }, { preview: true })`,
        { typescript: false },
      );
      expect(previewRes.value).toEqual({
        removed: [{ modelId: 'm1', expressId: 20 }, { modelId: 'm1', expressId: 120 }],
        kept: [{ ref: { modelId: 'm1', expressId: 220 }, reason: 'Also a part of living whole #25' }],
        preview: true,
      });

      const mappedRes = await sandbox.eval(
        `[{ modelId: 'm1', expressId: 30 }].map(bim.store.removeWithParts)`,
        { typescript: false },
      );
      expect(mappedRes.value).toEqual([
        {
          removed: [{ modelId: 'm1', expressId: 30 }, { modelId: 'm1', expressId: 130 }],
          kept: [{ ref: { modelId: 'm1', expressId: 230 }, reason: 'Also a part of living whole #25' }],
          preview: false,
        },
      ]);

      expect(calls).toEqual([
        { ref: { modelId: 'm1', expressId: 20 }, options: { preview: true } },
        { ref: { modelId: 'm1', expressId: 30 }, options: undefined },
      ]);

      await expect(
        sandbox.eval(`bim.store.removeWithParts({ invalid: true })`, { typescript: false }),
      ).rejects.toThrow('bim.store.removeWithParts: invalid entity reference');
    } finally {
      sandbox.dispose();
    }
  });

  it('keeps bim.store.removeWithParts unavailable under default read-only permissions', async () => {
    const sandbox = await createSandbox({} as BimContext);
    try {
      const res = await sandbox.eval('typeof bim.store', { typescript: false });
      expect(res.value).toBe('undefined');
    } finally {
      sandbox.dispose();
    }
  });
});
