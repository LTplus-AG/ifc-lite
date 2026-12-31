/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * End to end with the real programs. Set RATTLE_BIN_DIR to the unpacked release.
 * The AC20 case also needs `pnpm fixtures` or CERTIFY_AC20.
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { verifyReceipt as verifyInBrowser } from '@ifc-lite/certify-receipt/browser';
import { parsePublicKeys, TRUSTED_ISSUERS, verifyReceipt, type CertifyReceipt } from '@ifc-lite/certify-receipt/node';
import type { Comparison } from '../src/compare.js';
import { start } from './helpers.js';

const RATTLE_BIN_DIR = process.env.RATTLE_BIN_DIR;
const { BSMART_VALIDATOR_CMD } = process.env;
const root = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const AC20 = process.env.CERTIFY_AC20 ?? root('tests/models/ara3d/AC20-FZK-Haus.ifc');
const sample = (name: string) => readFileSync(root(`apps/certify-web/public/samples/${name}.ifc`));

if (!RATTLE_BIN_DIR) console.warn('SKIPPED live.test.ts: set RATTLE_BIN_DIR to the unpacked rattle-ifc release');
else if (!existsSync(AC20)) console.warn('SKIPPED the AC20 case: run `pnpm fixtures` or set CERTIFY_AC20');

