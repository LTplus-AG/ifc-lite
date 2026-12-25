/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { stepString } from '@ifc-lite/data';
import { addWallToStore, resolveSpatialAnchor } from '@ifc-lite/create';
import { MutablePropertyView, StoreEditor, type IfcAttributeValue } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';

import {
  extractRawStepTokens,
  serializeStepToken,
  isInlineEditableToken,
  parseRawStepInput,
} from './raw-step-format.js';

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe('extractRawStepTokens', () => {
  it('returns null for a non-positive byteLength', () => {
    const buf = bytesOf('#42=IFCWALL();');
    assert.strictEqual(extractRawStepTokens(buf, 0, 0), null);
    assert.strictEqual(extractRawStepTokens(buf, 0, -1), null);
  });

  it('tokenizes a simple entity body', () => {
    const text = "#42=IFCWALL('abc',#1,.T.,(1,2,3));";
    const buf = bytesOf(text);
    const tokens = extractRawStepTokens(buf, 0, text.length);
    assert.deepStrictEqual(tokens, ["'abc'", '#1', '.T.', '(1,2,3)']);
  });

  it('works without the trailing semicolon', () => {
    const text = "#42=IFCWALL('abc',#1)";
    const buf = bytesOf(text);
    const tokens = extractRawStepTokens(buf, 0, text.length);
    assert.deepStrictEqual(tokens, ["'abc'", '#1']);
  });

  it('returns null when the entity body cannot be parsed (mismatched parens)', () => {
    const text = "#42=IFCWALL('abc',#1;";
    const buf = bytesOf(text);
    assert.strictEqual(extractRawStepTokens(buf, 0, text.length), null);
  });

  it('does not split on a comma embedded inside a quoted string', () => {
    const text = "#1=IFCLABEL('a,b');";
    const buf = bytesOf(text);
    const tokens = extractRawStepTokens(buf, 0, text.length);
    assert.deepStrictEqual(tokens, ["'a,b'"]);
  });

  it('honours a doubled single-quote as an escaped quote inside a string', () => {
    const text = "#1=IFCLABEL('it''s a test');";
    const buf = bytesOf(text);
    const tokens = extractRawStepTokens(buf, 0, text.length);
    assert.deepStrictEqual(tokens, ["'it''s a test'"]);
  });

  it('reads only the requested byte slice, honouring byteOffset', () => {
    const prefix = 'XXXX';
    const entity = "#7=IFCWALL('x');";
    const text = prefix + entity;
    const buf = bytesOf(text);
    const tokens = extractRawStepTokens(buf, prefix.length, entity.length);
    assert.deepStrictEqual(tokens, ["'x'"]);
  });

  // #3789 follow-up: this regex's own `\s*` already tolerated whitespace
  // between the type name and "(" (the PR's stated fix), but not a
  // `/* ... */` comment there -- legal anywhere whitespace is per ISO
  // 10303-21. Without tolerating it, a wrapped-with-a-comment entity
  // silently lost its Raw STEP token list.
  it('tokenizes an entity body wrapped across a CRLF before "("', () => {
    const text = "#42=IFCWALL\r\n('abc',#1);";
    const buf = bytesOf(text);
    const tokens = extractRawStepTokens(buf, 0, text.length);
    assert.deepStrictEqual(tokens, ["'abc'", '#1']);
  });

  it('tokenizes an entity whose head has a comment on either side of "=" (#13370)', () => {
    for (const text of ["#42 /* c */=IFCWALL('abc',#1);", "#42=/* c */IFCWALL('abc',#1);"]) {
      assert.deepStrictEqual(extractRawStepTokens(bytesOf(text), 0, text.length), ["'abc'", '#1']);
    }
  });

  it('tokenizes an entity body separated from "(" by a block comment', () => {
    const text = "#42=IFCWALL/* c */('abc',#1);";
    const buf = bytesOf(text);
    const tokens = extractRawStepTokens(buf, 0, text.length);
    assert.deepStrictEqual(tokens, ["'abc'", '#1']);
  });

  it('a comment containing "(" or ";" does not derail the parse (control)', () => {
    const text = "#42=IFCWALL/* has ( and ; inside */('abc',#1);";
    const buf = bytesOf(text);
    const tokens = extractRawStepTokens(buf, 0, text.length);
    assert.deepStrictEqual(tokens, ["'abc'", '#1']);
  });

  it('two-way rule: an unterminated comment before "(" does not match', () => {
    const text = "#42=IFCWALL/* never closes ('abc',#1);";
    const buf = bytesOf(text);
    assert.strictEqual(extractRawStepTokens(buf, 0, text.length), null);
  });
});

