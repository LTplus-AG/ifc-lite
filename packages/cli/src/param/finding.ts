/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What a command says about a row: why it was refused, or what was changed or left out. */
export interface Finding {
  code: string;
  message: string;
  /** Where in the file that was read, or in the definition for a finding of the evaluator. */
  path?: string;
}

/** Text of a file in a message, with nothing in it that a terminal would act on. */
export function plain(text: string): string {
  return text.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** All that a command writes to the terminal passes here. JSON keeps its values: the escapes are those of JSON. */
export function forTerminal(text: string): string {
  return text.split('\n').map(plain).join('\n');
}

/** A value from the file inside a message: quoted, on one line and not longer than a line. */
export function shown(value: unknown): string {
  const text = JSON.stringify(value) ?? 'nothing';
  const safe = plain(text);
  return safe.length > 120 ? `${safe.slice(0, 117)}...` : safe;
}
