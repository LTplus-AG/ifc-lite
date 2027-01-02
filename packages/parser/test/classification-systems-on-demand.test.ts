/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tests for extractClassificationSystemsOnDemand — the cheap, exact,
 * per-model listing of distinct IfcClassification system names (as opposed
 * to extractClassificationsOnDemand, which resolves classifications for a
 * single entity by walking the reference chain).
 */

import { describe, it, expect } from 'vitest';
import { extractClassificationSystemsOnDemand } from '../src/columnar-parser.js';
import type { IfcDataStore } from '../src/columnar-parser.js';
import { buildIfcxDataStore, EMPTY_SOURCE_BYTES, parseFederatedIfcx, parseIfcx } from '../src/index.js';
import type { EntityRef } from '../src/types.js';

/** Helper: build a minimal IfcDataStore from STEP lines (mirrors the
 * on-demand-classification-material.test.ts helper). */
function buildStoreFromStep(lines: string[]): IfcDataStore {
  const text = lines.join('\n');
  const source = new TextEncoder().encode(text);

  const byId = new Map<number, EntityRef>();
  const byType = new Map<string, number[]>();

  // EntityExtractor reads ref.byteOffset/byteLength as UTF-8 byte ranges
  // into `source` (a Uint8Array), so this fixture must compute them in
  // bytes -- not JS string length/indexOf, which count UTF-16 code units
  // and silently misalign every entity after a non-ASCII line.
  let byteOffset = 0;
  for (const line of lines) {
    const lineBytes = new TextEncoder().encode(line);
    const match = line.match(/^#(\d+)\s*=\s*(\w+)\(/);
    if (match) {
      const expressId = parseInt(match[1], 10);
      const type = match[2];

      const ref: EntityRef = {
        expressId,
        type,
        byteOffset,
        byteLength: lineBytes.byteLength,
        lineNumber: 1,
      };

      byId.set(expressId, ref);
      const typeUpper = type.toUpperCase();
      let typeList = byType.get(typeUpper);
      if (!typeList) {
        typeList = [];
        byType.set(typeUpper, typeList);
      }
      typeList.push(expressId);
    }

    // +1 for the '\n' joining this line to the next.
    byteOffset += lineBytes.byteLength + 1;
  }

  return {
    source,
    entityIndex: { byId, byType },
  } as unknown as IfcDataStore;
}

describe('extractClassificationSystemsOnDemand', () => {
  it('returns an empty array when the model has no IfcClassification entities', () => {
    const store = buildStoreFromStep([
      `#10=IFCWALL('guid',$,$,$,$,$,$,$,$);`,
    ]);
    expect(extractClassificationSystemsOnDemand(store)).toEqual({ names: [], unresolved: false });
  });

  it('surfaces ALL classification systems present, not just the first', () => {
    // A model carrying three systems at once — Uniclass, OmniClass, and a
    // national system (DIN 276) — must report all three, sorted.
    const lines = [
      `#10=IFCCLASSIFICATION('CSI','2015',$,'Uniclass 2015',$,$,$);`,
      `#11=IFCCLASSIFICATION('CSI','2018',$,'OmniClass',$,$,$);`,
      `#12=IFCCLASSIFICATION($,$,$,'DIN 276',$,$,$);`,
    ];
    const store = buildStoreFromStep(lines);
    expect(extractClassificationSystemsOnDemand(store)).toEqual({
      names: ['DIN 276', 'OmniClass', 'Uniclass 2015'],
      unresolved: false,
    });
  });

  it('de-duplicates repeated system names', () => {
    const lines = [
      `#10=IFCCLASSIFICATION('CSI','2015',$,'Uniclass 2015',$,$,$);`,
      `#11=IFCCLASSIFICATION('CSI','2015',$,'Uniclass 2015',$,$,$);`,
    ];
    const store = buildStoreFromStep(lines);
    expect(extractClassificationSystemsOnDemand(store)).toEqual({
      names: ['Uniclass 2015'],
      unresolved: false,
    });
  });

  it('skips IfcClassification entities with no name', () => {
    const lines = [
      `#10=IFCCLASSIFICATION($,$,$,$,$,$,$);`,
    ];
    const store = buildStoreFromStep(lines);
    expect(extractClassificationSystemsOnDemand(store)).toEqual({ names: [], unresolved: false });
  });

  it('reads the second entity correctly when an earlier line contains non-ASCII bytes', () => {
    // 'ß' is 1 UTF-16 code unit but 2 UTF-8 bytes, so a fixture that derives
    // byteOffset/byteLength from JS string length (rather than actual UTF-8
    // byte length) misaligns every entity after this line.
    const lines = [
      `#10=IFCCLASSIFICATION('CSI','2015',$,'Straße Norm',$,$,$);`,
      `#11=IFCCLASSIFICATION('CSI','2018',$,'OmniClass',$,$,$);`,
    ];
    const store = buildStoreFromStep(lines);
    expect(extractClassificationSystemsOnDemand(store)).toEqual({
      names: ['OmniClass', 'Straße Norm'],
      unresolved: false,
    });
  });

  it('signals unresolved (not "no systems") when the model has IfcClassification entities but no source bytes (#3948)', () => {
    // Server-parsed shape: entityIndex knows about the IfcClassification
    // entities (populated from the server's byType index), but `source` is
    // empty — the server never sends raw STEP bytes.
    const lines = [
      `#10=IFCCLASSIFICATION('CSI','2015',$,'Uniclass 2015',$,$,$);`,
    ];
    const store = buildStoreFromStep(lines);
    (store as unknown as { source: Uint8Array }).source = new Uint8Array(0);
    expect(extractClassificationSystemsOnDemand(store)).toEqual({
      names: [],
      unresolved: true,
    });
  });

  it('a genuinely classification-free server-parsed store reports [] with unresolved:false', () => {
    const lines = [
      `#10=IFCWALL('guid',$,$,$,$,$,$,$,$);`,
    ];
    const store = buildStoreFromStep(lines);
    (store as unknown as { source: Uint8Array }).source = new Uint8Array(0);
    expect(extractClassificationSystemsOnDemand(store)).toEqual({
      names: [],
      unresolved: false,
    });
  });

  it('discovers model-wide classification systems from IFCX-built stores without leaking an enumerable property (#16208)', async () => {
    const doc = {
      header: {
        id: 'ifcx-systems',
        ifcxVersion: 'ifcx-alpha',
        dataVersion: '1',
        author: 'test',
        timestamp: '2026-01-01T00:00:00Z',
      },
      imports: [],
      schemas: {},
      data: [
        {
          path: 'wall-1',
          attributes: {
            'bsi::ifc::class': {
              code: 'IfcWall',
              uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcWall',
            },
            'ifclite::classifications': [
              { system: 'eBKP-H', code: 'C2.1' },
              { system: 'Uniclass 2015', code: 'EF_25_10' },
            ],
          },
        },
      ],
    };
    const bytes = new TextEncoder().encode(JSON.stringify(doc));
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const parsed = await parseIfcx(buffer);
    expect(Object.prototype.hasOwnProperty.call(parsed, 'classifications')).toBe(false);
    expect(
      Object.getOwnPropertyDescriptor(parsed, Symbol.for('ifc-lite.ifcx.classifications'))
        ?.enumerable,
    ).toBe(false);
    const store = buildIfcxDataStore(parsed, buffer);

    expect(extractClassificationSystemsOnDemand(store)).toEqual({
      names: ['Uniclass 2015', 'eBKP-H'],
      unresolved: false,
    });
    expect(
      Object.getOwnPropertyDescriptor(store, Symbol.for('ifc-lite.store.ifcxClassifications'))
        ?.enumerable,
    ).toBe(false);

    // Federated IFCX composition preserves the non-enumerable carrier too.
    const federated = await parseFederatedIfcx([{ buffer, name: 'base.ifcx' }]);
    expect(Object.prototype.hasOwnProperty.call(federated, 'classifications')).toBe(false);
    const federatedStore = buildIfcxDataStore(federated, buffer);
    expect(extractClassificationSystemsOnDemand(federatedStore)).toEqual({
      names: ['Uniclass 2015', 'eBKP-H'],
      unresolved: false,
    });
  });

  it('does NOT leak uncorroborated resolvedClassifications from a server-backed tabular store (#16208)', () => {
    const serverStore = {
      source: EMPTY_SOURCE_BYTES,
      sourceKind: 'tabular',
      entityIndex: { byId: new Map(), byType: new Map() },
      resolvedClassifications: new Map([
        [10, [{ system: 'UncorroboratedSystem', identification: 'X1' }]],
      ]),
    } as unknown as IfcDataStore;

    expect(extractClassificationSystemsOnDemand(serverStore)).toEqual({
      names: [],
      unresolved: false,
    });

    // When the server index DOES corroborate IFCCLASSIFICATION entities, preserve unresolved: true (#3948).
    const corroboratedServerStore = {
      source: EMPTY_SOURCE_BYTES,
      sourceKind: 'tabular',
      entityIndex: {
        byId: new Map(),
        byType: new Map([['IFCCLASSIFICATION', [5]]]),
      },
      resolvedClassifications: new Map([
        [10, [{ system: 'Uniclass 2015', identification: 'EF_25_10' }]],
      ]),
    } as unknown as IfcDataStore;

    expect(extractClassificationSystemsOnDemand(corroboratedServerStore)).toEqual({
      names: [],
      unresolved: true,
    });
  });
});
