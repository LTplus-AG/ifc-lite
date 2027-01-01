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
  comment: 'This file contains a comment whose closing `*/` is split, for example by a line break. '
    + 'This check does not support that yet. The file was therefore not fully checked. That says nothing about its quality. '
    + 'Write `*/` without anything in between, and check the file again.',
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

/** {@link ambiguityOf} for a parsed model. Bytes that are not a STEP file, such as IFCX, never stay open here. */
export function sourceAmbiguity(source: { readonly byteLength?: number; slice?(start: number, end: number): Uint8Array }): Ambiguity | undefined {
  const size = source.byteLength ?? 0;
  if (!source.slice || !new TextDecoder('latin1').decode(source.slice(0, Math.min(size, 1024))).includes('ISO-10303-21')) return undefined;
  const blocks = function* () {
    for (let start = 0; start < size; start += BLOCK_BYTES) yield source.slice!(start, Math.min(start + BLOCK_BYTES, size));
  };
  return ambiguityOf(blocks());
}
