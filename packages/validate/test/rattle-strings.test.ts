/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { onlyDirect, openDirect } from '../src/rattle/strings.js';

const latin1 = (text: string) => Buffer.from(text, 'utf8').toString('latin1');

describe('onlyDirect', () => {
  it.each([
    'Büro', '東京', 'a😀', "l''été", 'ü\\\\b', 'é \\X2\\00E900FC\\X0\\ é', 'é\\X4\\0001F600\\X0\\', 'é\\X\\E9\\N\\', 'é\\PE\\\\S\\0',
  ])('holds for %j', text => expect(onlyDirect(latin1(text))).toBe(true));

  it.each<[string, string]>([
    ['only ASCII', 'Buero'], ['a malformed escape alone', 'a\\b'], ['only correct escapes', 'caf\\X2\\00E9\\X0\\'], ['nothing', ''],
    ['Latin-1', 'B\xfcro'], ['Latin-1 beside UTF-8', '\xc3\xbc\xfc'], ['half a character', 'a\xc3'],
    ['a malformed escape', '\xc3\xbc\\b'], ['a lower-case digit', '\xc3\xbc\\X\\e9'], ['an escape without its end', '\xc3\xbc\\X2\\00E9'],
    ['an empty escape', '\xc3\xbc\\X2\\\\X0\\'], ['half a surrogate pair', '\xc3\xbc\\X2\\D83D\\X0\\'], ['an unassigned character', '\xc3\xbc\\PH\\\\S\\!'],
    ['a tab', '\xc3\xbc\t'], ['a line break', '\xc3\xbc\n'], ['DEL', '\xc3\xbc\x7f'], ['U+0085', 'a\xc2\x85b'], ['a single apostrophe', "\xc3\xbc'b"],
  ])('does not hold for %s', (_name, text) => expect(onlyDirect(text)).toBe(false));

  it('reads a text of some megabytes', () => {
    const long = `${latin1('ü').repeat(1_000_000)}\\X2\\${'00E9'.repeat(1_000_000)}\\X0\\`;
    expect(onlyDirect(long)).toBe(true);
    expect(onlyDirect(`${long}\\b`)).toBe(false);
  });
});

describe('openDirect', () => {
  it.each([
    ["'Büro'", 'ü', '\\X2\\00FC\\X0\\'], ["'a 東 é'", '東', '\\X2\\6771\\X0\\'], ["'\u{10ffff}'", '\u{10ffff}', '\\X4\\0010FFFF\\X0\\'],
  ])('names the first character of %j and an escape that the check accepts', (text, sign, escape) => {
    expect(openDirect(latin1(text), '#4294967295')).toBe(`At least one text in this file contains a special character that is written directly in UTF-8, such as "${sign}" in #4294967295. This check does not judge that yet, so the file was not fully checked. That says nothing about its quality. Write the character as \`${escape}\`, and check the file again.`);
    // Beside a direct character, a malformed escape would count.
    expect(onlyDirect(`${latin1('é')}${escape}`)).toBe(true);
  });
});
