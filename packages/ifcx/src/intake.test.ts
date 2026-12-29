/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { addIfcxOverlay, IfcxIntakeError, parseFederatedIfcx, parseIfcx, readIfcxStack } from './index.js';
import { checkIfcxIntake, INTAKE_LIMITS, type IntakeLimits } from './intake.js';

type Recipe = (string | { hex: string } | [string | Recipe, number])[];
interface Case {
  id: string;
  limits?: Partial<IntakeLimits>;
  file: Recipe;
  bytes: number;
  sha256: string;
  expect: { accept: true } | { code: string };
}
const vectors = JSON.parse(
  readFileSync(new URL('../../../tests/vectors/ifcx-param/intake.json', import.meta.url), 'utf8'),
) as { limits: IntakeLimits; classes: { small: number; medium: number }; cases: Case[] };

function build(recipe: Recipe): Buffer {
  return Buffer.concat(recipe.map((part) => {
    if (typeof part === 'string') return Buffer.from(part);
    if ('hex' in part) return Buffer.from(part.hex, 'hex');
    const [what, times] = part;
    const once = typeof what === 'string' ? Buffer.from(what) : build(what);
    return Buffer.alloc(once.length * times, once);
  }));
}

function codeOf(bytes: Uint8Array, limits?: IntakeLimits): string | undefined {
  try {
    checkIfcxIntake(bytes, 'IFCX file', limits);
    return undefined;
  } catch (error) {
    assert.ok(error instanceof IfcxIntakeError, String(error));
    return error.code;
  }
}

describe('intake vectors of ifcx-param', () => {
  it('has the numbers of the table', () => assert.deepEqual(INTAKE_LIMITS, vectors.limits));

  // The large files are up to 500 MB each. IFCX_INTAKE_LARGE=1 builds them too.
  const large = vectors.cases.filter((c) => c.bytes > vectors.classes.medium);
  const leftOut = process.env.IFCX_INTAKE_LARGE === '1' ? [] : large;
  it(`leaves out ${leftOut.length} large cases of ${vectors.cases.length}`, () => assert.equal(large.length, 4));

  for (const c of vectors.cases) {
    if (leftOut.includes(c)) continue;
    it(c.id, () => {
      const bytes = build(c.file);
      assert.equal(bytes.length, c.bytes);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), c.sha256);
      assert.equal(codeOf(bytes, { ...INTAKE_LIMITS, ...c.limits }), 'code' in c.expect ? c.expect.code : undefined);
    });
  }
});

const HEADER = '"header":{"ifcxVersion":"ifcx_alpha"}';
const encode = (text: string) => new TextEncoder().encode(text);

