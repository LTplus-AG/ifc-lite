/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { getEntitiesIfc2x3, getEntitiesIfc4x3 } from '@ifc-lite/data';
import {
  extractPrepassSpanLists,
  PREPASS_CLASS_CODE_MASK,
  PREPASS_CLASS_STYLED_ITEM,
  PREPASS_CLASS_INDEXED_COLOUR_MAP,
  PREPASS_CLASS_MATERIAL_DEF_REPR,
  PREPASS_CLASS_REL_ASSOCIATES_MATERIAL,
  PREPASS_CLASS_REL_VOIDS,
  PREPASS_CLASS_REL_FILLS,
  PREPASS_CLASS_REL_AGGREGATES,
} from './geometry-parallel.js';
import * as routing from './prepass-routing.js';

/** Flag bits the producer composes ON TOP of a named code (Rust side). */
const FLAG_GEOMETRY_JOB = 0x80;
const FLAG_TYPE_CANDIDATE = 0x40;

/** Build the four stitched columns for `n` records with the given classes. */
function columns(classes: number[]) {
  const n = classes.length;
  const ids = new Uint32Array(n);
  const starts = new Uint32Array(n);
  const lengths = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    ids[i] = 100 + i;
    starts[i] = 1000 + i * 10;
    lengths[i] = 5 + i;
  }
  return { classes: new Uint8Array(classes), ids, starts, lengths };
}

/** The `(id, start, length)` triples in a span list, as plain arrays. */
function triples(spans: Uint32Array): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < spans.length; i += 3) out.push([spans[i], spans[i + 1], spans[i + 2]]);
  return out;
}

describe('extractPrepassSpanLists (prepass class byte -> span lists)', () => {
  it('keeps a record whose class carries a FLAG bit alongside the named code', () => {
    // The producer defines the class byte as a named code in the low bits PLUS
    // flag bits, so `0x80 | 4` is still a styled item. Comparing the raw byte
    // drops it silently (`spanLists.get(132)` is undefined) — mask first.
    const c = columns([FLAG_GEOMETRY_JOB | PREPASS_CLASS_STYLED_ITEM]);
    const spans = extractPrepassSpanLists(c.classes, c.ids, c.starts, c.lengths);
    expect(triples(spans.get(PREPASS_CLASS_STYLED_ITEM)!)).toEqual([[100, 1000, 5]]);
  });

  it('keeps flagged records for every host-consumed class, in file order', () => {
    const kinds = [
      PREPASS_CLASS_STYLED_ITEM,
      PREPASS_CLASS_INDEXED_COLOUR_MAP,
      PREPASS_CLASS_MATERIAL_DEF_REPR,
      PREPASS_CLASS_REL_ASSOCIATES_MATERIAL,
      PREPASS_CLASS_REL_VOIDS,
      PREPASS_CLASS_REL_FILLS,
      PREPASS_CLASS_REL_AGGREGATES,
      routing.PREPASS_CLASS_REL_DEFINES_BY_TYPE,
    ];
    // Two records per class: one plain, one carrying both flag bits.
    const c = columns(kinds.flatMap((k) => [k, FLAG_GEOMETRY_JOB | FLAG_TYPE_CANDIDATE | k]));
    const spans = extractPrepassSpanLists(c.classes, c.ids, c.starts, c.lengths);
    for (let k = 0; k < kinds.length; k++) {
      const list = spans.get(kinds[k]) ?? new Uint32Array(0);
      expect(list.length).toBe(6); // 2 records x 3 columns, exact-size
      // File order: the plain record (index 2k) precedes the flagged one.
      expect(triples(list).map((t) => t[0])).toEqual([100 + 2 * k, 101 + 2 * k]);
    }
  });

  it('keeps plain unflagged records in their own list and nowhere else', () => {
    const c = columns([PREPASS_CLASS_STYLED_ITEM, PREPASS_CLASS_REL_VOIDS]);
    const spans = extractPrepassSpanLists(c.classes, c.ids, c.starts, c.lengths);
    expect(triples(spans.get(PREPASS_CLASS_STYLED_ITEM)!)).toEqual([[100, 1000, 5]]);
    expect(triples(spans.get(PREPASS_CLASS_REL_VOIDS)!)).toEqual([[101, 1010, 6]]);
    expect(spans.get(PREPASS_CLASS_INDEXED_COLOUR_MAP)!.length).toBe(0);
  });

  it('excludes records whose MASKED code is not one the host consumes', () => {
    // 0 none, 2 project, 3 site, 11 mapped item, 13 material layer
    // set — plus the same codes carrying flag bits, and a
    // pure-flag byte. None of these may reach a host span list.
    // Bits 0x10 and 0x20 belong to the code, not the flags: with one set, the
    // code of a listed class is some other class, and a narrower mask would
    // file it as the listed one.
    const wider = [PREPASS_CLASS_STYLED_ITEM | 0x10, PREPASS_CLASS_REL_VOIDS | 0x20];
    const excluded = [0, 2, 3, 11, 13, ...wider].flatMap((k) => [k, FLAG_GEOMETRY_JOB | k]);
    const c = columns([...excluded, FLAG_GEOMETRY_JOB, FLAG_TYPE_CANDIDATE]);
    const spans = extractPrepassSpanLists(c.classes, c.ids, c.starts, c.lengths);
    for (const [, list] of spans) expect(list.length).toBe(0);

    // Again with ONE styled record, placed last: a consumer that funnelled
    // unrecognised codes into a list would fill the styled slots ahead of the
    // real record (whose triple would then be silently dropped on overflow).
    const withStyled = columns([...excluded, PREPASS_CLASS_STYLED_ITEM]);
    const spans2 = extractPrepassSpanLists(
      withStyled.classes,
      withStyled.ids,
      withStyled.starts,
      withStyled.lengths,
    );
    const last = excluded.length;
    expect(triples(spans2.get(PREPASS_CLASS_STYLED_ITEM)!)).toEqual([
      [withStyled.ids[last], withStyled.starts[last], withStyled.lengths[last]],
    ]);
    for (const [k, list] of spans2) {
      if (k !== PREPASS_CLASS_STYLED_ITEM) expect(list.length).toBe(0);
    }
  });
});

