// SPDX-License-Identifier: MPL-2.0

import { expect, it, vi } from 'vitest';
import { buildGeometryPrePass } from './index.js';

it('releases the producer cache even on an empty scan or error (#13916)', () => {
  const clearPrePassCache = vi.fn();
  const api = { clearPrePassCache, buildPrePassOnce: () => ({ jobs: new Uint32Array(), totalJobs: 0 }) };
  const result = buildGeometryPrePass(api, new Uint8Array());
  expect(structuredClone(result).jobs).toHaveLength(0);
  expect(clearPrePassCache).toHaveBeenCalledTimes(1);
  api.buildPrePassOnce = () => { throw new Error('scan failed'); };
  expect(() => buildGeometryPrePass(api, new Uint8Array())).toThrow('scan failed');
  expect(clearPrePassCache).toHaveBeenCalledTimes(2);
});