describe.skipIf(!RATTLE_BIN_DIR)('live certification', { timeout: 60_000 }, () => {
  async function certify(source: Buffer, query = '') {
    const service = await start({ RATTLE_BIN_DIR: RATTLE_BIN_DIR!, ...(BSMART_VALIDATOR_CMD ? { BSMART_VALIDATOR_CMD } : {}) });
    const response = await fetch(`${service.url}/api/certify${query}`, { method: 'POST', body: new Uint8Array(source) });
    expect(response.status).toBe(200);
    const keys = parsePublicKeys(await (await fetch(`${service.url}/.well-known/ifc-certify-keys.json`)).text());
    const answer = (await response.json()) as { receipt: CertifyReceipt; comparison?: Comparison };
    for (const verify of [verifyReceipt, verifyInBrowser]) {
      expect(await verify(answer.receipt, { keys, model: source, issuers: TRUSTED_ISSUERS })).toMatchObject({ ok: true, problems: [] });
      const changed = Buffer.from(source);
      changed[changed.length - 20] ^= 1;
      expect(await verify(answer.receipt, { keys, model: changed })).toMatchObject({ ok: false, steps: { signature: 'ok', model: 'failed' } });
    }
    return { ...service, ...answer };
  }

  it('passes the clean sample with full coverage and prints its certificate', async () => {
    const { receipt, url } = await certify(sample('clean-ifc4'));
    expect(receipt).toMatchObject({
      verdict: 'pass', findingsTotal: 0, model: { schema: 'IFC4_ADD2_TC1', declaredSchema: ['IFC4'], headerViewDefinition: 'ReferenceView_V1.2' },
      coverage: { whereCompiled: 651, whereTotal: 652, skippedRules: ['IfcTransformer.CorrectTypeAssigned'], notEvaluated: [] },
      verifier: { rattleIfcCommit: '3661df5a9b2f2c6bd1f1944317291a7e4bc30fce', axioms: 0, total: true },
    });
    expect(Object.keys(receipt.verifier.binarySha256s).sort()).toEqual(['ifc-certify', 'ifc-check', 'ifc-parse', 'ifc-type', 'ifc-where']);

    const print = (value: unknown) => fetch(`${url}/api/certificate.pdf`, { method: 'POST', body: JSON.stringify(value) });
    const pdf = await PDFDocument.load(await (await print(receipt)).arrayBuffer());
    expect(pdf.getTitle()).toBe('IFC compliance certificate');
    expect((await print({ ...receipt, issuedAt: '2030-01-01T00:00:00.000Z' })).status).toBe(422);
  });

  it('finds the planted defects of the broken sample at their exact bytes', async () => {
    const source = sample('broken-ifc4');
    const { receipt } = await certify(source);
    expect(receipt.verdict).toBe('fail');
    const found = Object.fromEntries(receipt.findings.map(f => [f.rule, `#${f.instance} ${source.toString('latin1', f.byteStart, f.byteEnd).slice(0, 24)}`]));
    expect(found).toEqual({
      'IfcQuantityLength.WR22': '#134 -5.', 'inverse-cardinality': "#59 #59=IFCOPENINGELEMENT('2", 'IfcRoot.UR1': "#73 #73=IFCWINDOW('2xxxxxxxx",
      'IfcAxis2Placement3D.AxisToRefDirPosition': '#92 #92=IFCAXIS2PLACEMENT3D(', 'IfcTypeObject.NameRequired': "#48 #48=IFCWALLTYPE('2xxxxxx",
    });
    expect(receipt.coverage.placements.irrational).toBeGreaterThan(0);
  });

  it('decodes STEP escapes before it compares GlobalIds', async () => {
    const { receipt } = await certify(sample('step21-strings'));
    expect(receipt.findings.map(f => f.rule).sort()).toEqual(['IfcRoot.UR1', 'guid-format']);
  });

  it('does not pass a schema that only part of the checks cover, or none', async () => {
    const text = sample('clean-ifc4').toString('latin1');
    expect((await certify(Buffer.from(text.replace("(('IFC4'))", "(('IFC4X1'))"), 'latin1'))).receipt).toMatchObject({ verdict: 'unsupported', model: { schema: null } });
    const old = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC2X3'));ENDSEC;DATA;#1=IFCPROJECT('2xxxxxxxxxxxxxxxxxxxx1',#2,$,$,$,$,$,(#3),#4);ENDSEC;END-ISO-10303-21;".replace('#2,', '$,').replace('(#3),#4', '$,$');
    const { receipt } = await certify(Buffer.from(old));
    expect(receipt.verdict).not.toBe('pass');
    expect(receipt.coverage.notEvaluated.length).toBeGreaterThan(0);
  });

  it('does not pass a file whose rules partly gave no answer, and says how many', async () => {
    const { receipt } = await certify(readFileSync(root('rust/processing/tests/fixtures/issue_14108_indexed_grid.ifc')));
    expect(receipt).toMatchObject({ verdict: 'incomplete', findingsTotal: 0, coverage: { whereUnknown: 3 } });
    expect(receipt.coverage.notEvaluated).toEqual([expect.stringContaining('UNKNOWN result: 3')]);
  });

  it('does not pass a file with a malformed string, which the full report does not name', async () => {
    const withName = (name: string) => Buffer.from(sample('clean-ifc4').toString('latin1').replace(/ENDSEC;\s*END-ISO/, `#9000=IFCMATERIAL('${name}',$,$);\n$&`), 'latin1');
    for (const name of ['a\\b', '\\X\\e9', '\\X2\\00E9', '\\Q\\', '\xe9']) {
      const { receipt } = await certify(withName(name));
      expect(receipt, name).toMatchObject({ verdict: 'incomplete', findingsTotal: 0 });
      expect(receipt.coverage.notEvaluated, name).toEqual([expect.stringContaining('malformed string')]);
    }
    expect((await certify(withName('caf\\X2\\00E9\\X0\\'))).receipt.verdict).toBe('pass');
  });

  it('does not pass a file with a number that STEP does not allow', async () => {
    const withNumber = (x: string) => certify(Buffer.from(sample('clean-ifc4').toString('latin1').replace(/ENDSEC;\s*END-ISO/, `#9001=IFCCARTESIANPOINT((${x},0.,0.));\n$&`), 'latin1'));
    for (const x of ['5e-05', '.5', '1.e2']) {
      const { receipt } = await withNumber(x);
      expect(receipt, x).toMatchObject({ verdict: 'incomplete', findingsTotal: 0 });
      expect(receipt.coverage.notEvaluated, x).toEqual([expect.stringContaining('STEP numbers: 1 malformed number, the first in #9001')]);
    }
    expect((await withNumber('5.E-05')).receipt.verdict).toBe('pass');
  });

  it('returns a PDF directly', async () => {
    const { url } = await start({ RATTLE_BIN_DIR: RATTLE_BIN_DIR! });
    const response = await fetch(`${url}/api/certify?format=pdf`, { method: 'POST', body: new Uint8Array(sample('step21-strings')) });
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it.skipIf(!existsSync(AC20))('reports the 170 known findings of AC20-FZK-Haus', async () => {
    const { receipt, comparison } = await certify(readFileSync(AC20), BSMART_VALIDATOR_CMD ? '?compare=buildingsmart' : '');
    expect(receipt).toMatchObject({ verdict: 'fail', findingsTotal: 170, coverage: { records: 44249, placements: { total: 127, irrational: 1, errors: 0 } } });
    expect(receipt.findings).toHaveLength(170);
    if (BSMART_VALIDATOR_CMD) expect(comparison).toMatchObject({ status: 'complete', matched: 170, onlyVerified: 0, onlyReference: 0 });
    else console.warn('SKIPPED the comparison with ifcopenshell.validate: set BSMART_VALIDATOR_CMD');
  });
});
