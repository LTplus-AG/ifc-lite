/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Fetches a file and calls `alive` for every piece that comes, so that whoever waits can tell slow from stuck. */
export async function download(url: string, alive: () => void): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return heard(response, alive);
}

/** The same response, with a sign of life for every piece of it. */
export function heard(response: Response, alive: () => void): Response {
  if (!response.body) return response;
  const pieces = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(piece, into) {
      alive();
      into.enqueue(piece);
    },
  });
  // The engine is compiled while it comes, if the type says what it is.
  return new Response(response.body.pipeThrough(pieces), { headers: { 'content-type': response.headers.get('content-type') ?? '' } });
}