describe('checks before parsing', () => {
  it('leaves what is no JSON to the parser', () => {
    const whole = `{${HEADER},"data":[{"path":"a","attributes":{"b\\n":[1,{"c":null}],"ifcxparam::mesh":"{\\"points\\":[[0,0,0]]}"}}]}`;
    for (let end = 0; end < whole.length; end++) assert.equal(codeOf(encode(whole.slice(0, end))), undefined);
    for (const text of [']', '}{', ',', ':', '"', '{,', '[1 2', '{"a" "b"}', '{"a":1,"\\', '{1:2}', '\\', '{"\\u00":1}']) {
      assert.equal(codeOf(encode(text)), undefined, text);
    }
  });

  it('compares names as the parser reads them', () => {
    const twice = (a: number[], b: number[]) => codeOf(new Uint8Array([
      ...encode('{"'), ...a, ...encode('":1,"'), ...b, ...encode('":2}'),
    ]));
    // Reject malformed bytes before the decoder can turn both into U+FFFD.
    assert.equal(twice([0xff], [0xfe]), 'fileEncoding');
    // U+FEFF at the start of a name is part of it.
    assert.equal(twice([0xef, 0xbb, 0xbf, 0x61], [0x61]), undefined);
  });

  it('checks file size, then encoding, then member names (ifcx-param#34)', () => {
    const marked = encode('\ufeff{"a":1,"a":2}');
    assert.equal(codeOf(marked, { ...INTAKE_LIMITS, limitFileBytes: { file: 1 } }), 'limitFileBytes');
    assert.equal(codeOf(marked), 'fileEncoding');
    const bytes = encode(`"${'a'.repeat(65534)}😀"`);
    assert.equal(codeOf(bytes), undefined);
    assert.equal(codeOf(bytes.subarray(0, 65537)), 'fileEncoding');
  });

  it('finds a repeated name among many', () => {
    const names = Array.from({ length: 5000 }, (_, i) => `"n${i}":0`);
    assert.equal(codeOf(encode(`{${names.join()}}`)), undefined);
    assert.equal(codeOf(encode(`{${names.join()},"n0":0}`)), 'duplicateMember');
    assert.equal(codeOf(encode(`{${names.join()},"n4999":0}`)), 'duplicateMember');
  });

  // 187 MB: past the names one `Set` can hold.
  it('counts more names than one Set holds', { skip: process.env.IFCX_INTAKE_LARGE !== '1' }, () => {
    const count = 17_000_000;
    const bytes = new Uint8Array(count * 11 + 1);
    const names = (last: number) => {
      for (let i = 0, at = 0; i < count; i++) {
        bytes[at++] = i === 0 ? 0x7b : 0x2c;
        bytes[at++] = 0x22;
        for (let k = 6, n = i === count - 1 ? last : i; k >= 0; k--, n = Math.floor(n / 26)) bytes[at + k] = 0x61 + n % 26;
        at += 7;
        bytes[at++] = 0x22; bytes[at++] = 0x3a;
      }
      bytes[bytes.length - 1] = 0x7d;
      return bytes;
    };
    assert.equal(codeOf(names(count - 1)), undefined);
    assert.equal(codeOf(names(5)), 'duplicateMember');
  });

  it('counts many embedded meshes with few names each', () => {
    const entry = '{"path":"m","attributes":{"ifcxparam::mesh":"{\\"points\\":[[0,0,0]]}"}}';
    const bytes = encode(`{"data":[${Array(50_000).fill(entry).join()}]}`);
    const limitMesh = { node: 1, file: 50_000 };
    assert.equal(codeOf(bytes, { ...INTAKE_LIMITS, limitMesh }), undefined);
    assert.equal(codeOf(bytes, { ...INTAKE_LIMITS, limitMesh: { ...limitMesh, file: 49_999 } }), 'limitMesh');
  });

  it('reads a shared buffer', () => {
    const text = encode('{"a":1,"a":2}');
    const shared = new Uint8Array(new SharedArrayBuffer(text.length));
    shared.set(text);
    assert.equal(codeOf(shared), 'duplicateMember');
  });
});

const PARAM = '{"path":"p","attributes":{"ifcxparam::row":"A"}}';
// The same attribute, its name written with an escape.
const ESCAPED = PARAM.replace('ifcxparam:', 'ifcxparam\\u003a');
const TWICE = '{"path":"b","path":"a","attributes":{"x":1}}';
const fileOf = (...entries: string[]) => encode(`{${HEADER},"data":[${entries.join()}]}`).buffer as ArrayBuffer;
const mesh = (points: number) => '{"path":"m","attributes":{"usd::usdgeom::mesh":{"faceVertexIndices":[0,1,2],"points":['
  + '[0,0,0],[1,0,0],[0,1,0]' + ',[0,0,1]'.repeat(points - 3) + ']}}}';
const refused = (code: string, label: string) => (error: unknown) => {
  assert.ok(error instanceof IfcxIntakeError, String(error));
  assert.equal(error.code, code);
  assert.equal(error.message, `Invalid ${label}: ${error.reason} (${code})`);
  return true;
};

