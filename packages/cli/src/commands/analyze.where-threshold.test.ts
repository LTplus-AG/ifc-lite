/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BimContext, EntityRef } from '@ifc-lite/sdk';

vi.mock('../loader.js', () => ({ createStreamingContext: async () => ({}) }));
vi.mock('@ifc-lite/viewer-core/url', () => ({ viewerUrl: () => '' }));

import { evaluateWhere, resolveColor } from './analyze.js';

const bim = {
  properties: () => [{ name: 'P', properties: [{ name: 'N', value: 5 }] }],
  quantities: () => [],
} as unknown as BimContext;
const ref = { modelId: 'm', expressId: 1 } as unknown as EntityRef;

// `parseFloat` read only the numeric prefix of the threshold, so `>3,5`
// compared against 3 and `>0x1` against 0, and the entity matched.
describe('analyze --where threshold is read exactly (#12129)', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(['P.N>3,5', 'P.N>0x1', 'P.N>1e', 'P.N>3abc'])('%s matches nothing', (clause) => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(evaluateWhere(bim, ref, clause)).toBe(false);
  });

  it('warns about the threshold it refused', () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    evaluateWhere(bim, ref, 'P.N>2,5');
    expect(write.mock.calls.join('')).toContain('"2,5"');
  });

  it('still compares plain decimals and exponents', () => {
    expect(evaluateWhere(bim, ref, 'P.N>3.5')).toBe(true);
    expect(evaluateWhere(bim, ref, 'P.N<5e0')).toBe(false);
    expect(evaluateWhere(bim, ref, 'P.N>=5')).toBe(true);
  });
});

describe('analyze rule colour is read exactly (#12129)', () => {
  it.each(['1,abc,0', ',0.5,0', '1,2,'])('%j falls back to red instead of NaN or 0', (raw) => {
    expect(resolveColor(raw)).toEqual([1, 0, 0, 1]);
  });

  it('reads r,g,b and r,g,b,a', () => {
    expect(resolveColor('0,0.5,1')).toEqual([0, 0.5, 1, 1]);
    expect(resolveColor('0,0.5,1,0.25')).toEqual([0, 0.5, 1, 0.25]);
  });
});
