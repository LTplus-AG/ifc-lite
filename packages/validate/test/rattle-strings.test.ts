/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { checkHeaderStrings as check, foreignByte, openControl, openDirect, scanHeader, stringFault, stringResult } from '../src/rattle/strings.js';

const latin1 = (text: string) => Buffer.from(text, 'utf8').toString('latin1');
const checkHeaderStrings = (text: string) => check(text, scanHeader(text));
const implementationLevel = (text: string) => scanHeader(text).level;
const header = (name: string, rest = '', level = '2;1') => `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('x'),'${level}');\nFILE_NAME(${name},'',(''),(''),'','','');\n${rest}ENDSEC;\nDATA;\n#1=A('a\\b');`;

describe('stringFault', () => {
  it.each([
    '', "it''s", 'C:\\\\models\\\\a.ifc', '\\X\\E9', '\\X2\\00E9\\X0\\', '\\X2\\00E900FC\\X0\\ b', '\\X4\\0001F600\\X0\\', '\\X4\\0010FFFF\\X0\\',
    '\\S\\i', '\\PB\\\\S\\1', '\\PI\\', '\\N\\', '\\F\\', '~ !#%&()*+,-./:;<=>?@[]^_`{|}',
  ])('accepts %j', text => {
    expect(stringFault(text)).toBeUndefined();
  });

  it.each([
    'a\\b', '\\Q\\', '\\', '\\X\\e9', '\\X\\E', '\\X2\\00E9', '\\X2\\\\X0\\', '\\X2\\00e9\\X0\\', '\\X2\\0E9\\X0\\', '\\X2\\D83DDE00\\X0\\',
    '\\X4\\0000D800\\X0\\', '\\X4\\00110000\\X0\\', '\\X4\\00E9\\X0\\', '\\X0\\', '\\PJ\\', '\\Pa\\', '\\S\\', '\\T\\', '\\n\\',
  ])('finds the malformed escape in %j', text => {
    expect(stringFault(text)).toBe('escape');
  });

  it('reads very long texts', () => {
    // One pattern for the whole text throws a RangeError here.
    expect(stringFault(`\\X4\\${'0001F600'.repeat(1_500_000)}\\X0\\`)).toBeUndefined();
    expect(stringFault(`\\X4\\${'0001F600'.repeat(1_500_000)}`)).toBe('escape');
    expect(stringFault(`\\X2\\${'00E9'.repeat(12_000_000)}\\X0\\`)).toBeUndefined();
  });

  it('reads \\X2\\ and \\X4\\ as one pattern for the whole text does', () => {
    const BMP = '(?:[0-9A-CEF][0-9A-F]{3}|D[0-7][0-9A-F]{2})';
    const whole = new RegExp(String.raw`^(?:[0-9A-F]|\\X2\\${BMP}+\\X0\\|\\X4\\(?:0000${BMP}|00(?:0[1-9A-F]|10)[0-9A-F]{4})+\\X0\\)*$`);
    const parts = ['\\X2\\', '\\X4\\', '\\X0\\', '0000', '00E9', 'D7FF', 'D800', '0001', '0010', '0011', 'F', '\\X'];
    let good = 0;
    for (let n = 0; n < parts.length ** 5; n += 7) {
      let text = '';
      for (let i = 0, rest = n; i < 5; i++, rest = Math.floor(rest / parts.length)) text += parts[rest % parts.length];
      const fine = whole.test(text);
      if (fine) good++;
      if ((stringFault(text) === undefined) !== fine) expect.fail(text);
    }
    expect(good).toBeGreaterThan(100);
  });

  it('tells UTF-8 from other bytes and from control characters', () => {
    expect(stringFault(latin1('Büro 東'))).toBe('utf-8');
    expect(stringFault('B\xfcro')).toBe('other-encoding');
    expect(stringFault(`${latin1('Büro')} \xfc`)).toBe('other-encoding');
    for (const text of ['a\nb', 'a\tb', '\x7f', '\x00', latin1('\x80'), latin1('é\x85'), latin1('\x9b[31m'), latin1('東\x9f')]) expect(stringFault(text), JSON.stringify(text)).toBe('control');
  });

  it('takes only U+0080 to U+009F in UTF-8 for control characters', () => {
    for (const text of ['\xa0', '¿', 'À', '\u0880', '\u{1F085}']) expect(stringFault(latin1(text)), JSON.stringify(text)).toBe('utf-8');
    for (const text of ['\x85', '\x80 100', '\xc2', '\xfc\xc2\x85']) expect(stringFault(text), JSON.stringify(text)).toBe('other-encoding');
    expect(stringFault('\\X\\85\\X2\\0085\\X0\\')).toBeUndefined();
  });

  it('names the fault that leaves more open when a text has two', () => {
    expect(stringFault(`${latin1('ü')}\\b`)).toBe('escape');
    expect(stringFault(`${latin1('ü')}\n`)).toBe('control');
    expect(stringFault('\n\\b')).toBe('escape');
    expect(stringFault('\n\xfc')).toBe('other-encoding');
    expect(stringFault(`${latin1('\x85')}\t\\b`)).toBe('escape');
  });

  it('reads a directive without the control characters in it', () => {
    for (const text of ['\\X2\\00\nE9\\X0\\', '\\X2\\00E9\r\n\\X0\\', '\\X2\n\\00E9\\X0\\', '\\X4\\0001\tF600\\X0\\', '\\X\\\nE9', '\\S\\\ni', '\\\n\\']) expect(stringFault(text), JSON.stringify(text)).toBe('control');
    // Still wrong without them.
    for (const text of ['\\X2\\00\nE\\X0\\', '\\X2\\00e\n9\\X0\\', '\\X2\\00E9\n', '\\Q\n\\', '\\\n']) expect(stringFault(text), JSON.stringify(text)).toBe('escape');
  });

  it('refuses the positions that a part of ISO 8859 leaves unassigned, as TextDecoder does', () => {
    for (let part = 1; part <= 9; part++) {
      const decoder = new TextDecoder(`iso-8859-${part}`), page = String.fromCharCode(64 + part);
      for (let c = 0x20; c < 0x7f; c++) {
        const assigned = decoder.decode(Uint8Array.of(c + 0x80)) !== '\ufffd';
        expect(stringFault(`\\P${page}\\\\S\\${String.fromCharCode(c)}`), `ISO 8859-${part}, ${c}`).toBe(assigned ? undefined : 'escape');
      }
    }
  });
});

