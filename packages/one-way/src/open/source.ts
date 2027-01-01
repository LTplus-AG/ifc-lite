/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IfcError } from '../errors.js';
import type { Source } from '../types/model.js';

const ADDRESS = /^[a-z][a-z0-9+.-]+:/i;

function lastPart(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

async function fetchBytes(address: URL | string, signal?: AbortSignal): Promise<Uint8Array> {
  const answer = await fetch(address, { signal });
  if (!answer.ok) throw new IfcError('not-found', `${address} answered with ${answer.status}.`);
  return new Uint8Array(await answer.arrayBuffer());
}

async function readPath(path: string | URL, signal?: AbortSignal): Promise<Uint8Array> {
  const { readFile } = await import('node:fs/promises');
  try {
    return new Uint8Array(await readFile(path, { signal }));
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new IfcError('not-found', `${path} can't be read.`, { cause: error });
  }
}

/** The bytes of one source, and a name for it. */
export async function readSource(source: Source, signal?: AbortSignal): Promise<{ name: string; bytes: Uint8Array }> {
  if (source instanceof Uint8Array) return { name: 'model', bytes: source };
  if (source instanceof Blob) {
    const name = 'name' in source && typeof source.name === 'string' ? source.name : 'model';
    return { name, bytes: new Uint8Array(await source.arrayBuffer()) };
  }
  const inNode = typeof process !== 'undefined' && process.versions?.node !== undefined;
  if (source instanceof URL) {
    const bytes = source.protocol === 'file:' && inNode ? await readPath(source, signal) : await fetchBytes(source, signal);
    return { name: lastPart(decodeURIComponent(source.pathname)), bytes };
  }
  // One letter and a colon is a drive on Windows, not an address.
  const bytes = inNode && !ADDRESS.test(source) ? await readPath(source, signal) : await fetchBytes(source, signal);
  return { name: lastPart(source), bytes };
}
