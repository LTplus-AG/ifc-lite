/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Without a public key the verify page confirms nothing, and calls nothing false either. */

import { createHash } from 'node:crypto';
import type { ReceiptBody } from '@ifc-lite/certify-receipt/browser';
import { generateSigningKey, keySet, signReceipt } from '@ifc-lite/certify-receipt/node';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyPage } from '../src/pages/verify.js';

interface Fake { tag: string; attrs: Record<string, unknown>; children: unknown[]; value: string }
const page = vi.hoisted(() => ({ pick: [] as Array<(file: File) => void>, own: undefined as unknown }));
vi.mock('../src/dom.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/dom.js')>(),
  filePicker: ({ pick }: { pick: (file: File) => void }) => { page.pick.push(pick); return { children: [] }; },
  h: (tag: string, attrs: Record<string, unknown>, ...children: unknown[]) => {
    const made: Fake = { tag, attrs, children, value: '' };
    if (attrs.id === 'own-key') page.own = made;
    return made;
  },
  fill: (element: Fake, ...children: unknown[]) => { element.children = children; },
  titleBlock: () => ({ children: ['FACTS'] }),
}));

const MODEL = 'ISO-10303-21;', key = generateSigningKey(), other = generateSigningKey();
const body = (issuer = 'https://certify.ifclite.dev') => ({
  format: 'ifc-certify-receipt/v1', issuer, issuedAt: '2026-12-31T00:00:00.000Z', verdict: 'pass', findingsTotal: 0, findings: [],
  model: { sha256: createHash('sha256').update(MODEL).digest('hex'), bytes: MODEL.length, schema: 'IFC4', declaredSchema: ['IFC4'], headerViewDefinition: null },
  coverage: {
    whereCompiled: 1, whereTotal: 1, skippedRules: [], outOfScope: [], checks: { integrity: 'complete' }, notEvaluated: [], records: 1, fields: 1, whereApplications: 1, whereUnknown: 0,
    placements: { total: 0, rational: 0, irrational: 0, errors: 0 },
  },
  verifier: { engine: 'rattle', rattleIfcCommit: 'c'.repeat(40), manifestSha256: 'd'.repeat(64), binarySha256s: {}, bundleSha256s: {}, axioms: 0, total: true },
}) as unknown as ReceiptBody;
const text = (node: unknown): string => typeof node === 'string' ? `${node}|` : node && typeof node === 'object' ? ((node as Fake).children ?? []).map(text).join('') : '';

/** Opens the page, adds the receipt and the file, and gives what stands below. */
async function open(receipt: unknown, model = MODEL, published?: object) {
  page.pick = [];
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('fetch', async () => published ? Response.json(published) : new Response(null, { status: 503 }));
  const view = verifyPage() as unknown as Fake, output = view.children.at(-1) as Fake;
  const [pickReceipt, pickModel] = page.pick;
  await vi.waitFor(() => expect(text(view)).toMatch(published ? /published keys are loaded/ : /public keys cannot be loaded/));
  // The file first: only the receipt fills the space below.
  pickModel(new File([model], 'a.ifc'));
  await vi.waitFor(() => expect(text(view)).toContain('a.ifc, '));
  pickReceipt(new File([JSON.stringify(receipt)], 'a.receipt.json'));
  await vi.waitFor(() => expect(text(output)).toMatch(/Genuine\. |Not genuine|cannot be verified yet/));
  return () => text(output);
}
const NO_KEY = 'This receipt cannot be verified yet, because no public key is loaded.';

afterEach(() => { vi.unstubAllGlobals(); });

describe('a receipt without a public key', () => {
  it('cannot be verified yet, and nothing in it looks confirmed', async () => {
    const said = (await open(signReceipt(body(), key)))();
    expect(said).toMatch(new RegExp(`^${NO_KEY.replace(/\./g, '\\.')}`));
    expect(said).not.toMatch(/genuine|No trusted key|Failed|Pass|What the receipt says/i);
    // Only the form of the receipt can be judged without a key.
    expect(said.match(/OK\|/g)).toHaveLength(1);
    expect(said).toContain('OK|The receipt is complete and well formed|');
    expect(said.match(/Not checked\|/g)).toHaveLength(4);
  });

  it('still names what is wrong without a key', async () => {
    const elsewhere = (await open(signReceipt(body('https://example.org'), key), `${MODEL} `))();
    expect(elsewhere).toContain(NO_KEY);
    expect(elsewhere).toContain('The issuer https://example.org is not trusted');
    expect(elsewhere).toContain('The receipt is for another file');
    expect(elsewhere).not.toContain('No trusted key');
    expect((await open({ format: 'x' }))()).toMatch(/^Not genuine for this file\./);
  });

  it('is verified as soon as someone enters a key', async () => {
    const said = await open(signReceipt(body(), key)), own = page.own as Fake;
    own.value = key.publicKey.x;
    (own.attrs.input as () => void)();
    await vi.waitFor(() => expect(said()).toMatch(/^Genuine\. The receipt belongs to this file\./));
    expect(said()).toContain('What the receipt says');
  });
});

describe('a receipt with public keys', () => {
  const keys = keySet('https://certify.ifclite.dev', [key.publicKey]);
  it('is genuine, or not when no key fits', async () => {
    expect((await open(signReceipt(body(), key), MODEL, keys))()).toMatch(/^Genuine\./);
    const foreign = (await open(signReceipt(body(), other), MODEL, keys))();
    expect(foreign).toMatch(/^Not genuine for this file\./);
    expect(foreign).toContain(`No trusted key has the id ${other.keyId}`);
  });
});