describe('scanHeader', () => {
  const found = (text: string) => scanHeader(text).strings.map(({ start, end, fault, record }) => [text.slice(start, end), fault, record]);

  it('gives the place and the record, and never looks at DATA', () => {
    expect(found(header("'a\\b'"))).toEqual([["'a\\b'", 'escape', 'FILE_NAME']]);
    expect(found(header("'a.ifc'"))).toEqual([]);
  });

  it('finds every text, also in lists and in later records', () => {
    expect(found(header("'a'", "FILE_POPULATION(('x','\\Q\\'),'\\X\\e9');\n"))).toEqual([["'\\Q\\'", 'escape', 'FILE_POPULATION'], ["'\\X\\e9'", 'escape', 'FILE_POPULATION']]);
  });

  it('ends a text where the parser does', () => {
    expect(found(header("'5\\S\\''"))).toEqual([]);
    expect(found(header("'a\\\\'"))).toEqual([]);
    expect(found(header("'ENDSEC; ( \\Q\\ '"))).toEqual([["'ENDSEC; ( \\Q\\ '", 'escape', 'FILE_NAME']]);
  });

  it('reads two backslashes, and two apostrophes, as one sign', () => {
    expect(found(header("'\\\\S\\'"))).toEqual([["'\\\\S\\'", 'escape', 'FILE_NAME']]);
    expect(found(header("'it''s a\\b'"))).toEqual([["'it''s a\\b'", 'escape', 'FILE_NAME']]);
  });

  it('skips comments', () => {
    expect(found(header("/* it's \\b */ 'a' /* ' */"))).toEqual([]);
  });

  it('gives the same end and the same fault for every two units in a row', () => {
    const good = ['a', "''", '\\\\', '\\N\\', '\\F\\', ...[...'ABCDEFGHI'].map(page => `\\P${page}\\`), '\\S\\a', "\\S\\'", '\\S\\\\', '\\X\\E9', '\\X2\\00E9\\X0\\', '\\X4\\0001F600\\X0\\'];
    const bad = ['\\Q\\', '\\X\\e9', '\\X2\\00e9\\X0\\', '\\n', '\\X0\\'];
    let clean = 0;
    for (const first of [...good, ...bad]) for (const second of [...good, ...bad]) {
      // ISO 8859-6 has no character for these two operands, and ISO 8859-8 has none for the second.
      const unassigned = (first === '\\PF\\' && second === "\\S\\'") || (['\\PF\\', '\\PH\\'].includes(first) && second === '\\S\\\\');
      const inner = first + second, fine = good.includes(first) && good.includes(second) && !unassigned;
      expect(stringFault(inner), inner).toBe(fine ? undefined : 'escape');
      if (!fine) continue;
      clean++;
      // A malformed text behind it shows that the reading is in step again.
      const text = header(`'${inner}'`, "FILE_POPULATION('b\\c');\n");
      expect(found(text), inner).toEqual([["'b\\c'", 'escape', 'FILE_POPULATION']]);
      expect(scanHeader(text).stopped, inner).toBeUndefined();
    }
    expect(clean).toBe(good.length ** 2 - 3);
  });

  it('finds a malformed text that ends with an apostrophe as an operand', () => {
    const text = header("'a'", "FILE_POPULATION('x','y',$,$,'a\\b \\PA\\\\S\\'');\n").replace(/DATA;.*/s, '');
    expect(found(text)).toEqual([["'a\\b \\PA\\\\S\\''", 'escape', 'FILE_POPULATION']]);
  });

  it('reads on in linear time, and says when it did not reach the end of the section', () => {
    expect(scanHeader(`HEADER;\nFILE_NAME('${'\\'.repeat(2_000_001)}`)).toEqual({ strings: [], stopped: { at: 18, record: 'FILE_NAME' } });
    expect(scanHeader(`HEADER;\n/*${'* /'.repeat(500_000)}`)).toEqual({ strings: [], stopped: { at: 8, record: 'HEADER' } });
    expect(scanHeader("HEADER;FILE_NAME('a');")).toEqual({ strings: [], stopped: { at: 22, record: 'FILE_NAME' } });
    expect(scanHeader('HEADER;ENDSEC')).toEqual({ strings: [], stopped: { at: 13, record: 'ENDSEC' } });
    expect(scanHeader('')).toEqual({ strings: [], stopped: { at: 0, record: '' } });
  });

  it('takes only ENDSEC itself for the end', () => {
    expect(found("HEADER;!ENDSEC('a');FILE_NAME('a\\b');ENDSEC ;")).toEqual([["'a\\b'", 'escape', 'FILE_NAME']]);
  });
});