describe('which files are checked', () => {
  const DEEP = `{"path":"d","attributes":{"x":${'['.repeat(80)}${']'.repeat(80)}}}`;
  const plain = fileOf('{"path":"a"}');

  it('leaves a file without ifcx-param data as it was', async () => {
    // One point more than `limitMesh` allows.
    await parseIfcx(fileOf(mesh(INTAKE_LIMITS.limitMesh.node + 1)));
    // The last member of a name counts, as `JSON.parse` has it.
    const paths = async (files: ArrayBuffer[]) => {
      const result = await parseFederatedIfcx(files.map((buffer, i) => ({ buffer, name: `${i}` })));
      return [...result.pathToLayers.keys()].sort();
    };
    assert.deepEqual(await paths([fileOf(TWICE)]), ['a']);
    assert.deepEqual(await paths([fileOf('{"path":"c"}'), fileOf(TWICE)]), ['a', 'c']);
    await parseIfcx(fileOf(TWICE, DEEP));
    // Another namespace, and a prefix that is cut short.
    await parseIfcx(fileOf(TWICE, '{"path":"c","attributes":{"ifcxparam:row":1,"ifcxparams::row":1}}'));
  });

  it('checks a file with ifcx-param data', async () => {
    await parseIfcx(fileOf(PARAM));
    for (const param of [PARAM, ESCAPED]) {
      for (const [entry, code] of [[TWICE, 'duplicateMember'], [DEEP, 'limitStructure']]) {
        for (const data of [[param, entry], [entry, param]]) {
          await assert.rejects(parseIfcx(fileOf(...data)), refused(code, 'IFCX file'));
        }
      }
      await assert.rejects(parseIfcx(fileOf(param, mesh(INTAKE_LIMITS.limitMesh.node + 1))), refused('limitMesh', 'IFCX file'));
    }
  });

  it('keeps property integers exact through intake and federation (#14585, ifcx-param#34)', async () => {
    const digits = '1234567890123456789';
    const wall = `{"path":"wall","attributes":{"bsi::ifc::class":{"code":"IfcWall","uri":"u"},"bsi::ifc::prop::Tag":${digits}}}`;
    const buffer = fileOf(wall, PARAM);
    const result = await parseFederatedIfcx([{ buffer, name: 'exact' }]);
    const attributes = result.layerStack.getLayers()[0].file.data[0].attributes;
    assert.deepEqual(attributes?.['bsi::ifc::prop::Tag'], { type: 'IfcInteger', value: digits });
  });

  it('retains a literal prefix outside attribute names for later overlays (ifcx-param#34)', async () => {
    const buffer = fileOf('{"path":"note","attributes":{"example::text":"ifcxparam::"}}');
    const base = await parseFederatedIfcx([{ buffer, name: 'marked' }]);
    await assert.rejects(addIfcxOverlay(base, fileOf(TWICE), 'over'), refused('duplicateMember', 'IFCX overlay "over"'));
  });

  it('checks raw bytes of a plain layer when a parametric overlay arrives (ifcx-param#34)', async () => {
    const buffer = encode(`\ufeff{${HEADER},"data":[]}`).buffer;
    const base = await parseFederatedIfcx([{ buffer, name: 'plain' }]);
    await assert.rejects(addIfcxOverlay(base, fileOf(PARAM), 'over'), refused('fileEncoding', 'IFCX file "plain"'));
    assert.equal(base.layerStack.getLayers().length, 1);
  });

  it('checks every file of a stack in which one has ifcx-param data', async () => {
    const two = { buffer: fileOf(TWICE), name: 'two' };
    for (const param of [PARAM, ESCAPED]) {
      const one = { buffer: fileOf(param), name: 'one' };
      for (const files of [[one, two], [two, one]]) {
        await assert.rejects(parseFederatedIfcx(files), refused('duplicateMember', 'IFCX file "two"'));
      }
    }
  });

  it('checks an overlay with the layers below it', async () => {
    const twice = fileOf(TWICE);
    for (const param of [PARAM, ESCAPED]) {
      const onParam = await parseFederatedIfcx([{ buffer: fileOf(param), name: 'one' }]);
      await assert.rejects(addIfcxOverlay(onParam, twice, 'over'), refused('duplicateMember', 'IFCX overlay "over"'));
      assert.equal(onParam.layerStack.getLayers().length, 1);

      const onPlain = await parseFederatedIfcx([{ buffer: plain, name: 'one' }]);
      await assert.rejects(addIfcxOverlay(onPlain, fileOf(param, TWICE), 'over'), refused('duplicateMember', 'IFCX overlay "over"'));
      const over = await addIfcxOverlay(onPlain, twice, 'over');
      await assert.rejects(addIfcxOverlay(over, fileOf(param), 'third'), refused('duplicateMember', 'IFCX file "over"'));
      assert.equal(over.layerStack.getLayers().length, 2);
    }
  });

  it('finds the data wherever it stands in the bytes', () => {
    const read = (content: Uint8Array | string) => () => readIfcxStack([{ content, label: 'it' }], () => ({}));
    for (let before = 0; before < 24; before++) {
      const text = `${' '.repeat(before)}{"a":1,"a":2,"b":"iifcxparam::"}`;
      assert.throws(read(text), refused('duplicateMember', 'it'));
      assert.throws(read(encode(text)), refused('duplicateMember', 'it'));
      assert.doesNotThrow(read(encode(text.replace('param::', 'param:'))));
    }
    assert.throws(read(encode('{"a":1,"a":"ifcxparam::')), refused('duplicateMember', 'it'));
  });

  it('leaves the messages of the other errors', async () => {
    await assert.rejects(parseIfcx(encode('{').buffer), /^Error: Invalid IFCX file: JSON parse error - SyntaxError: /);
    await assert.rejects(parseIfcx(encode(`{"a":${PARAM}}`).buffer), /^Error: Invalid IFCX file: missing or invalid header\.ifcxVersion$/);
  });
});
