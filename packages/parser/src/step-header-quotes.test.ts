/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { scanIfcEntities } from './entity-scanner.js';
import { MAX_EXPRESS_ID } from './express-id.js';
import { WORKER_CODE } from './scan-worker-source.js';
import type { ScannedEntityRef } from './scan-entities-balanced.js';
import { inspectStepEnvelope } from './step-envelope.js';
import { StepTokenizer } from './tokenizer.js';

interface Scan { records: { offset: number; length: number; line: number }[]; malformed: number }

function tokenizer(scan: (t: StepTokenizer) => Iterable<ScannedEntityRef>) {
  return (buf: Uint8Array): Scan => {
    const t = new StepTokenizer(buf);
    const records = [...scan(t)];
    return { records, malformed: t.malformedRecordCount };
  };
}

function worker(buf: Uint8Array, view: unknown = Uint8Array): Scan {
  const source = WORKER_CODE.replace('$' + '{MAX_EXPRESS_ID}', String(MAX_EXPRESS_ID));
  let posted: Record<'offsets' | 'lengths' | 'lines', ArrayBuffer> & { count: number; malformedRecords: number } | undefined;
  const self = {
    onmessage: null as ((e: { data: ArrayBuffer }) => void) | null,
    postMessage(data: NonNullable<typeof posted>) { posted = data; },
  };
  new Function('self', 'Uint8Array', source)(self, view);
  self.onmessage!({ data: buf.slice().buffer });
  if (!posted) throw new Error('WORKER_CODE never posted a result');
  const [offsets, lengths, lines] = [posted.offsets, posted.lengths, posted.lines].map((b) => new Uint32Array(b));
  const records = Array.from({ length: posted.count }, (_, i) => (
    { offset: offsets[i], length: lengths[i], line: lines[i] }
  ));
  return { records, malformed: posted.malformedRecords };
}

const FAST = [
  ['scanEntitiesFast', tokenizer((t) => t.scanEntitiesFast())],
  ['WORKER_CODE', worker],
] as const;
const ALL = [...FAST, ['scanEntities', tokenizer((t) => t.scanEntities())]] as const;

/** How many bytes `scan` reads of `text`, each time it reads one. */
function reads(text: string, scan: (buf: Uint8Array, view?: unknown) => unknown): number {
  let count = 0;
  const counted = (bytes: Uint8Array): Uint8Array => new Proxy(bytes, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) count++;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const bytes = new TextEncoder().encode(text);
  if (scan === worker) worker(bytes, function view(data: ArrayBuffer) { return counted(new Uint8Array(data)); });
  else scan(counted(bytes));
  return count;
}

const file = (header: string, data: string): string =>
  `ISO-10303-21;\nHEADER;\n${header}\nENDSEC;\nDATA;\n${data}ENDSEC;\nEND-ISO-10303-21;\n`;