describe('checkHeaderStrings', () => {
  it('says nothing about a correct header', () => {
    expect(checkHeaderStrings(header("'B\\X2\\00FC\\X0\\ro.ifc'"))).toEqual({});
  });

  it('only notes characters in UTF-8, and says how to write them', () => {
    expect(checkHeaderStrings(header(latin1("'Büro.ifc'")))).toEqual({
      note: 'At least one text in the file header contains a special character that is written directly in UTF-8, such as "ü" in FILE_NAME. This check does not judge that, and it does not change the result. Other programs may read it differently. To be safe, write the character as `\\X2\\00FC\\X0\\`.',
    });
    expect(checkHeaderStrings(header(latin1("'a😀'"))).note).toMatch(/such as "😀" in .* as `\\X4\\0001F600\\X0\\`\.$/);
    expect(checkHeaderStrings(header(latin1("'東'"), '', '')).note).toContain('such as "東" in FILE_NAME');
  });

  it('says nothing about them at level 4, and still finds the rest', () => {
    for (const level of ['4;1', '4;2', '4;3']) {
      expect(checkHeaderStrings(header(latin1("'Büro.ifc'"), '', level))).toEqual({});
      for (const name of ["'B\xfcro.ifc'", "'a\nb'", "'a\\b'"]) expect(Object.keys(checkHeaderStrings(header(name, '', level)))).toEqual(['open']);
    }
  });

  it('shows a text as it is written, and a control character by its number', () => {
    expect(checkHeaderStrings(header("'a\\b'")).open).toBe("1 string, the first in FILE_NAME at bytes 63 to 68, which holds a malformed escape: 'a\\b'");
    expect(checkHeaderStrings(header("'a\n\x1b[31mb'")).open).toMatch(/holds a control character: 'a<0A><1B>\[31mb'$/);
  });

  it('shows what nobody can see by its number', () => {
    const shown = (text: string) => checkHeaderStrings(header(latin1(`'${text}\\b'`))).open!.split('escape: ')[1];
    expect(shown('a\u202eb\ufeff\u200d\u00a0c')).toBe("'a<U+202E>b<U+FEFF><U+200D><U+00A0>c\\b'");
    // An accent behind its letter is fine, one that would sit on the apostrophe is not.
    expect(shown('\u0301e\u0301 東 é')).toBe("'<U+0301>e\u0301 東 é\\b'");
    for (const [sign, number, escape] of [['\u202e', 'U+202E', '\\X2\\202E\\X0\\'], ['\ufeff', 'U+FEFF', '\\X2\\FEFF\\X0\\'], ['\u0301', 'U+0301', '\\X2\\0301\\X0\\'], ['\u3164', 'U+3164', '\\X2\\3164\\X0\\'], ['\u{e0001}', 'U+E0001', '\\X4\\000E0001\\X0\\'], ['\u{10ffff}', 'U+10FFFF', '\\X4\\0010FFFF\\X0\\']]) {
      for (const said of [checkHeaderStrings(header(latin1(`'a${sign}'`))).note!, openDirect(latin1(`'a${sign}'`), '#1')]) {
        expect(said).toContain(`such as "${number}" in`);
        expect(said).toContain(`\`${escape}\``);
        expect(said).not.toContain(sign);
      }
    }
  });

  it('names only the known records of a header', () => {
    const long = 'A'.repeat(20_000);
    expect(checkHeaderStrings(header("'a'", latin1(`${long}('ä');\n`))).note).toContain('such as "ä" in a header record. ');
    expect(checkHeaderStrings(header("'a'", `${long}('a\\b');\n`)).open).toMatch(/^1 string, the first in a header record at bytes \d+ to \d+, which/);
    expect(checkHeaderStrings(`HEADER;${long}('a`).open).toMatch(/stopped in a header record at byte \d+$/);
    for (const name of ['FILE_DESCRIPTION', 'file_name', 'FILE_SCHEMA']) expect(checkHeaderStrings(`HEADER;${name}('a\\b');ENDSEC;`).open).toContain(`in ${name.toUpperCase()} at`);
  });

  it('finds the character at the end of a long text', () => {
    expect(checkHeaderStrings(header(latin1(`'${'a'.repeat(5000)}ü'`))).note).toContain('such as "ü" in FILE_NAME');
  });

  it('leaves a header open whose end it does not find, also beside another fault', () => {
    expect(checkHeaderStrings("HEADER;FILE_NAME('a);ENDSEC;")).toEqual({ open: 'the end of the section was not found, so not every string was read. The reading stopped in FILE_NAME at byte 17' });
    expect(checkHeaderStrings("HEADER;FILE_NAME('a\\b','a);ENDSEC;").open).toMatch(/^1 string, .*: 'a\\b'\. Also, the end of the section was not found/);
    expect(checkHeaderStrings('').open).toMatch(/stopped at byte 0$/);
  });

  it('never prints U+0080 to U+009F, and gives no hint for them', () => {
    for (const level of ['2;1', '4;1']) {
      expect(checkHeaderStrings(header(latin1("'aé\x85b\x9b[31m'"), '', level))).toEqual({ open: "1 string, the first in FILE_NAME at bytes 63 to 77, which holds a control character: 'aé<85>b<9B>[31m'" });
    }
    expect(checkHeaderStrings(header("'\x85\xfc'")).open).toMatch(/neither ASCII nor UTF-8: '<85>ü'$/);
  });

  it.each([["'B\xfcro.ifc'", 'neither ASCII nor UTF-8'], ["'a\nb'", 'control character'], ["'a\\b'", 'malformed escape']])('leaves %j open', (name, reason) => {
    const { open, note } = checkHeaderStrings(header(name));
    expect(open).toContain(reason);
    expect(open).not.toContain('\n');
    expect(note).toBeUndefined();
  });

  it('keeps both apart in one file', () => {
    const { open, note } = checkHeaderStrings(header(latin1("'Büro.ifc'"), "FILE_POPULATION('a\\b','','');\n"));
    expect(open).toMatch(/^1 string, the first in a header record at/);
    expect(note).toContain('such as "ü" in FILE_NAME');
  });
});

