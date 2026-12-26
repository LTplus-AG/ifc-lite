/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Equivalence tests for `inspectStepEnvelope`: verifies the fast byte-scanning
 * loops agree with the unoptimized reference state machine on every structural
 * shape and combination inside a single STEP document.
 */

import { describe, expect, it } from 'vitest';
import { inspectStepEnvelope } from './step-envelope.js';
import { isKeywordLeadByte, isSpaceByte, opensLiteralOrComment, skipTrivia } from './step-lexing.js';
import { headerScan, skipOutsideRecord } from './step-header-quotes.js';

/** Reference state machine (unoptimized byte-by-byte walk). */
function referenceInspectStepEnvelope(bytes: Uint8Array): { data: boolean; footer: boolean; dataContent: boolean } {
  const len = bytes.length;
  let depth = 0;
  let header = false;
  let headerEnded = false;
  let data = false;
  let inData = false;
  let dataContent = false;
  let lastSyntax = 59;
  const strings = headerScan();
  const keyword = (at: number, word: string): number => {
    if (at > 0 && (isKeywordLeadByte(bytes[at - 1]) || (bytes[at - 1] >= 48 && bytes[at - 1] <= 57) || bytes[at - 1] === 95)) return -1;
    for (let j = 0; j < word.length; j++) if (bytes[at + j] !== word.charCodeAt(j)) return -1;
    const after = skipTrivia(bytes, at + word.length, len);
    return !after.stop && bytes[after.next] === 59 ? after.next + 1 : -1;
  };
  for (let i = 0; i < len;) {
    if (opensLiteralOrComment(bytes, i, len)) {
      if (data) strings.over = true;
      const skip = skipOutsideRecord(bytes, i, len, strings);
      if (bytes[i] === 39 && inData) dataContent = true;
      if (skip.stop) return { data, footer: false, dataContent };
      if (skip.unclosed) { depth = 0; lastSyntax = 59; }
      else if (bytes[i] === 39) lastSyntax = 39;
      i = skip.next;
      continue;
    }
    const byte = bytes[i];
    if (byte === 40) depth++;
    else if (byte === 41) depth--;
    else if (byte === 59 && !data) depth = 0;
    if (depth === 0 && lastSyntax === 59) {
      let end: number;
      if (byte === 72 && (end = keyword(i, 'HEADER')) >= 0) { if (inData) dataContent = true; header = true; lastSyntax = 59; i = end; continue; }
      if (byte === 69 && (end = keyword(i, 'ENDSEC')) >= 0) {
        if (header) { header = false; headerEnded = true; }
        inData = false;
        lastSyntax = 59; i = end;
        continue;
      }
      if (byte === 68 && headerEnded && !header && (end = keyword(i, 'DATA')) >= 0) {
        if (inData) dataContent = true;
        data = true; inData = true; lastSyntax = 59; i = end; continue;
      }
      if (byte === 69 && (end = keyword(i, 'END-ISO-10303-21')) >= 0) {
        const tail = skipTrivia(bytes, end, len);
        return { data, footer: !tail.stop && tail.next === len, dataContent };
      }
    }
    if (!isSpaceByte(byte)) { lastSyntax = byte; if (inData) dataContent = true; }
    i++;
  }
  return { data, footer: false, dataContent };
}

const enc = new TextEncoder();

describe('inspectStepEnvelope equivalence with reference state machine', () => {
  const CASES: Array<[string, string]> = [
    ['empty', ''],
    ['minimal valid', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=A('x',(1,2));\nENDSEC;\nEND-ISO-10303-21;\n"],
    ['empty DATA with comment only', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n/* nothing */\nENDSEC;\nEND-ISO-10303-21;\n"],
    ['DATA with only quote', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n'x'\nENDSEC;\nEND-ISO-10303-21;\n"],
    ['DATA empty then parens after ENDSEC', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\n(after);\nEND-ISO-10303-21;\n"],
    ['unbalanced close paren before open paren in DATA', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=A(1));#2=B((2));\nENDSEC;\nEND-ISO-10303-21;\n"],
    ['stray ) then ( then ENDSEC', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n)(;ENDSEC;\nEND-ISO-10303-21;\n"],
    ['nested parens + escaped quote + page quote + comment inside one record',
      "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=IFCWALL('a''b\\S\\'c(/*ENDSEC;*/)',((1.0,/*)(*/2.0),$),'END-ISO-10303-21;');\nENDSEC;\nEND-ISO-10303-21;\n"],
    ['unescaped apostrophe in DATA', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=A('it's');\nENDSEC;\nEND-ISO-10303-21;\n"],
    ['unclosed comment inside parens in DATA', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=A(1 /* unclosed);\nENDSEC;\nEND-ISO-10303-21;\n"],
    ['unclosed comment at top level in DATA', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=A(1);\n/* unclosed\nENDSEC;\nEND-ISO-10303-21;\n"],
    ['standalone slash inside parens and between records', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=A(1/2)/#2=B(3/4);\nENDSEC;\nEND-ISO-10303-21;\n"],
    ['damaged header with unescaped apostrophe', "ISO-10303-21;\nHEADER;\nFILE_NAME('Bob's.ifc','',(''),(''),'','','');\nENDSEC;\nDATA;\n#1=A(1);\nENDSEC;\nEND-ISO-10303-21;\n"],
    ['second DATA section inside DATA', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"],
    ['trailing comment after footer', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=A(1);\nENDSEC;\nEND-ISO-10303-21;/* ok */  \n"],
    ['trailing junk after footer', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=A(1);\nENDSEC;\nEND-ISO-10303-21; junk\n"],
    ['truncated inside parens', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=A(1,2"],
    ['keyword prefix collision', "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=XENDSEC;(1);\nENDSEC;\nEND-ISO-10303-21;\n"],
  ];

  it.each(CASES)('matches reference on %s', (_name, text) => {
    const bytes = enc.encode(text);
    expect(inspectStepEnvelope(bytes)).toEqual(referenceInspectStepEnvelope(bytes));
  });

  it('matches reference across deterministic combinations of all token shapes in one record', () => {
    const fragments = [
      '(', ')', ';', "'ok'", "'a''b'", "'\\S\\'x'", "'(ENDSEC;)'",
      '/* c */', '/* ( */', '/* ) */', '/', 'a/b', '#1=A', 'DATA;', 'ENDSEC;',
      ' ', '\n', '\t', '123.45', ',', '$',
    ];
    let state = 0x12345678;
    const next = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state;
    };
    for (let trial = 0; trial < 250; trial++) {
      const count = 4 + (next() % 14);
      let body = '';
      for (let k = 0; k < count; k++) body += fragments[next() % fragments.length];
      const suffix = next() % 3 === 0 ? '' : '\nENDSEC;\nEND-ISO-10303-21;\n';
      const bytes = enc.encode(`ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n${body}${suffix}`);
      expect(inspectStepEnvelope(bytes), `trial ${trial}`).toEqual(referenceInspectStepEnvelope(bytes));
    }
  });
});
