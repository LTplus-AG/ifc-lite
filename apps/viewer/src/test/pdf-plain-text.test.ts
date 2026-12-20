/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { deflateSync } from 'node:zlib';
import { pdfPlainText } from './pdf-plain-text.js';

it('#13963 preserves a final 0x0d in a compressed sheet stream before the LF separator', () => {
  // The %S comment sets the low byte of the Adler-32 checksum to 0x0d.
  const operators = '1 2 m\n3 4 l\nS\n%S';
  const body = deflateSync(operators);
  assert.equal(body.at(-1), 0x0d);
  for (const newline of ['\n', '\r\n']) {
    const header = `<< /Length ${body.length} /Filter /FlateDecode >>\nstream${newline}`;
    const pdf = Buffer.concat([Buffer.from(header), body, Buffer.from(newline + 'endstream')]);
    assert.ok(pdfPlainText(pdf).includes(operators));
  }
});

it('#13963 uses the direct length even when the compressed payload contains an end marker', () => {
  const operators = '(first\nendstream\nlast) Tj';
  const body = deflateSync(operators, { level: 0 });
  assert.ok(body.includes('\nendstream'));
  const header = `<< /Length ${body.length} >>\nstream\n`;
  const plain = '\nendstream\n<< /Length 3 >>\nstream\nabc\nendstream';
  const pdf = Buffer.concat([Buffer.from(header), body, Buffer.from(plain)]);
  assert.equal(pdfPlainText(pdf), header + operators + plain);
});

it('#13963 takes the outer length across nested jsPDF stream dictionaries', () => {
  const operators = '(first\nendstream\nlast) Tj';
  const body = deflateSync(operators, { level: 0 });
  for (const entries of [
    `/Length ${body.length} /Filter /FlateDecode /DecodeParms << /Predictor 1 >>`,
    `/Length ${body.length} /Label (nested (>> /Length 2) text) /DecodeParms << /Predictor 1 >>`,
    `/Meta << /Length 2 >> /Length ${body.length} /DecodeParms << /Predictor 1 >>`,
  ]) {
    const header = `<< ${entries} >>\nstream\n`;
    const pdf = Buffer.concat([Buffer.from(header), body, Buffer.from('\nendstream')]);
    assert.equal(pdfPlainText(pdf), header + operators + '\nendstream');
  }
});