describe('implementationLevel', () => {
  it('reads the second value of FILE_DESCRIPTION, not one of its list', () => {
    expect(implementationLevel(header("'a'", '', '4;1'))).toBe('4;1');
    expect(implementationLevel("ISO-10303-21;HEADER;/* '1;1' */file_description ( ( '4;1' , '3;1' ) , ' 2;1 ' );ENDSEC;")).toBe('2;1');
    expect(implementationLevel("HEADER;FILE_DESCRIPTION(('Art. \\PA\\\\S\\''),'4;1');ENDSEC;")).toBe('4;1');
    expect(implementationLevel("HEADER;FILE_DESCRIPTION((),'4;1');ENDSEC;")).toBe('4;1');
  });

  it.each([
    "('4;1'),$", "'4;1','2;1'", "'4;1'", "('x'),$,'4;1'", "('x'),'4;1','4;1'", "('x'),'4;1',$", "('x'),('4;1')", "('x'),A('4;1')", "$,'4;1'", "('x'),'\t4;1'", "('x'),'\xa04;1'", "('x'),'4;1\n'",
    "('x'),'4;1');FILE_DESCRIPTION(('x'),'2;1'", "('x'),'2;1');FILE_DESCRIPTION(('x'),'4;1'", "('x'),'4;1');FILE_DESCRIPTION(('x'),'4;1'",
  ])('takes no level from FILE_DESCRIPTION(%j)', values => {
    expect(implementationLevel(`HEADER;FILE_DESCRIPTION(${values});ENDSEC;`)).toBeUndefined();
  });

  it('takes no level from another record, or when it did not read the whole header', () => {
    for (const text of ["HEADER;FILE_NAME(('x'),'4;1');ENDSEC;", "HEADER;FILE_DESCRIPTION(('x'),'4;1');", '']) expect(implementationLevel(text)).toBeUndefined();
  });
});