/** The ids found, with each record's line number checked against the text. */
function ids(text: string, scan: (buf: Uint8Array) => Scan): { ids: number[]; malformed: number } {
  const { records, malformed } = scan(new TextEncoder().encode(text));
  for (const r of records) expect(r.line).toBe(text.slice(0, r.offset).split('\n').length);
  return { ids: records.map((r) => Number(/^#(\d+)/.exec(text.slice(r.offset))![1])), malformed };
}

describe('an unescaped apostrophe in the header loses no record', () => {
  const DATA = "#1=IFCWALL('a');\n#2=IFCWALL($);\n#3=IFCWALL('c');\n";

  describe.each(ALL)('%s', (_label, scan) => {
    it.each([
      ['one', "FILE_NAME('Bob's.ifc','2020-01-01',(''),(''),'','','');"],
      ['two in one string', "FILE_NAME('Rock 'n' roll','',(''),(''),'','','');"],
      ['one before the closing quote', "FILE_NAME('the Smiths'','',(''),(''),'','','');"],
      ['one in the last string', "FILE_NAME('a','',(''),(''),'','','Bob's');"],
      ['one over two lines', "FILE_NAME('Bob's\nfile','',(''),(''),'','','');"],
      ['one after a path with /*', "FILE_NAME('C:/*/Bob's.ifc','',(''),(''),'','','');"],
      ['one before a comment', "FILE_NAME('Bob' /* it's */ s.ifc','',(''),(''),'','','');"],
      ['one, and a missing closing quote', "FILE_NAME('Bob's.ifc);"],
      ['a missing closing quote', "FILE_NAME('Bob.ifc);"],
      ['a path with /*, and a missing closing quote', "FILE_NAME('C:/*/Bob's.ifc);"],
      ['missing parentheses', "FILE_SCHEMA(('IFC4'"],
      ['a parenthesis in the text', "FILE_NAME('Haus (Bob's Kopie).ifc','',(''),(''),'','','');"],
      ['a comment with quotes before DATA', "FILE_NAME('Bob's.ifc);\nENDSEC;\n/* it's 'data', */"],
      ['an ANCHOR section', "FILE_NAME('a','',(''),(''),'','','');\nENDSEC;\nANCHOR;\n<a>='x';\n<b>='y';"],
      ['none', "FILE_NAME('Bob''s.ifc','',(''),(''),'','','');"],
    ])('%s', (_name, header) => {
      expect(ids(file(header, DATA), scan)).toEqual({ ids: [1, 2, 3], malformed: 0 });
    });

    it.each([
      "'see #9=IFCZ(9);','Bob's'", "'#9=IFCZ(9); Bob's',''", "'No. #9='x' y',''", "'#9=IFCZ('x',$);',''", "'Bob's\n #9 text',''",
      "'a\n#9=IFCZ(9);',''",
    ])('text of a header string is not a record: %s', (names) => {
      expect(ids(file(`FILE_NAME(${names},(''),(''),'','','');`, DATA), scan)).toEqual({ ids: [1, 2, 3], malformed: 0 });
    });

    // Its string would close at one that begins with a comma.
    it.each(['\nENDSEC;\nDATA;', '\r\n endsec ;data/**/;', "\nENDSEC;\nDATA('it',('IFC4'));"])(
      'a header string does not run past the start of DATA: %j', (marker) => {
        for (const name of ["Bob's.ifc", 'a.ifc', "C:/*/Bob's.ifc"]) {
          const text = `HEADER;\nFILE_NAME('${name});${marker}\n#1=IFCX($);\n#2=IFCX(', ',$);\n/* c */\n#3=IFCX('c');\nENDSEC;\n`;
          expect(ids(text, scan)).toEqual({ ids: [1, 2, 3], malformed: 0 });
        }
      });

    it.each([
      ['a closing quote is missing', "FILE_SCHEMA(('IFC4';"],
      ['an apostrophe is not doubled', "FILE_NAME('Bob's.ifc);"],
      ['valid, with an ANCHOR section', "FILE_SCHEMA(('IFC4'));ENDSEC;ANCHOR;<a>='x';"],
      ['valid, with two anchors and a REFERENCE section', "FILE_SCHEMA(('IFC4'));ENDSEC;ANCHOR;<a>='x';<b>='y';ENDSEC;REFERENCE;"],
      ['valid, with a comment behind an anchor', "FILE_SCHEMA(('IFC4'));ENDSEC;ANCHOR;<a>='x';/* c */"],
      ['valid, with a comment that holds a quote', "FILE_SCHEMA(('IFC4'));ENDSEC;ANCHOR;<a>='x';/* it's */"],
    ])('a file on one line: %s', (_name, header) => {
      for (const marker of ['ENDSEC;DATA;', "ENDSEC/* a */;/* b *//* it's */ DATA /**/;", "endsec ; Data ('x',('IFC4'));"]) {
        const text = `ISO-10303-21;HEADER;${header}${marker}${DATA.replaceAll('\n', '')}ENDSEC;END-ISO-10303-21;`;
        expect(ids(text, scan)).toEqual({ ids: [1, 2, 3], malformed: 0 });
      }
    });

    it('a comment around the line a header string ends at does not hide the strings after it', () => {
      const header = "FILE_NAME('Bob's.ifc);\n/*\n#9=IFCX($);\n*/\nFILE_SCHEMA(('IFC4 /* '));";
      expect(ids(file(header, DATA), scan)).toEqual({ ids: [1, 2, 3], malformed: 0 });
      expect(ids(file(header.replace("Bob's", 'Bob'), DATA), scan)).toEqual({ ids: [1, 2, 3], malformed: 0 });
    });

    it('without ENDSEC it ends before the first record, and a comment stays one', () => {
      const text = "HEADER;\nFILE_NAME('Bob's.ifc);\nDATA;\n/*\n#9=IFCX($);\n*/\n#1=IFCX($);\n#2=IFCX(', ',$);\n";
      expect(ids(text, scan)).toEqual({ ids: [1, 2], malformed: 0 });
    });
  });

  // The balanced scan stops at the first refused record, so only these go on.
  describe.each(FAST)('%s', (_label, scan) => {
    it('an apostrophe before a file with no other quote', () => {
      expect(ids(file("FILE_NAME('Bob's.ifc);", '#1=IFCWALL($);\n#2=IFCWALL($);\n'), scan)).toEqual({ ids: [1, 2], malformed: 0 });
    });

    it('with a second apostrophe in DATA, only that record is dropped, and reported', () => {
      const data = "#1=IFCWALL('a');\n#2=IFCWALL('it's');\n#3=IFCWALL('c');\n";
      expect(ids(file("FILE_NAME('Bob's.ifc');", data), scan)).toEqual({ ids: [1, 3], malformed: 1 });
    });

    it('a header string with no closing quote is still reported', () => {
      expect(ids("HEADER;\nFILE_NAME('a,$);\nDATA;\n", scan)).toEqual({ ids: [], malformed: 1 });
    });

    it('a comment that never closes after an apostrophe is still reported', () => {
      expect(ids("HEADER;\nFILE_NAME('Bob's);\nDATA;\n/* open\n#1=IFCWALL($);\n", scan)).toEqual({ ids: [], malformed: 1 });
    });
  });

  it.each([
    "FILE_NAME('Bob's.ifc','','','','','','');", "FILE_NAME('Haus (Bob's Kopie).ifc','','','','','','');",
    "FILE_NAME('Bob's.ifc);", "FILE_NAME('Bob's.ifc);\nENDSEC;\n/* it's 'data', */", "FILE_SCHEMA(('IFC4'", "FILE_SCHEMA(('IFC4');",
    "FILE_SCHEMA(('IFC4'));\nENDSEC;\nANCHOR;\n<a>='x';",
  ])('the envelope check still finds DATA and the footer: %j', (header) => {
    const bytes = new TextEncoder().encode(file(header, DATA));
    expect(inspectStepEnvelope(bytes)).toEqual({ data: true, footer: true, dataContent: true });
  });

  it.each([
    "FILE_NAME('Bob's.ifc','','','','','','');", "FILE_NAME('Bob's.ifc);", "FILE_SCHEMA(('IFC4');",
    "FILE_SCHEMA(('IFC4'));ENDSEC;ANCHOR;<a>='x';", "FILE_SCHEMA(('IFC4'));ENDSEC;ANCHOR;<a>='x';/* c */",
  ])('and in a file on one line: %j', (header) => {
    const bytes = new TextEncoder().encode(file(header, DATA).replaceAll('\n', ''));
    expect(inspectStepEnvelope(bytes)).toEqual({ data: true, footer: true, dataContent: true });
  });
});

const TWO = "#1=IFCWALL('a');\n#2=IFCWALL($);\n";
const EDITION_3 = "FILE_SCHEMA(('IFC4'));\nENDSEC;\nANCHOR;\n<a>='x';\n";

/** How often a scan of `text` reports the header as damaged. */
async function damageWarnings(text: string): Promise<number> {
  let count = 0;
  await scanIfcEntities(new TextEncoder().encode(text).buffer, {
    onDiagnostic: (message) => { if (message.includes('the file header is damaged')) count++; },
  });
  return count;
}

describe('a header that is clean by the standard is read by it alone', () => {
  // The Rust scan (`scanEntitiesFastBytes`) finds #1 and #2 in each of them.
  const CLEAN = [
    ['an anchor text that begins a comment', `${EDITION_3}<b>='/*';`],
    ['the same behind a REFERENCE section', `${EDITION_3}<b>='/*';\nENDSEC;\nREFERENCE;\n#10=<x.ifc#y>;`],
    ['the lines ENDSEC; and DATA; in a string', "FILE_NAME('a\nENDSEC;\nDATA;\n#9=IFCZ(9);\nb','c');"],
    ['a comment with a ; before DATA', `${EDITION_3}ENDSEC;/* ; */`],
    ['an anchor with a tag', `${EDITION_3}<b>='/*'{c:'/*'};`],
  ] as const;
  const DAMAGED = [
    ['two apostrophes in one string', "FILE_NAME('Bob's and Ann's.ifc','');"],
    ['one in the file name and one in the author', "FILE_NAME('Bob's.ifc','',('Ann's'),(''),'','','');"],
    ['two before a closing quote', "FILE_NAME('the Smiths'','',('the Bakers''),(''),'','','');"],
    ['two, and an anchor', `FILE_NAME('Bob's','Ann's');\n${EDITION_3}`],
    ['one', "FILE_NAME('Bob's.ifc','x');"],
    ['one, and a missing closing quote', "FILE_NAME('Bob's.ifc);"],
    ['a parenthesis missing', "FILE_SCHEMA(('IFC4');"],
  ] as const;
  const forms = (header: string): string[] => {
    const text = file(header, TWO).replace('ENDSEC;/* ; */\nENDSEC;', 'ENDSEC;/* ; */');
    return header.includes('\nENDSEC;\nDATA;') ? [text] : [text, text.replaceAll('\n', '')];
  };

  describe.each(ALL)('%s', (_label, scan) => {
    it.each([...CLEAN, ...DAMAGED])('%s', (_name, header) => {
      for (const text of forms(header)) expect(ids(text, scan)).toEqual({ ids: [1, 2], malformed: 0 });
    });
  });

  it.each([...CLEAN, ...DAMAGED])('the envelope check: %s', (_name, header) => {
    for (const text of forms(header)) {
      expect(inspectStepEnvelope(new TextEncoder().encode(text))).toEqual({ data: true, footer: true, dataContent: true });
    }
  });

  it.each([...CLEAN.map((c) => [...c, 'clean'] as const), ...DAMAGED.map((c) => [...c, 'damaged'] as const)])(
    'warns only when the header is damaged: %s', async (_name, header, state) => {
      for (const text of forms(header)) expect(await damageWarnings(text)).toBe(state === 'damaged' ? 1 : 0);
    });

  it.each(ALL)('%s reads a header that does not end by the lenient rule', (_label, scan) => {
    expect(ids("HEADER;\nX';\n#1=IFCX($);\n#2=IFCX($);\n';\n", scan)).toEqual({ ids: [1, 2], malformed: 1 });
  });

  it('a file that ends or goes on without DATA is not called damaged', async () => {
    for (const text of ['', TWO, "HEADER;\nFILE_NAME('a');\n", `HEADER;\nFILE_NAME('a');\n${TWO}`]) {
      expect(await damageWarnings(text)).toBe(0);
    }
  });

  it.each([...ALL, ['inspectStepEnvelope', inspectStepEnvelope]] as const)(
    '%s looks no further ahead than 1 MiB for the end of a header', (_label, scan) => {
      // The file has 2 MiB. The worker reads it once and the others twice, plus the looking ahead.
      const passes = scan === worker ? 1 : 2;
      expect(reads("HEADER;\nX('" + ' x'.repeat(1 << 20), scan) / (1 << 20)).toBeLessThan(2 * passes + 1.5);
    }, 30_000);
});

describe.each([...ALL, ['inspectStepEnvelope', inspectStepEnvelope]] as const)('%s reads each part of a header a fixed number of times', (_label, scan) => {
  it.each([
    ["\\S\\'\n/*\n#1=\n*/\n", ''],
    ["/*;endsec;data;'/**/", 'x'],
    [';/*', ''],
    ["',/**/'", ''],
    ['\');ENDSEC;/**/X(\'', ''],
  ])('%j', (part, end) => {
    const count = (times: number): number => reads(`HEADER;\nX('${part.repeat(times)}${end}`, scan);
    expect(count(48)).toBeLessThan(6 * count(12));
  });
});
