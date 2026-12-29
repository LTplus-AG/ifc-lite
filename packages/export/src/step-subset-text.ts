// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** Text reads of `step-subset.ts` that need no parsed record. */
import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { detectSchemaVersion, parseSourceHeader } from '@ifc-lite/parser';
import { skipStepComment } from './step-comment-skip.js';
import { skipStepTrivia } from './step-slot-grammar.js';

/** The first attribute's text when it is a string literal, read without splitting the whole body. */
export function firstStringSlot(body: string): string | null {
  const start = skipStepTrivia(body, 0);
  if (start < 0 || body[start] !== "'") return null;
  const end = stepStringLiteralEnd(body, start);
  if (end < 0) return null;
  const after = skipStepTrivia(body, end);
  return after === body.length || body[after] === ',' ? body.slice(start + 1, end - 1) : null;
}

/** The schema that FILE_SCHEMA in this header text names, or undefined when it names none. */
export function headerSchema(header: string): string | undefined {
  const bytes = new TextEncoder().encode(header);
  const parsed = parseSourceHeader(bytes);
  return parsed?.schemaIdentifiers.length ? detectSchemaVersion(bytes, parsed) : undefined;
}

/** Index after the DATA section opener, ignoring header strings and comments, or -1. */
export function findDataSection(text: string): number {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'") {
      const end = stepStringLiteralEnd(text, i);
      if (end < 0) return -1;
      i = end - 1;
    } else if (ch === '/' && text[i + 1] === '*') {
      i = skipStepComment(text, i) - 1;
    } else if (text.startsWith('DATA', i) && !/[A-Za-z0-9_]/.test(text[i - 1] ?? '')) {
      const end = skipStepTrivia(text, i + 4);
      if (text[end] === ';') return end + 1;
    }
  }
  return -1;
}
