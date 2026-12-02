/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `mutate --set Name=Zürich` wrote the raw UTF-8 bytes of `ü` into a STEP
 * string. A STEP file is ASCII, and a reader that honours that (IfcOpenShell,
 * most CAD importers) reads the two bytes as two Latin-1 characters. The
 * property-set path already wrote `\X2\00FC\X0\`; the attribute path doubled
 * `\` and `'` itself and stopped there.
 *
 * Two oracles: our own parser, and the file's bytes, because a writer and a
 * reader that agree with each other can both be wrong about the format.
 */

import { describe, it, expect } from 'vitest';
import { decodeStepStringLiteral } from '@ifc-lite/encoding';
import { applyAttributeMutations } from './mutate-step-record.js';
import { splitTopLevelStepArgs } from './step-args.js';

const CONTENT = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#41=IFCWALLSTANDARDCASE('0000000000000000000041',$,'Original',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;

const OBJECT_TYPE_ENTITIES: ReadonlySet<string> = new Set(['IFCWALLSTANDARDCASE']);

/** Mutate #41's Name and return the record's argument list plus the raw bytes. */
function setName(value: string) {
  const { content, applied } = applyAttributeMutations(
    CONTENT,
    [{ entity: { ref: { expressId: 41 } }, propName: 'Name', value }],
    OBJECT_TYPE_ENTITIES,
  );
  const start = content.indexOf('#41=');
  const record = content.slice(start, content.indexOf(';\nENDSEC', start));
  const args = splitTopLevelStepArgs(record.slice(record.indexOf('(') + 1, record.lastIndexOf(')')))!;
  return { applied, record, nameToken: args[2], bytes: new TextEncoder().encode(content) };
}

/** The decoded Name, read back through our own parser's string decoder. */
function readBack(value: string): string {
  const { nameToken } = setName(value);
  expect(nameToken.startsWith("'") && nameToken.endsWith("'")).toBe(true);
  return decodeStepStringLiteral(nameToken.slice(1, -1));
}

describe('mutate attribute values are written as ASCII STEP', () => {
  it('writes ü as \\X2\\00FC\\X0\\', () => {
    expect(setName('Zürich').nameToken).toBe("'Z\\X2\\00FC\\X0\\rich'");
  });

  it('writes an emoji (outside the BMP) as \\X4\\', () => {
    expect(setName('a😀b').nameToken).toBe("'a\\X4\\0001F600\\X0\\b'");
  });

  it('writes CJK as \\X2\\', () => {
    expect(setName('壁').nameToken).toBe("'\\X2\\58C1\\X0\\'");
  });

  it('doubles a backslash and an apostrophe', () => {
    expect(setName("a\\b'c").nameToken).toBe("'a\\\\b''c'");
  });

  it('writes a newline and a control character as directives, never raw', () => {
    expect(setName('a\nb\tc').nameToken).toBe("'a\\X2\\000A\\X0\\b\\X2\\0009\\X0\\c'");
  });

  it('keeps text that merely LOOKS like a directive literal', () => {
    const literal = '\\X2\\00FC\\X0\\';
    expect(setName(literal).nameToken).toBe("'\\\\X2\\\\00FC\\\\X0\\\\'");
    expect(readBack(literal)).toBe(literal);
  });

  it('writes the empty string as an empty literal', () => {
    expect(setName('').nameToken).toBe("''");
  });

  it.each(['Zürich', 'a😀b', '壁', "a\\b'c", 'a\nb\r\tc', '\\X2\\00FC\\X0\\', '', 'plain'])(
    'round-trips %j through our own decoder',
    (value) => {
      expect(readBack(value)).toBe(value);
    },
  );

  it('keeps every byte of the written file inside 0x20..0x7E (plus newline)', () => {
    const { bytes, applied } = setName('Zürich 😀 壁 \\ \' \n\u0001');
    expect(applied).toBe(1);
    for (const b of bytes) expect(b === 0x0a || (b >= 0x20 && b <= 0x7e)).toBe(true);
  });
});