describe('serializeStepToken', () => {
  it('serializes null and undefined as $', () => {
    assert.strictEqual(serializeStepToken(null), '$');
    // `undefined` is outside the static `IfcAttributeValue` type but the
    // function guards it explicitly (`value === undefined`) for callers that
    // reach it dynamically (e.g. an unset positional attribute lookup).
    assert.strictEqual(serializeStepToken(undefined as unknown as import('@ifc-lite/mutations').IfcAttributeValue), '$');
  });

  it('serializes booleans distinctly', () => {
    assert.strictEqual(serializeStepToken(true), '.T.');
    assert.strictEqual(serializeStepToken(false), '.F.');
  });

  it('serializes finite numbers verbatim and non-finite numbers as $', () => {
    assert.strictEqual(serializeStepToken(42), '42');
    assert.strictEqual(serializeStepToken(1.5), '1.5');
    assert.strictEqual(serializeStepToken(0), '0');
    assert.strictEqual(serializeStepToken(Number.NaN), '$');
    assert.strictEqual(serializeStepToken(Number.POSITIVE_INFINITY), '$');
  });

  it('passes through $ and * strings unchanged', () => {
    assert.strictEqual(serializeStepToken('$'), '$');
    assert.strictEqual(serializeStepToken('*'), '*');
  });

  it('passes through a reference string unchanged', () => {
    assert.strictEqual(serializeStepToken('#123'), '#123');
  });

  it('upper-cases an enum-shaped string', () => {
    assert.strictEqual(serializeStepToken('.area.'), '.AREA.');
    assert.strictEqual(serializeStepToken('.AREA.'), '.AREA.');
  });

  it('quotes a plain string and doubles embedded single quotes', () => {
    assert.strictEqual(serializeStepToken('My Column'), "'My Column'");
    assert.strictEqual(serializeStepToken("it's"), "'it''s'");
  });

  it('doubles a backslash the same way the STEP exporter does', () => {
    // The doc-comment says this function "mirrors serializeStepValue" in
    // @ifc-lite/export, which escapes a literal backslash as `\\` (doubled)
    // before it escapes quotes — see packages/export/src/step-serialization.ts
    // `escapeStepString`. A raw Windows path (`C:\Users\a`) or any string
    // containing a backslash must round-trip through the same doubling here,
    // or the "Raw STEP" tab shows a token that disagrees with what the real
    // exporter would write to disk for the identical overlay value.
    assert.strictEqual(serializeStepToken('C:\\Users\\a'), "'C:\\\\Users\\\\a'");
  });

  it('handles a value with both a backslash and a quote, backslash first', () => {
    assert.strictEqual(serializeStepToken("C:\\O'Brien"), "'C:\\\\O''Brien'");
  });

  it('serializes arrays recursively, comma-joined and wrapped in parens', () => {
    assert.strictEqual(serializeStepToken([1, 'a', null, true]), "(1,'a',$,.T.)");
  });

  it('serializes an empty array as ()', () => {
    assert.strictEqual(serializeStepToken([]), '()');
  });

  it('quotes { literal } strings rather than rendering [object Object] (#14568)', () => {
    assert.strictEqual(serializeStepToken(stepString('#12')), "'#12'");
    assert.strictEqual(serializeStepToken(stepString('.A.')), "'.A.'");
    assert.strictEqual(serializeStepToken(stepString('*')), "'*'");
    assert.strictEqual(serializeStepToken(stepString('$')), "'$'");
    assert.strictEqual(serializeStepToken(stepString("C:\\O'Brien")), "'C:\\\\O''Brien'");
  });

  it('renders a created wall named and tagged with STEP-like tokens as quoted strings (#14568)', async () => {
    const step = [
      'ISO-10303-21;',
      "HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('w.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;",
      'DATA;',
      "#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,(#10),#20);",
      "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);",
      '#11=IFCAXIS2PLACEMENT3D(#12,$,$);',
      '#12=IFCCARTESIANPOINT((0.,0.,0.));',
      '#20=IFCUNITASSIGNMENT((#21));',
      '#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      "#40=IFCLOCALPLACEMENT($,#43);#43=IFCAXIS2PLACEMENT3D(#12,$,$);",
      "#41=IFCBUILDINGSTOREY('0Storey000000000000041',$,'L0',$,$,#40,$,$,.ELEMENT.,0.);",
      "#45=IFCRELAGGREGATES('0RelProject00000000045',$,$,$,#1,(#41));",
      'ENDSEC;END-ISO-10303-21;',
    ].join('\n');
    const bytes = bytesOf(step);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const view = new MutablePropertyView(store.properties, 'm');
    const editor = new StoreEditor(store, view);
    const wall = addWallToStore(editor, resolveSpatialAnchor(store, 41, view), {
      start: [0, 0, 0], end: [3, 0, 0], height: 2.8, thickness: 0.2,
      Name: '#12', Description: '$', ObjectType: '*', Tag: '.A.',
    });
    const tokens = (view.getNewEntity(wall.expressId)!.attributes as IfcAttributeValue[]).map(serializeStepToken);
    assert.strictEqual(tokens[2], "'#12'");
    assert.strictEqual(tokens[3], "'$'");
    assert.strictEqual(tokens[4], "'*'");
    assert.strictEqual(tokens[7], "'.A.'");
    assert.ok(!tokens.some((t) => t.includes('[object Object]')));
  });
});

