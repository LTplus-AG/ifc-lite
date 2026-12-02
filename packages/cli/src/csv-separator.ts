/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The column delimiter typed as `--separator`. A delimiter is ONE character.
 * `\t` (backslash, `t`) is what a shell hands over for `--separator '\t'`, so
 * it is read as TAB; without that the file used the two characters as its
 * "delimiter" and every reader saw one column. Anything a CSV reader cannot
 * split on is refused rather than written.
 */
export function resolveCsvDelimiter(raw: string | undefined): string {
  if (raw === undefined) return ',';
  const delimiter = raw === '\\t' ? '\t' : raw;
  if (Array.from(delimiter).length !== 1 || delimiter === '"' || delimiter === '\n' || delimiter === '\r') {
    throw new Error(
      `Invalid CSV separator ${JSON.stringify(raw)}: use a single character such as "," ";" or "\\t" (tab); not a quote or a line break.`,
    );
  }
  return delimiter;
}