describe('openDirect', () => {
  it.each([["'Büro'", 'ü', '\\X2\\00FC\\X0\\'], ["'a 東 é'", '東', '\\X2\\6771\\X0\\'], ["'\u{1f600}'", '\u{1f600}', '\\X4\\0001F600\\X0\\']])('names the first character of %j and its escape, which the check accepts', (text, sign, escape) => {
    const said = openDirect(latin1(text), '#4294967295');
    expect(said).toBe(`At least one text in this file contains a special character that is written directly in UTF-8, such as "${sign}" in #4294967295. This check does not judge that yet, so the file was not fully checked. That says nothing about its quality. Write the character as \`${escape}\`, and check the file again.`);
    expect(stringFault(escape)).toBeUndefined();
    // A receipt cuts longer ones, together with the label.
    expect(`STEP strings: ${said}`.length).toBeLessThan(400);
  });
});

describe('openControl', () => {
  it('fits on a receipt', () => {
    expect(openControl('#1')).toBe('At least one text in this file contains a line break, a tab or another control character, the first in #1. This check does not judge that yet, so the file was not fully checked. That says nothing about its quality. Remove the character, and check the file again.');
    expect(`STEP strings: ${openControl('#4294967295')}`.length).toBeLessThan(400);
  });
});

describe('foreignByte', () => {
  it('names the byte, its place in the file and what it probably stands for', () => {
    const said = foreignByte("'T\xfcr'", '#1', 160);
    expect(said).toBe('The text in #1 contains the byte FC (at byte 162 of the file), which is neither ASCII nor UTF-8. Different programs can read it as different characters, so the receiver may see wrong text. If it stands for "ü", write `\\X2\\00FC\\X0\\` instead. A new export from the program that wrote the file may also solve this.');
    expect(foreignByte("'\xfc'", '#4294967295', 52_428_800).length).toBeLessThan(400);
  });

  it.each([
    ["'\x80 5'", 1, 'stands for "€", write `\\X2\\20AC\\X0\\`'], ["'\xa0'", 1, 'stands for "U+00A0", write `\\X2\\00A0\\X0\\`'],
    [`'${latin1('é東\u{1f600}\ufffd')}\xfc'`, 13, 'stands for "ü"'], ["'\xc3'", 1, 'stands for "Ã"'], ["'\xe6\x9d'", 1, 'stands for "æ"'],
  ])('finds the first one in %j', (text, at, hint) => {
    expect(foreignByte(text, '#1', 100)).toContain(`(at byte ${100 + at} of the file)`);
    expect(foreignByte(text, '#1', 100)).toContain(hint);
  });

  it('gives no hint for a byte that stands for nothing', () => {
    expect(foreignByte("'\x81'", '#1', 0)).not.toContain('stands for');
  });

  it('takes time in line with the length', () => {
    const began = performance.now();
    foreignByte(`'${latin1('é\ufffd').repeat(2_000_000)}\xfc'`, '#1', 0);
    expect(performance.now() - began).toBeLessThan(5000);
  });
});

/** The decided rule. Whoever changes `stringResult` changes this table too. */
describe('stringResult', () => {
  it.each<[string | undefined, string, string]>([
    ['2;1', 'open', 'note'], ['3;1', 'open', 'note'], ['4;1', 'open', 'allowed'], ['4;2', 'open', 'allowed'], ['4;3', 'open', 'allowed'],
    // A missing or unknown level counts as 2;1. In DATA the level makes no difference.
    [undefined, 'open', 'note'], ['', 'open', 'note'], ['4;4', 'open', 'note'], ['14;1', 'open', 'note'], ['5;1', 'open', 'note'],
  ])('level %s: UTF-8 in DATA is %s, in HEADER %s', (level, data, head) => {
    expect([stringResult('utf-8', 'DATA', level), stringResult('utf-8', 'HEADER', level)]).toEqual([data, head]);
    for (const fault of ['other-encoding', 'escape'] as const) expect([stringResult(fault, 'DATA', level), stringResult(fault, 'HEADER', level)]).toEqual(['finding', 'open']);
    expect([stringResult('control', 'DATA', level), stringResult('control', 'HEADER', level)]).toEqual(['open', 'open']);
  });
});