describe('isInlineEditableToken', () => {
  it('treats an empty/whitespace token as editable', () => {
    assert.strictEqual(isInlineEditableToken(''), true);
    assert.strictEqual(isInlineEditableToken('   '), true);
  });

  it('treats a list token as not editable', () => {
    assert.strictEqual(isInlineEditableToken('(1,2,3)'), false);
  });

  it('treats a typed-value token as not editable, case-insensitively', () => {
    assert.strictEqual(isInlineEditableToken("IFCLABEL('x')"), false);
    assert.strictEqual(isInlineEditableToken("ifclabel('x')"), false);
  });

  it('treats a plain scalar token as editable', () => {
    assert.strictEqual(isInlineEditableToken('#42'), true);
    assert.strictEqual(isInlineEditableToken('.T.'), true);
    assert.strictEqual(isInlineEditableToken("'hello'"), true);
  });

  // #3789: a typed value wrapped across whitespace before its "(" (the TS
  // sibling of the Rust tokenizer's #3205 fix) must still be classified as
  // not-editable — otherwise a no-op edit writes back a quoted literal with
  // an embedded newline.
  it('treats a typed-value token wrapped across a CRLF before "(" as not editable', () => {
    assert.strictEqual(isInlineEditableToken("IFCLABEL\r\n('x')"), false);
  });

  // #3789 follow-up: a `/* ... */` comment is legal anywhere whitespace is
  // (ISO 10303-21), but this classifier's `\s*` (the PR's stated fix) did
  // not tolerate one. Without that, a typed value separated from its "("
  // only by a comment read as editable, reintroducing the same no-op-edit
  // corruption the PR's CRLF fix closed.
  it('treats a typed-value token separated from "(" by a block comment as not editable', () => {
    assert.strictEqual(isInlineEditableToken("IFCLABEL/* c */('x')"), false);
  });

  it('a comment containing "(" or ";" does not derail the classification (control)', () => {
    assert.strictEqual(isInlineEditableToken("IFCLABEL/* has ( and ; inside */('x')"), false);
  });

  it('two-way rule: an unterminated comment before "(" does not match (stays editable)', () => {
    assert.strictEqual(isInlineEditableToken("IFCLABEL/* never closes ('x')"), true);
  });

  it('two-way rule: a plain identifier followed by non-"(" text stays editable', () => {
    // 'IFCLABEL' alone, or trailed by anything other than whitespace-then-'(',
    // is not a typed value and must remain inline-editable.
    assert.strictEqual(isInlineEditableToken('IFCLABEL'), true);
    assert.strictEqual(isInlineEditableToken('IFCLABEL x'), true);
  });

  it('two-way rule: a quoted string whose TEXT looks like a wrapped typed value stays editable', () => {
    // `'IFCWALL (x)'` is a plain string attribute, not a typed value, so the
    // pen icon must stay. The widened trivia is only allowed between a BARE
    // type name and its `(`; a leading quote ends the question.
    assert.strictEqual(isInlineEditableToken("'IFCWALL (x)'"), true);
    assert.strictEqual(isInlineEditableToken("'IFCWALL\r\n(x)'"), true);
    assert.strictEqual(isInlineEditableToken("'IFCWALL/* c */(x)'"), true);
  });
});

