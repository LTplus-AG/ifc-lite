/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** An incomplete result without findings opens with its reasons. Every other result opens with its findings. */

import type { CertifyReceipt, ReceiptVerdict } from '@ifc-lite/certify-receipt/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resultView } from '../src/certify/result.js';
import { coverageView } from '../src/receipt-view.js';

interface Fake { tag: string; children: unknown[] }
const page = vi.hoisted(() => ({ panels: [] as Array<{ name: string }> }));
vi.mock('../src/dom.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/dom.js')>(),
  h: (tag: string, _attrs: object, ...children: unknown[]): Fake => ({ tag, children }),
  fill: () => {},
  titleBlock: () => ({ tag: 'title-block', children: [] }),
  table: (_columns: string[], _rows: unknown[], label: string) => ({ tag: `table ${label}`, children: [] }),
  tabs: (_label: string, panels: Array<{ name: string }>) => { page.panels = panels; return { tag: 'tabs', children: [] }; },
}));

const REASONS = Array.from({ length: 40 }, (_, i) => `reason ${i + 1}: ${'a long sentence '.repeat(20)}end`);
const receipt = (verdict: ReceiptVerdict, findingsTotal: number, notEvaluated: string[]) => ({
  verdict, findingsTotal, findings: [], model: { sha256: 'a', bytes: 1, schema: 'IFC4', declaredSchema: ['IFC4'] }, issuer: 'i', issuedAt: '2026-01-01T00:00:00Z',
  verifier: { rattleIfcCommit: 'c'.repeat(40), binarySha256s: {}, bundleSha256s: {} },
  coverage: { records: 1, fields: 0, whereCompiled: 0, whereTotal: 0, whereApplications: 0, whereUnknown: 0, checks: {}, placements: { total: 0, rational: 0, irrational: 0, errors: 0 }, notEvaluated, skippedRules: [], outOfScope: [] },
}) as unknown as CertifyReceipt;
/** The parts in their order. */
const parts = (node: unknown): string[] => typeof node === 'string' ? [node] : node && typeof node === 'object' ? [(node as Fake).tag, ...(node as Fake).children.flatMap(parts)] : [];

afterEach(() => { vi.unstubAllGlobals(); });

describe('what a result opens with', () => {
  it.each<[ReceiptVerdict, number, string[], boolean]>([
    ['incomplete', 0, REASONS, true],
    ['pass', 0, [], false],
    ['fail', 2, [], false],
    ['fail', 2, REASONS, false],
    ['unsupported', 0, REASONS, false],
  ])('%s, %i findings', (verdict, total, reasons, first) => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }));
    vi.stubGlobal('localStorage', { getItem: () => null });
    const made = receipt(verdict, total, reasons);
    resultView({ name: 'a.ifc', source: new Uint8Array(), receipt: made, health: { maxUploadBytes: 1, comparison: false, ephemeralKey: false } });
    const findings = `Findings (${total})`;
    expect(page.panels.map(({ name }) => name)).toEqual([...(first ? ['Coverage', findings] : [findings, 'Coverage']), 'buildingSMART diff', 'Signature']);

    const order = parts(coverageView(made));
    expect(order.filter(part => part.startsWith('reason '))).toEqual(reasons);
    if (reasons.length) expect(order.indexOf('No answer') < order.indexOf('table Checks')).toBe(first);
  });
});
