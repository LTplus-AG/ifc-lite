/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** STEP files with characters that the checks do not support yet: they stay open as a whole. */

export type Ambiguity = 'text' | 'comment' | 'slashes' | 'zero';

/** What a person reads. A receipt cuts it, together with the label below, at 400 characters. */
export const AMBIGUITY_REASONS: Record<Ambiguity, string> = {
  text: 'This file writes a special character, such as "§", in a form of the old spelling (`\\S\\`) that this check does not support yet. '
    + 'The file was therefore not fully checked. That says nothing about its quality. '
    + 'Write the character in the newer spelling, for example `\\X2\\00A7\\X0\\` for "§", and check the file again.',
  comment: 'This file contains `*` and `/` with only line breaks or special characters between them. '
    + 'This check does not support that yet. The file was therefore not fully checked. That says nothing about its quality. '
    + 'If they close a comment, write `*/` without anything in between. Otherwise add a space between them, and check the file again.',
  slashes: 'This file contains the characters `/*/`. This check does not support them yet. '
    + 'The file was therefore not fully checked. That says nothing about its quality. '
    + 'If they start a comment, put a space after `/*`, and check the file again.',
  zero: 'This file contains a zero byte (NUL). The file was therefore not fully checked. '
    + 'Export the file again, and check the new file.',
};

/** What the checks without the verified programs say. They can also name the way out for a text, because they read it. */
export const OPEN_FILE_REASONS: Record<Ambiguity, string> = {
  ...AMBIGUITY_REASONS,
  slashes: AMBIGUITY_REASONS.slashes + ' If it is part of a text, such as a web address, write `/\\X\\2A/` in the file instead.',
};

/**
 * Searches all bytes, wherever they stand, for `\S\'`, for `*` and `/` with something between them, for a slash,
 * a star and a slash in a row, and for a zero byte. Only bytes outside 0x20 to 0x7E count as something between. The first
 * place in the file gives the reason. One pass, so linear in the size of the file. The blocks are read as one text.
 */
export function ambiguityOf(source: string | Uint8Array | Iterable<Uint8Array>): Ambiguity | undefined {
  // `text`: how many signs of `\S\'` are read. `star`: 1 behind `*`, 2 when other bytes followed it, 3 behind `/*`.
  let text = 0, star = 0, before = 0;
  const blocks = typeof source === 'string' ? [new TextEncoder().encode(source)] : source instanceof Uint8Array ? [source] : source;
  for (const block of blocks) {
    for (let i = 0; i < block.length; i++) {
      const byte = block[i];
      if (byte < 0x20 || byte > 0x7e) {
        if (byte === 0) return 'zero';
        if (star) star = 2;
        before = byte;
        continue;
      }
      if (byte === 0x27 && text === 3) return 'text';
      if (byte === 0x5c) text = text === 2 ? 3 : 1;
      else text = byte === 0x53 && (text === 1 || text === 3) ? 2 : 0;
      if (byte === 0x2f && star > 1) return star === 2 ? 'comment' : 'slashes';
      star = byte !== 0x2a ? 0 : before === 0x2f ? 3 : 1;
      before = byte;
    }
  }
  return undefined;
}

const BLOCK_BYTES = 1 << 20;

interface Source {
  readonly byteLength?: number;
  slice?(start: number, end: number): Uint8Array;
  decodeUtf8?(start: number, end: number): string;
}

// Match the parser's ZIP magic and @ifc-lite/ifcx detectFormat. Unknown
// prefixes still need checking, including STEP after long leading comments.
function otherFormat(bytes: Uint8Array): boolean {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4) return true;
  if (bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46) return true;
  const start = new TextDecoder().decode(bytes.slice(0, 100)).trim();
  if (start.startsWith('3D Geometry File Format ')) return true;
  if (start.startsWith('{')) {
    const after = start.slice(1).trimStart();
    return after.length === 0 || after.startsWith('"') || after.startsWith('}');
  }
  return false;
}

/** Check a parsed STEP source, including readers that only provide decoded blocks. */
export function sourceAmbiguity(source: Source, options?: { step?: boolean }): Ambiguity | undefined {
  const size = source.byteLength ?? Infinity;
  const blocks = function* () {
    const encoder = new TextEncoder();
    for (let start = 0; start < size;) {
      const end = Math.min(start + BLOCK_BYTES, size);
      if (end <= start) return;
      const bytes = source.slice ? source.slice(start, end) : encoder.encode(source.decodeUtf8?.(start, end));
      if (!bytes.length || (start === 0 && !options?.step && otherFormat(bytes))) return;
      yield bytes;
      start += source.slice ? bytes.length : end - start;
    }
  };
  return ambiguityOf(blocks());
}