describe('parseRawStepInput', () => {
  it('maps empty, $, and null (any case) to null value', () => {
    assert.deepStrictEqual(parseRawStepInput(''), { value: null });
    assert.deepStrictEqual(parseRawStepInput('$'), { value: null });
    assert.deepStrictEqual(parseRawStepInput('null'), { value: null });
    assert.deepStrictEqual(parseRawStepInput('NULL'), { value: null });
  });

  it('maps .T./.t. to true and .F./.f. to false', () => {
    assert.deepStrictEqual(parseRawStepInput('.T.'), { value: true });
    assert.deepStrictEqual(parseRawStepInput('.t.'), { value: true });
    assert.deepStrictEqual(parseRawStepInput('.F.'), { value: false });
    assert.deepStrictEqual(parseRawStepInput('.f.'), { value: false });
  });

  it('keeps a reference as-is', () => {
    assert.deepStrictEqual(parseRawStepInput('#77'), { value: '#77' });
  });

  it('upper-cases an enum value', () => {
    assert.deepStrictEqual(parseRawStepInput('.area.'), { value: '.AREA.' });
  });

  it('parses an integer', () => {
    assert.deepStrictEqual(parseRawStepInput('42'), { value: 42 });
    assert.deepStrictEqual(parseRawStepInput('-7'), { value: -7 });
  });

  it('parses real numbers in several notations, including scientific', () => {
    assert.deepStrictEqual(parseRawStepInput('1.5'), { value: 1.5 });
    assert.deepStrictEqual(parseRawStepInput('.5'), { value: 0.5 });
    assert.deepStrictEqual(parseRawStepInput('5.'), { value: 5 });
    assert.deepStrictEqual(parseRawStepInput('1e3'), { value: 1000 });
    assert.deepStrictEqual(parseRawStepInput('-1.5e-3'), { value: -0.0015 });
  });

  it('strips wrapping quotes and un-escapes doubled quotes', () => {
    assert.deepStrictEqual(parseRawStepInput("'foo'"), { value: 'foo' });
    assert.deepStrictEqual(parseRawStepInput("'it''s'"), { value: "it's" });
  });

  it('rejects list literals with an actionable error, without corrupting the value', () => {
    const result = parseRawStepInput('(1,2,3)');
    assert.deepStrictEqual(result, { errorKey: 'properties.rawStepRow.listOrTyped' });
  });

  it('rejects typed-value literals the same way', () => {
    const result = parseRawStepInput("IFCLABEL('x')");
    assert.deepStrictEqual(result, { errorKey: 'properties.rawStepRow.listOrTyped' });
  });

  it('falls back to treating an unrecognised token as a plain string', () => {
    assert.deepStrictEqual(parseRawStepInput('hello'), { value: 'hello' });
  });

  it('preserves quoted STEP-like text as { literal } while bare tokens stay refs/enums/null (#14568)', () => {
    assert.deepStrictEqual(parseRawStepInput("'#12'"), { value: stepString('#12') });
    assert.deepStrictEqual(parseRawStepInput("'.A.'"), { value: stepString('.A.') });
    assert.deepStrictEqual(parseRawStepInput("'*'"), { value: stepString('*') });
    assert.deepStrictEqual(parseRawStepInput("'$'"), { value: stepString('$') });
    assert.deepStrictEqual(parseRawStepInput("' #12 '"), { value: stepString(' #12 ') });
    assert.deepStrictEqual(parseRawStepInput('#12'), { value: '#12' });
    assert.deepStrictEqual(parseRawStepInput('.A.'), { value: '.A.' });
    assert.deepStrictEqual(parseRawStepInput('$'), { value: null });
    for (const token of [stepString('#12'), stepString('.A.'), stepString('*'), stepString('$')]) {
      const rendered = serializeStepToken(token);
      const parsed = parseRawStepInput(rendered);
      assert.ok('value' in parsed);
      assert.deepStrictEqual(parsed.value, token);
      assert.strictEqual(serializeStepToken(parsed.value), rendered);
    }
  });

  it('treats a bare single quote as a literal apostrophe, not an empty quoted string', () => {
    // A single "'" both starts and ends with a quote character (it's the same
    // character satisfying both checks), so without the `length >= 2` guard
    // this would be misread as an empty quoted string ({ value: '' }) instead
    // of the literal apostrophe the user typed.
    assert.deepStrictEqual(parseRawStepInput("'"), { value: "'" });
  });
});

