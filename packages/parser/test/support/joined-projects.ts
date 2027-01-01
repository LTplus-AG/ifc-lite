/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Ids of the second file start here in {@link joinProjects}, those of the third at twice this. */
export const LATER = 1_000_000;

/**
 * One STEP file that holds the projects of all `files` (#14634). An element of
 * a later project must read as it does in its own file, where nothing else
 * can be mistaken for its unit; {@link ownIds} makes the two comparable.
 */
export function joinProjects(...files: string[]): string {
  const data = files.map((file, index) => {
    const start = file.indexOf('DATA;') + 'DATA;'.length;
    return file.slice(start, file.indexOf('ENDSEC;', start))
      .replace(/#(\d+)/g, (_, id: string) => `#${Number(id) + index * LATER}`)
      .replace(/'[0-3]([0-9A-Za-z_$]{21})'/g, `'${index}$1'`);
  });
  return `${files[0].slice(0, files[0].indexOf('DATA;'))}DATA;${data.join('\n')}ENDSEC;\nEND-ISO-10303-21;\n`;
}

/** `text` with its millimetres declared as metres: the same numbers, each a thousand times as long. */
export function inMetres(text: string): string {
  const metres = text.replace(/\.LENGTHUNIT\.,\s*\.MILLI\./g, '.LENGTHUNIT.,$$');
  if (metres === text) throw new Error('the file is not in millimetres');
  return metres;
}

/** `value` with the ids of a later project as they are in its own file. */
export function ownIds<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), (_, field) => (typeof field === 'number' && field >= LATER ? field % LATER : field));
}
