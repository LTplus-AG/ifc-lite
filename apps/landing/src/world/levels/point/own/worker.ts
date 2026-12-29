/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reads one file and ends. The page stays smooth while hundreds of megabytes go through here. */
import { workerScope } from '../../../../worker-scope.js';
import { paintDie } from '../../bits/die.js';
import { readOwn, type OwnField } from './read.js';
import spelled from './names.txt?raw';
import { Refusal } from './scan.js';

export type Told =
  | { kind: 'step'; share: number; records: number }
  | { kind: 'done'; own: OwnField; paint: Uint8Array }
  | { kind: 'failed'; message: string; reason: string };

const scope = workerScope<File, Told>();

function inWords(error: unknown): string {
  if (error instanceof Refusal) return error.message;
  if (error instanceof DOMException && (error.name === 'NotReadableError' || error.name === 'NotFoundError')) {
    return 'The browser could not read this file. It may have been moved or changed, or it is not on this computer yet.';
  }
  if (error instanceof RangeError) return 'This file needs more memory than the browser gives this page.';
  return 'This file could not be read to the end. It may be damaged.';
}

async function answer(file: File): Promise<void> {
  try {
    const own = await readOwn(file, file.name, spelled, (share, records) => scope.postMessage({ kind: 'step', share, records }));
    const paint = paintDie(own.field.index);
    scope.postMessage({ kind: 'done', own, paint }, [paint.buffer]);
  } catch (error) {
    scope.postMessage({ kind: 'failed', message: inWords(error), reason: String(error) });
  }
}

scope.addEventListener('message', ({ data }) => void answer(data));