describe('serializeStepToken / parseRawStepInput round-trip', () => {
  // The file header calls parseRawStepInput the inverse of the display side
  // and promises the round-trip "stays predictable". Nothing pinned that, so
  // when serializeStepToken started doubling backslashes the parse side kept
  // un-doubling only quotes: opening the inline editor on such a value and
  // pressing Enter with no edit re-serialized the already-doubled token and
  // doubled it again — 1 -> 2 -> 4 -> 8 backslashes per open/save round.
  function parsedValue(token: string): IfcAttributeValue {
    const result = parseRawStepInput(token);
    assert.ok('value' in result, `expected a value for ${token}, got ${JSON.stringify(result)}`);
    return result.value;
  }

  const cases: Array<[string, IfcAttributeValue]> = [
    ['a Windows path', String.raw`C:\Users\a`],
    ['a UNC share', String.raw`\\server\share`],
    ['a backslash and a quote together', String.raw`C:\O'Brien`],
    ['a trailing backslash', 'ends with\\'],
    ['a doubled quote', "it's a 'test'"],
    ['plain text', 'My Column'],
  ];

  for (const [label, value] of cases) {
    it(`round-trips ${label} unchanged`, () => {
      assert.deepStrictEqual(parsedValue(serializeStepToken(value)), value);
    });

    it(`is a fixed point for ${label} (a no-op edit does not grow the value)`, () => {
      const once = parsedValue(serializeStepToken(value));
      const twice = parsedValue(serializeStepToken(once));
      assert.deepStrictEqual(twice, value);
    });
  }

  it('does not decode a STEP escape directive the user typed as literal text', () => {
    // `\X2\00FC\X0\` is an encoded `ü` on disk, but a user who types those twelve
    // characters into the editor means them literally: the serializer doubles
    // each backslash, and the decoder must read the doubled form back as text
    // rather than resolving it to `ü`.
    const value = '\\X2\\00FC\\X0\\';
    assert.strictEqual(serializeStepToken(value), "'\\\\X2\\\\00FC\\\\X0\\\\'");
    assert.deepStrictEqual(parsedValue(serializeStepToken(value)), value);
  });
});

it('ignores punctuation in STEP comments while preserving quoted text (#13370)', () => {
  for (const tail of ['', ' /* end */']) {
    const buf = bytesOf(`#1/**/=X(/*,*/'a',#1,'/*,*/')${tail};`);
    assert.deepEqual(extractRawStepTokens(buf, 0, buf.length), ["'a'", '#1', "'/*,*/'"]);
  }
});

it('anchors closing paren on the record frame rather than a trailing comment (#13370 code review 3)', () => {
  for (const text of [
    "#1=X('a') /* note) /* x */;",
    "#1=X('a') /* note) /* x */",
  ]) {
    const buf = bytesOf(text);
    assert.deepEqual(extractRawStepTokens(buf, 0, buf.length), ["'a'"]);
  }

  const stray = bytesOf("#5=IFCPROPERTYSET('g',$,'Wall's; spec',$,(#1,#2));");
  assert.deepEqual(extractRawStepTokens(stray, 0, stray.length), ["'g'", '$', "'Wall's; spec',$,(#1,#2)"]);

  const unterminatedComment = bytesOf("#1=X('a' /* unterminated );");
  assert.strictEqual(extractRawStepTokens(unterminatedComment, 0, unterminatedComment.length), null);
});
