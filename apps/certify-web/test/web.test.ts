/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { quote } from '../src/certify/result.js';
import type { Scoreboard } from '../src/pages/scoreboard.js';
import { spanView } from '../src/span.js';

const file = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)));
const json = (path: string): unknown => JSON.parse(file(path).toString('utf8'));
const HEX = /^[0-9a-f]{64}$/;

describe('spanView', () => {
  const text = 'line one\nline two\nä #3=IFCWALL();\nline four\nline five\nline six';
  const source = Buffer.from(text, 'latin1');
  const at = text.indexOf('IFCWALL');

  it('marks exactly the bytes and names the line and column', () => {
    expect(spanView(source, at, at + 7, 1)).toEqual({
      before: 'line two\nä #3=', marked: 'IFCWALL', after: '();\nline four', line: 3, column: 6, cutBefore: false, cutAfter: false,
    });
  });
  it('cuts a very long line on both sides and says so', () => {
    const view = spanView(Buffer.from('a'.repeat(5000)), 2500, 2501, 1, 10)!;
    expect(view).toMatchObject({ before: 'a'.repeat(10), marked: 'a', after: 'a'.repeat(10), cutBefore: true, cutAfter: true });
  });
  it('handles both ends of the file and refuses a range outside it', () => {
    expect(spanView(source, 0, source.length)).toMatchObject({ before: '', after: '', line: 1, column: 1 });
    expect(spanView(source, source.length, source.length)).toMatchObject({ marked: '', line: 6 });
    expect(spanView(source, 5, source.length + 1)).toBeUndefined();
    expect(spanView(source, 5, 4)).toBeUndefined();
  });
});

it('quotes any file name as one shell argument', () => {
  for (const name of ['model.ifc', "it's $(id) `id` \"x\".ifc", '$HOME\\']) {
    expect(execFileSync('sh', ['-c', `printf %s ${quote(name)}`]).toString()).toBe(name);
  }
});

/** A replacement of the data file has to keep these promises, or the page shows something wrong. */
describe('scoreboard-data.json', () => {
  const data = json('public/scoreboard-data.json') as Scoreboard;

  it('has totals that follow from its files', () => {
    const sum = (key: 'bytes' | 'records') => data.models.reduce((total, model) => total + model[key], 0);
    expect(data.format).toBe('ifc-certify-scoreboard/v1');
    expect(data.totals).toEqual({ models: data.models.length, bytes: sum('bytes'), records: sum('records'), sameRecords: data.models.filter(model => model.sameRecords).length });
    for (const model of data.models) expect(model).toMatchObject({ sha256: expect.stringMatching(HEX), checks: { 'ifc-parse': {}, typecli: {} } });
  });
  it('has speeds that follow from the files every tool accepts', () => {
    const shared = data.models.filter(model => data.speed.tools.every(tool => model.checks[tool.id]?.outcome === 'accepted'));
    expect([shared.length, shared.reduce((total, model) => total + model.bytes, 0)]).toEqual([data.speed.models, data.speed.bytes]);
    for (const { ms, megabytesPerSecond } of data.speed.tools) expect(Math.abs(data.speed.bytes / ms / 1000 - megabytesPerSecond)).toBeLessThan(1);
  });
  it('has breakdowns that add up, and the schema erratum', () => {
    for (const { breakdown, matched } of data.references) expect(breakdown.reduce((total, row) => total + row.count, 0)).toBe(matched);
    expect(data.cases.map(({ rule }) => rule)).toContain('IfcTransformer.CorrectTypeAssigned');
  });
});

it('trust-data.json has the format the page reads and no added axiom', () => {
  expect(json('public/trust-data.json')).toMatchObject({ format: 'ifc-certify-trust/v1', axioms: { declaring: 0 } });
});

it('answers every page address with the app and keeps the keys on this origin', () => {
  const { rewrites } = json('vercel.json') as { rewrites: Array<{ source: string; destination: string }> };
  expect(rewrites.some(({ source }) => source === '/.well-known/ifc-certify-keys.json')).toBe(true);
  const spaSources = rewrites.filter(({ destination }) => destination === '/index.html').map(({ source }) => source);
  expect(spaSources).toEqual(['/verify', '/scoreboard', '/trust']);
});
