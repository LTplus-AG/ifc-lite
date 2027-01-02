/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { parseExpressRules } from '../src/express/declaration-parser.js';
import { ExpressSyntaxError, tokenize } from '../src/express/lexer.js';

describe('EXPRESS token boundaries (#15259)', () => {
  it.each([8, 64, 512])('bounds prefix checks for %i attribute declarations', count => {
    const source = Array.from({ length: count }, (_, i) => 'Field' + i + ' : REAL;').join('\n');
    // Instrument only this input, so other calls in the test runner cannot affect the count.
    let probes = 0;
    const input = new class extends String {
      override startsWith(search: string, position?: number): boolean {
        probes++;
        return super.startsWith(search, position);
      }
    }(source);
    const tokens = tokenize(input as string);
    expect(tokens).toHaveLength(count * 4 + 1);
    expect(tokens.filter(t => t.kind === 'op').map(t => t.text)).toEqual(Array.from({ length: count }, () => [':', ';']).flat());
    expect(probes).toBeLessThanOrEqual(count * 4);
  });

  it('prefers complete compound operators and keeps shorter matches at end of input', () => {
    const ops = [':=:', ':<>:', ':=', '<*', '<=', '>=', '<>', '||', '**',
      '+', '-', '*', '/', '=', '<', '>', '(', ')', '[', ']', '{', '}', ',', ';', ':', '.', '\\', '|', '?'];
    const source = ops.join(' ');
    const tokens = tokenize(source);
    expect(tokens.slice(0, -1).map(t => t.text)).toEqual(ops);
    for (const t of tokens.slice(0, -1)) {
      expect(t.kind).toBe('op');
      expect(source.slice(t.start, t.end)).toBe(t.text);
    }
    expect(tokenize(':<>').map(t => t.text)).toEqual([':', '<>', '']);
    expect(tokenize(':=').map(t => t.text)).toEqual([':=', '']);
    expect(() => tokenize('@')).toThrow(ExpressSyntaxError);
  });

  it.each(['\r', '\r\n', '\n'])('ends a trailing remark at %j without consuming the next declaration', eol => {
    const source = ['SCHEMA Example; -- note', '(* nested (* remark *) *) ENTITY Door;', 'END_ENTITY;', 'END_SCHEMA;'].join(eol);
    expect(parseExpressRules(source).entities.map(e => e.name)).toEqual(['Door']);
    expect(tokenize(source).find(t => t.text === 'Door')?.start).toBe(source.indexOf('Door'));
    expect(() => parseExpressRules(source.replace('Door', '@'))).toThrow("unexpected character '@'");
    expect(() => parseExpressRules(source.replace('Door', ';'))).toThrow('at line 2');
  });
});
