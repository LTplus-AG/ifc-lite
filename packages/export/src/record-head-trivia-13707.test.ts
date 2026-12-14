/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A comment in a record head may hold a `(` (#13707). Each reader below used
 * to take the first `(` byte as the argument list's opener.
 */

import { describe, expect, it } from 'vitest';
import type { IfcDataStore } from '@ifc-lite/parser';
import { getVisibleEntityIds } from './reference-collector.js';
import { findOuterArgs } from './step-outer-args.js';
import { parseStepAttributeToken } from './merged-spatial-unify.js';

/** Each head shape, with `TYPE` and `ARGS` filled in by the caller. */
const HEADS = [
  '#8 /* ( */ = TYPE(ARGS);',
  "#8 = /* ( it's */ TYPE(ARGS);",
  "#8 = TYPE /* ( it's */ (ARGS);",
  "#8=TYPE/* ( it's */(ARGS);",
];
const fill = (head: string, type: string, args: string) => head.replace('TYPE', type).replace('ARGS', args);

describe('reference-collector opening propagation (#13707)', () => {
  it.each(HEADS)('%s', (head) => {
    const lines: Array<[number, string, string]> = [
      [10, 'IFCWALL', "#10=IFCWALL('w',$,$,$,$,$,$,$);"],
      [20, 'IFCOPENINGELEMENT', "#20=IFCOPENINGELEMENT('o',$,$,$,$,$,$,$);"],
      [8, 'IFCRELVOIDSELEMENT', fill(head, 'IFCRELVOIDSELEMENT', "'r',$,$,$,#10,#20")],
    ];
    const bytes = new TextEncoder().encode(lines.map((l) => l[2]).join(''));
    const byId = new Map<number, { type: string; byteOffset: number; byteLength: number }>();
    let at = 0;
    for (const [id, type, text] of lines) {
      byId.set(id, { type, byteOffset: at, byteLength: text.length });
      at += text.length;
    }
    const byType = new Map(lines.map(([id, type]) => [type, [id]]));
    const store = { source: bytes, entityIndex: { byId, byType } } as unknown as IfcDataStore;
    const { hiddenProductIds } = getVisibleEntityIds(store, new Set([10]), null);
    expect(hiddenProductIds.has(20)).toBe(true);
  });
});

describe('findOuterArgs (#13707)', () => {
  it.each(HEADS)('%s', (head) => {
    const line = fill(head, 'IFCX', '1.,(2.)');
    expect(findOuterArgs(line)).toEqual({ open: line.lastIndexOf('(1.'), close: line.lastIndexOf(')') });
  });
});

describe('parseStepAttributeToken (#13707)', () => {
  it.each(HEADS)('%s', (head) => {
    expect(parseStepAttributeToken(fill(head, 'IFCX', "'a','b'"), 1)).toBe("'b'");
  });
});
