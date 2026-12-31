/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The PAGE directive `\S\` of ISO 10303-21 takes the next character as its
 * operand, and that character may be an apostrophe: `'\S\''` is one literal
 * reading "§" (#7589). Every scanner of this package must end a string where
 * `stepStringLiteralEnd` of `@ifc-lite/encoding` does.
 */

import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { fileSchemaIdentifier, loadSchema, validateStepText } from '../src/index.js';
import { compareWithJsValidator, validateWithRattle, type DockerSpawnFn } from '../src/rattle/index.js';
import { placementFindings } from '../src/rattle/placements.js';
import { SourceIndex, type RattleFinding } from '../src/rattle/source-index.js';
import { headerBoundaryReached, readStepRecord, splitStepRecords, StepRecordError } from '../src/runtime/step-reader.js';
import { Ref } from '../src/runtime/values.js';

const HEADER = String.raw`ISO-10303-21;HEADER;FILE_DESCRIPTION(('\S\''),'2;1');`
  + "FILE_NAME('a','b',('c'),('d'),'e','f','g');FILE_SCHEMA(('IFC4'));ENDSEC;";
const file = (body: string) => `${HEADER}DATA;${body}ENDSEC;END-ISO-10303-21;`;
const POINTS = '#10=IFCCARTESIANPOINT((0.,1.));#11=IFCCARTESIANPOINT((1.,0.));';
const MATERIAL = String.raw`#9=IFCMATERIAL('\S\'',#5,$);`;

/** The rows `ifc-parse` lists for `source`, which holds one record per statement. */
function rowsOf(source: string) {
  return [...source.matchAll(/#(\d+)=([A-Z]+)\(.*?\);/g)].map(match => {
    const start = match.index, keyword = start + match[1].length + 2;
    return { id: Number(match[1]), keyword: { start: keyword, end: keyword + match[2].length }, record: { start, end: start + match[0].length } };
  });
}

const LITERALS: Array<[literal: string, value: string]> = [
  [String.raw`'\S\''`, '§'],
  [String.raw`'Para \S\' 5; (a),#5'`, 'Para § 5; (a),#5'],
  [String.raw`'\S\d'`, 'ä'],
  [String.raw`'\S\'\S\''`, '§§'],
  [String.raw`'\S\''''`, "§'"],
  [String.raw`'''\S\''`, "'§"],
  [String.raw`'a\\'`, 'a\\'],
  [String.raw`'\\\S\''`, '\\§'],
  ["'it''s; fine'", "it's; fine"],
  ["''", ''],
];

describe('STEP strings holding a PAGE directive', () => {
  it.each(LITERALS)('reads %s and the records after it', (literal, value) => {
    const record = `#9=IFCMATERIAL(${literal},#5,$);`;
    expect(readStepRecord(record).attributes).toEqual([value, new Ref(5), undefined]);
    const text = `DATA;${record}${POINTS}ENDSEC;`;
    const expected = [[9, record], [10, '#10=IFCCARTESIANPOINT((0.,1.));'], [11, '#11=IFCCARTESIANPOINT((1.,0.));']];
    const split = (source: string | string[]) => [...splitStepRecords(source)].map(r => [r.id, r.text]);
    expect(split(text)).toEqual(expected);
    // A model is read in chunks, and a boundary may fall inside the directive.
    expect(split([...text])).toEqual(expected);
    for (let cut = 1; cut < text.length; cut++) expect(split([text.slice(0, cut), text.slice(cut)])).toEqual(expected);
  });

  it('still reports a string that never closes', async () => {
    for (const literal of [String.raw`'\S\'`, "'open", "'it''", String.raw`'\S\'''`]) {
      const record = `#9=IFCMATERIAL(${literal}`;
      expect(() => readStepRecord(record)).toThrow(StepRecordError);
      expect([...splitStepRecords(`DATA;#8=IFCPERSON();${record}`)].map(r => r.id)).toEqual([8, 9]);
      const report = await validateStepText(`${HEADER}DATA;${record}`);
      expect(report.valid).toBe(false);
      expect(report.findings.filter(f => f.rule === 'record-syntax').map(f => f.message).join()).toContain('unterminated string');
    }
  });

  it('gives a binary literal no directives', () => {
    const text = String.raw`DATA;#9=IFCX("\S\");#10=IFCY();ENDSEC;`;
    expect([...splitStepRecords(text)].map(r => r.id)).toEqual([9, 10]);
  });
});

describe('a header holding a PAGE directive', () => {
  it('ends where the section ends and names its schema', async () => {
    expect(headerBoundaryReached(HEADER)).toBe(true);
    expect(fileSchemaIdentifier(HEADER)).toBe('IFC4');
    const report = await validateStepText(file(POINTS));
    expect(report).toMatchObject({ schema: 'IFC4_ADD2_TC1', schemaIdentifiers: ['IFC4'], valid: true, findings: [] });
    expect(report.stats.instances).toBe(2);
  });

  it('reaches the verified programs', async () => {
    const spawn: DockerSpawnFn = () => { throw new Error('stand-in program started'); };
    await expect(validateWithRattle(file(POINTS), { dockerImage: 'stand-in', dockerTransport: { spawn } })).rejects.toThrow('stand-in program started');
  });
});

describe('the verified adapter on a record holding a PAGE directive', () => {
  it('names the dangling reference and compares every record', async () => {
    const source = file(MATERIAL + POINTS);
    const parse = rowsOf(source).map(r => `R ${r.id} ${r.keyword.start} ${r.keyword.end} ${r.record.start} ${r.record.end}\n`).join('');
    // ifc-check answers 3 for a dangling reference, and ifc-certify then refuses the file.
    const answers: Record<string, [status: number, stdout: string]> = { 'ifc-parse': [0, parse], 'ifc-check': [3, ''], 'ifc-certify': [2, ''] };
    const spawn: DockerSpawnFn = (_command, args) => {
      const [status, output] = answers[args.at(-1)?.split('/').at(-1) ?? ''];
      const child = new EventEmitter() as ChildProcess;
      const stdin = new PassThrough(), stdout = new PassThrough();
      Object.assign(child, { stdin, stdout, stderr: new PassThrough() });
      stdin.resume().on('end', () => {
        stdout.on('end', () => child.emit('close', status, null)).end(output);
      });
      return child;
    };
    const comparison = await compareWithJsValidator(source, { dockerImage: 'stand-in', dockerTransport: { spawn } });
    expect(comparison.rattle.findings).toMatchObject([
      { rule: 'reference-integrity', instance: 9, message: '#9 refers to #5, which the file does not define' },
    ]);
    expect(comparison.js.stats.instances).toBe(3);
    expect(comparison.js.findings.map(f => [f.rule, f.instance])).toEqual([['invalid-type', 9]]);
  });

  it('names the wrong attribute of a refused placement', async () => {
    const source = String.raw`#9=IFCLOCALPLACEMENT('\S\'',#10);` + POINTS;
    const index = new SourceIndex(Buffer.from(source), rowsOf(source), await loadSchema('IFC4'));
    const findings: RattleFinding[] = [];
    placementFindings(index, Buffer.from('E 9 5\n'), findings, []);
    expect(findings).toMatchObject([{ rule: 'invalid-type', instance: 9, attribute: 'IfcLocalPlacement.RelativePlacement' }]);
  });
});