// The class codes above restate the Rust producer's constants, so ask the
// producer: scan real records with the real engine and see which list the host
// files each one under. Never a mock. Skips when the engine is not built
// (`bash scripts/build-wasm.sh`), which CI always does before these tests.
// The whole boundary, both ways, runs under `pnpm test:wasm-contract`.
const WASM = fileURLToPath(new URL('../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url));

interface ShardScanEngine {
  scanEntityIndexShard(content: Uint8Array, start: number, end: number): {
    ids: Uint32Array; starts: Uint32Array; lengths: Uint32Array; classes: Uint8Array;
  };
  free(): void;
}

describe.skipIf(!existsSync(WASM))('prepass class constants match what the Rust shard scan emits', () => {
  let api: ShardScanEngine | undefined;
  beforeAll(async () => {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(WASM) });
    api = new wasm.IfcAPI();
  });
  afterAll(() => api?.free());

  /** Scan one empty record per keyword; record `n` (from 1) is `keywords[n - 1]`. */
  function scan(keywords: string[]) {
    if (!api) throw new Error('wasm engine not initialised');
    const bytes = new TextEncoder().encode(
      `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n${keywords.map((k, i) => `#${i + 1}=${k}();`).join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`,
    );
    const shard = api.scanEntityIndexShard(bytes, 0, bytes.length);
    expect(shard.classes).toHaveLength(keywords.length);
    return shard;
  }

  const HOST_KEYWORDS: Array<[string, number]> = [
    ['IFCSTYLEDITEM', PREPASS_CLASS_STYLED_ITEM],
    ['IFCINDEXEDCOLOURMAP', PREPASS_CLASS_INDEXED_COLOUR_MAP],
    ['IFCMATERIALDEFINITIONREPRESENTATION', PREPASS_CLASS_MATERIAL_DEF_REPR],
    ['IFCRELASSOCIATESMATERIAL', PREPASS_CLASS_REL_ASSOCIATES_MATERIAL],
    ['IFCRELVOIDSELEMENT', PREPASS_CLASS_REL_VOIDS],
    ['IFCRELFILLSELEMENT', PREPASS_CLASS_REL_FILLS],
    ['IFCRELAGGREGATES', PREPASS_CLASS_REL_AGGREGATES],
    ['IFCRELDEFINESBYTYPE', routing.PREPASS_CLASS_REL_DEFINES_BY_TYPE],
  ];

  it.each(HOST_KEYWORDS)('%s is filed under its own list, and only there', (keyword, code) => {
    const shard = scan(['IFCWALL', keyword, 'IFCPROJECT']);
    const spans = extractPrepassSpanLists(shard.classes, shard.ids, shard.starts, shard.lengths);
    expect(spans.has(code)).toBe(true);
    for (const [listed, list] of spans) {
      expect(triples(list)).toEqual(listed === code ? [[2, shard.starts[1], shard.lengths[1]]] : []);
    }
  });

  it('gives every schema keyword a bare code within the mask, or flags alone', () => {
    // A code outside PREPASS_CLASS_CODE_MASK would be cut to another class by
    // both consumers. Asked of every keyword a file can carry, so a code the
    // host does not know yet is checked too. The records have no
    // Representation, so no instance-level flag is due on any of them.
    const keywords = [...new Set([...getEntitiesIfc2x3(), ...getEntitiesIfc4x3()].map((e) => e.name.toUpperCase()))];
    expect(keywords.length).toBeGreaterThan(700);
    const { classes } = scan(keywords);
    const named = new Map<number, string[]>();
    keywords.forEach((keyword, i) => {
      const code = classes[i] & PREPASS_CLASS_CODE_MASK;
      if (code === 0) return; // flags alone
      expect(classes[i], `${keyword} carries bits outside the mask`).toBe(code);
      named.set(code, [...(named.get(code) ?? []), keyword]);
    });
    // And no other keyword shares a code with one of the host's lists.
    for (const [keyword, code] of HOST_KEYWORDS) expect(named.get(code)).toEqual([keyword]);
  });
});
