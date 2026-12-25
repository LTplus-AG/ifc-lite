/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Second and third chances for a shaky connection. */

/** Milliseconds before the second and the third try. */
export const WAITS: readonly number[] = [400, 1500];

/** A file that three tries did not bring, or that the server says is not there. Trying whatever needed it again would only ask for it three times more. */
export class LostFile extends Error {
  override name = 'LostFile';
}

interface Trying {
  signal?: AbortSignal;
  waits?: readonly number[];
  /** Told about every failure but the last, which is thrown. */
  onFailure?(error: unknown): void;
}

const pause = (milliseconds: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  const stop = (): void => {
    clearTimeout(timer);
    reject(signal?.reason);
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', stop);
    resolve();
  }, milliseconds);
  signal?.addEventListener('abort', stop, { once: true });
});

/** Does something up to three times, waiting longer each time. Stops at once when it is no longer wanted. */
export async function again<T>(work: (attempt: number) => Promise<T>, { signal, waits = WAITS, onFailure }: Trying = {}): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await work(attempt);
    } catch (error) {
      if (signal?.aborted || attempt >= waits.length || error instanceof LostFile) throw error;
      onFailure?.(error);
      await pause(waits[attempt], signal);
    }
  }
}

/** Milliseconds in which nothing at all may come before a try counts as failed. A slow connection still brings a little. */
export const STALL = 20_000;

/** One try for a file, however long it takes as long as it moves. */
async function take(url: string, cache: RequestCache, wanted?: AbortSignal): Promise<Blob> {
  const stop = new AbortController();
  const leave = (): void => stop.abort(wanted?.reason);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const moved = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(new Error(`${url}: nothing came for ${STALL / 1000} s`)), STALL);
  };
  wanted?.addEventListener('abort', leave, { once: true });
  try {
    moved();
    const response = await fetch(url, { signal: stop.signal, cache });
    const problem = `${url}: ${response.status}`;
    // After a release the files of the one before are gone for good.
    if (response.status === 404 || response.status === 410) throw new LostFile(problem);
    if (!response.ok) throw new Error(problem);
    const parts: BlobPart[] = [];
    const reader = response.body?.getReader();
    for (let next = await reader?.read(); reader && next && !next.done; next = await reader.read()) {
      parts.push(next.value);
      moved();
    }
    return new Blob(parts, { type: response.headers.get('content-type') ?? '' });
  } finally {
    clearTimeout(timer);
    wanted?.removeEventListener('abort', leave);
  }
}

/** The whole file, or an error once three tries have failed, at once where there is no such file. A connection that breaks off or falls silent half way counts as a failure. */
export const fetchFile = (url: string, trying: Trying = {}): Promise<Blob> => again(
  // A broken answer may be in the browser cache, so later tries go past it.
  (attempt) => take(url, attempt ? 'reload' : 'default', trying.signal), trying).catch((error: unknown) => {
  if (trying.signal?.aborted || error instanceof LostFile) throw error;
  throw new LostFile(`${url} did not arrive`, { cause: error });
});

export const fetchJson = async <T>(url: string, trying?: Trying): Promise<T> => JSON.parse(await (await fetchFile(url, trying)).text()) as T;
