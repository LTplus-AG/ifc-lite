/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { deferred } from './race.js';

/** A sample file whose reads wait for `release`, so that its load takes as long as a large file's does. */
export function slowSample(name: string): { file: File; release: () => void } {
  const held = deferred();
  const file = new File([new Uint8Array(readFileSync(new URL(`../../public/samples/${name}`, import.meta.url)))], name);
  const slice = file.slice.bind(file), read = file.arrayBuffer.bind(file);
  file.arrayBuffer = async () => { await held.promise; return read(); };
  file.slice = (...range) => {
    const part = slice(...range), readPart = part.arrayBuffer.bind(part);
    part.arrayBuffer = async () => { await held.promise; return readPart(); };
    return part;
  };
  return { file, release: held.resolve };
}
