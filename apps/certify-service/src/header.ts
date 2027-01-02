/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reads the view definition from `FILE_DESCRIPTION`. It is shown for information and decides nothing. */

const HEADER_LIMIT = 64 * 1024;
/** Comments and strings are whole tokens, so neither can hide or fake the others. */
const TOKEN = /\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|[A-Za-z_]+|[^\s]/g;

export function headerViewDefinition(source: Uint8Array): string | null {
  const header = Buffer.from(source.buffer, source.byteOffset, Math.min(source.byteLength, HEADER_LIMIT)).toString('latin1');
  let inside = false;
  for (const [token] of header.matchAll(TOKEN)) {
    if (/^ENDSEC$/i.test(token)) return null;
    if (/^FILE_DESCRIPTION$/i.test(token)) inside = true;
    else if (inside && token === ';') return null;
    else if (inside && token.startsWith("'")) {
      const view = /ViewDefinition\s*\[([^\]]*)\]/i.exec(token)?.[1].trim();
      if (view) return view.slice(0, 200);
    }
  }
  return null;
}
