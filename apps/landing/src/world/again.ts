/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Second and third chances for a shaky connection. */

/** Milliseconds before the second and the third try. */
export const WAITS: readonly number[] = [400, 1500];

/** What has had all its time already: `again` does not try whatever needed it once more. */
export class GivenUp extends Error {
  override name = 'GivenUp';
}

/** Whether this only says that nobody wants it any more: the visitor has left the level, or the page is closed. */
export const isLeft = (error: unknown): boolean => error instanceof DOMException && error.name === 'AbortError';

/** A file that three tries did not bring, or that the server says is not there. */
export class LostFile extends GivenUp {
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
      if (signal?.aborted || attempt >= waits.length || error instanceof GivenUp) throw error;
      onFailure?.(error);
      await pause(waits[attempt], signal);
    }
  }
}

/** Milliseconds in which nothing at all may come before a try counts as failed. A slow connection still brings a little. */
export const STALL = 20_000;

/**
 * Every file that is on its way, each with what puts its limit off. News of one is news for all: a server sends many
 * files one after the other, so on a slow line most of them get nothing for a long time and are only waiting their turn.
 * What comes on another way, such as the engine in its worker, has to be told here, for it fills the same line.
 */
const coming = new Set<() => void>();
export const news = (): void => { for (const putOff of coming) putOff(); };

/** One try for a file, however long it takes as long as the connection brings something. */
async function take(url: string, cache: RequestCache, wanted?: AbortSignal): Promise<Blob> {
  const stop = new AbortController();
  const leave = (): void => stop.abort(wanted?.reason);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const putOff = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(new Error(`${url}: nothing came for ${STALL / 1000} s`)), STALL);
  };
  wanted?.addEventListener('abort', leave, { once: true });
  coming.add(putOff);
  try {
    putOff();
    const response = await fetch(url, { signal: stop.signal, cache });
    news();
    const problem = `${url}: ${response.status}`;
    // After a release the files of the one before are gone for good.
    if (response.status === 404 || response.status === 410) throw new LostFile(problem);
    if (!response.ok) throw new Error(problem);
    const parts: BlobPart[] = [];
    const reader = response.body?.getReader();
    for (let next = await reader?.read(); reader && next && !next.done; next = await reader.read()) {
      parts.push(next.value);
      news();
    }
    return new Blob(parts, { type: response.headers.get('content-type') ?? '' });
  } finally {
    coming.delete(putOff);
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
