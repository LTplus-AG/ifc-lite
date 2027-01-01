/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A word that is longer than a line. The certificate is made in the process that answers everybody else. */

import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { parseReceipt } from '@ifc-lite/certify-receipt';
import { renderCertificate } from '../src/pdf.js';
import { printed } from './helpers.js';

const receipt = (item: string) => parseReceipt({
  format: 'ifc-certify-receipt/v1', issuer: 'https://certify.ifclite.dev', issuedAt: '2026-01-01T00:00:00.000Z',
  model: { sha256: 'a'.repeat(64), bytes: 1, schema: 'IFC4', declaredSchema: ['IFC4'], headerViewDefinition: null }, verdict: 'pass',
  coverage: {
    whereCompiled: 0, whereTotal: 0, skippedRules: [], outOfScope: [item], checks: {}, notEvaluated: [], records: 0, fields: 0, whereApplications: 0, whereUnknown: 0,
    placements: { total: 0, rational: 0, irrational: 0, errors: 0 },
  },
  verifier: { engine: 'rattle', rattleIfcCommit: 'b'.repeat(40), manifestSha256: 'c'.repeat(64), binarySha256s: {}, bundleSha256s: {}, axioms: 0, total: true },
  findingsTotal: 0, findings: [], signature: { alg: 'Ed25519', keyId: 'k', value: 'v' },
});

describe('renderCertificate', () => {
  // The first length took more than ten seconds when each piece was found by measuring the whole rest again.
  it.each([5000, 200_000])('prints one word of %i characters in time', async length => {
    const began = performance.now();
    await renderCertificate(receipt('A'.repeat(length)));
    expect(performance.now() - began).toBeLessThan(5000);
  }, 120_000);

  it('prints all of a long word, on lines that fit and are full', async () => {
    const word = Array.from({ length: 3000 }, (_, i) => 'AVWTo.,yiM'[(i * 7 + (i >> 3)) % 10]).join('');
    const lines = printed(await renderCertificate(receipt(`${word} end`)));
    const first = lines.indexOf('-') + 1, last = lines.findIndex(line => line.endsWith(' end')), pieces = lines.slice(first, last + 1);
    expect(pieces.join('')).toBe(`${word} end`);
    const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica), width = 595.28 - 2 * 48;
    pieces.forEach((piece, i) => {
      expect(font.widthOfTextAtSize(piece, 9)).toBeLessThanOrEqual(width + 1e-6);
      if (i < pieces.length - 1) expect(font.widthOfTextAtSize(piece + pieces[i + 1][0], 9)).toBeGreaterThan(width - 1e-6);
    });
  });
});
