/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { ColumnarParser } from './columnar-parser.js';
import { StepTokenizer } from './tokenizer.js';
import { extractMaterialPropertiesForMaterialId } from './on-demand-extractors.js';
import type { MaterialPropertiesView } from './on-demand-extractors.js';

async function parse(step: string) {
  const source = new TextEncoder().encode(step);
  const refs = [...new StepTokenizer(source).scanEntitiesFast()].map((ref) => ({
    expressId: ref.expressId,
    type: ref.type,
    byteOffset: ref.offset,
    byteLength: ref.length,
    lineNumber: ref.line,
  }));
  return new ColumnarParser().parseLite(source.buffer.slice(0), refs, {});
}

const prefix = `ISO-10303-21;HEADER;FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');FILE_NAME('test.ifc','2026-01-01T00:00:00',('a'),('a'),'','', '');FILE_SCHEMA(('IFC4'));ENDSEC;DATA;
#1=IFCMATERIAL('Concrete',$,$);
`;
const suffix = `ENDSEC;END-ISO-10303-21;`;

function view(
  newRows: Array<{ expressId: number; type: string; attributes: unknown[] }> = [],
  deleted = new Set<number>(),
  positional = new Map<number, Map<number, unknown>>(),
  named = new Map<number, Array<{ name: string; value: string }>>(),
): MaterialPropertiesView {
  const rows = new Map(newRows.map((row) => [row.expressId, row]));
  return {
    isDeleted: (id) => deleted.has(id),
    getNewEntities: () => newRows,
    getNewEntity: (id) => rows.get(id) ?? null,
    getPositionalMutationsForEntity: (id) => positional.get(id) ?? null,
    getAttributeMutationsForEntity: (id) => named.get(id) ?? [],
  };
}

describe('material-property reverse index uses effective entities (#5236)', () => {
  it('preserves the source STEP fallback name when the material-property Name is empty', async () => {
    const store = await parse(prefix + `#2=IFCMATERIALPROPERTIES($,$,(#3),#1);
#3=IFCPROPERTYSINGLEVALUE('Density',$,IFCREAL(2300.),$);
` + suffix);
    const result = extractMaterialPropertiesForMaterialId(store, 1);
    expect(result[0]?.psets[0]?.name).toBe('IFCMATERIALPROPERTIES');
  });

  it('includes a session-created material-property row and its created simple property', async () => {
    const store = await parse(prefix + suffix);
    const result = extractMaterialPropertiesForMaterialId(store, 1, view([
      { expressId: 2, type: 'IFCMATERIALPROPERTIES', attributes: ['Live Pset', null, [3], 1] },
      { expressId: 3, type: 'IFCPROPERTYSINGLEVALUE', attributes: ['Density', null, ['IFCREAL', 2400], null] },
    ]));
    expect(result[0]?.psets).toEqual([
      { name: 'Live Pset', properties: [{ name: 'Density', type: 1, value: 2400, dataType: 'IFCREAL' }] },
    ]);
  });

  it('omits a tombstoned source material-property row', async () => {
    const store = await parse(prefix + `#2=IFCMATERIALPROPERTIES('Source Pset',$,(#3),#1);
#3=IFCPROPERTYSINGLEVALUE('Density',$,IFCREAL(2300.),$);
` + suffix);
    const result = extractMaterialPropertiesForMaterialId(store, 1, view([], new Set([2])));
    expect(result).toEqual([]);
  });

  it('reads live named and positional edits on source material properties', async () => {
    const store = await parse(prefix + `#2=IFCMATERIALPROPERTIES('Source Pset',$,(#3),#1);
#3=IFCPROPERTYSINGLEVALUE('Density',$,IFCREAL(2300.),$);
` + suffix);
    const result = extractMaterialPropertiesForMaterialId(store, 1, view([], new Set(),
      new Map([[3, new Map([[2, ['IFCREAL', 2550]]])]]),
      new Map([[2, [{ name: 'Name', value: 'Edited Pset' }]]]),
    ));
    expect(result[0]?.psets).toEqual([
      { name: 'Edited Pset', properties: [{ name: 'Density', type: 1, value: 2550, dataType: 'IFCREAL' }] },
    ]);
  });
});

it('does not reject a repaired material NominalValue because its old source was a reference (#16153)', async () => {
  const store = await parse(prefix + `#2=IFCMATERIALPROPERTIES('Source Pset',$,(#3),#1);
#3=IFCPROPERTYSINGLEVALUE('Density',$,#999,$);
` + suffix);
  const edited = view([], new Set(), new Map([[3, new Map([[2, 2500]])]]));
  const material = extractMaterialPropertiesForMaterialId(store, 1, edited);
  expect(material[0].psets[0].properties[0]).toMatchObject({ name: 'Density', value: 2500 });
  expect(extractMaterialPropertiesForMaterialId(store, 1)[0].psets[0].properties[0].value).toBeNull();
});

const nestedMaterial = prefix + `#2=IFCMATERIALPROPERTIES('Source Pset',$,(#4),#1);
#3=IFCPROPERTYSINGLEVALUE('Density',$,#999,$);
#4=IFCCOMPLEXPROPERTY('Physical',$,'Properties',(#3));
` + suffix;

it('reads a nested material repair first without warning, then reports the original once (#16153)', async () => {
  const store = await parse(nestedMaterial);
  const partial = {
    isDeleted: () => false,
    getNewEntities: () => [],
    getPositionalMutationsForEntity: (id: number) => id === 3 ? new Map([[2, 2500]]) : null,
  };
  const physical = (edits?: MaterialPropertiesView) =>
    extractMaterialPropertiesForMaterialId(store, 1, edits)[0].psets[0].properties[0];
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    expect(physical(partial)).toMatchObject({
      value: 'Density: 2500', members: [{ name: 'Density', value: 2500 }],
    });
    expect(warnings).not.toHaveBeenCalled();
    expect(physical().members?.[0]).toMatchObject({ name: 'Density', value: null });
    expect(physical(partial).members?.[0].value).toBe(2500);
    expect(physical().members?.[0].value).toBeNull();
    expect(warnings.mock.calls.map(call => call.join(' '))).toEqual([expect.stringMatching(/#3.*Density.*#999/)]);
  } finally {
    warnings.mockRestore();
  }
});

it('keeps the bad target on rename, drops it on replacement and respects nested deletion (#16153)', async () => {
  const store = await parse(nestedMaterial);
  const member = (edits?: MaterialPropertiesView) =>
    extractMaterialPropertiesForMaterialId(store, 1, edits)[0].psets[0].properties[0].members?.[0];
  const named = (name: string, value: string) => view([], new Set(), new Map(), new Map([[3, [{ name, value }]]]));
  expect(member()?.value).toBeNull();
  expect(member(named('Name', 'Mass density'))).toMatchObject({ name: 'Mass density', value: null });
  expect(member(named('NominalValue', 'corrected'))?.value).toBe('corrected');
  expect(member(view([], new Set(), new Map([[3, new Map([[2, 999]])]])))?.value).toBe(999);
  expect(member(view([], new Set([3])))).toBeUndefined();
  expect(member()?.value).toBeNull();
});

it('does not rescan snapshot rows for each nested material property (#16153)', async () => {
  const children = Array.from({ length: 1000 }, (_, i) => i + 10);
  const store = await parse(prefix + `#2=IFCMATERIALPROPERTIES('Source Pset',$,(#4),#1);
#4=IFCCOMPLEXPROPERTY('Physical',$,'Properties',(${children.map(id => '#' + id).join(',')},#2000));
${children.map(id => `#${id}=IFCPROPERTYSINGLEVALUE('P${id}',$,IFCINTEGER(${id}),$);`).join('\n')}
` + suffix);
  let accesses = 0;
  const unrelated = Array.from({ length: 10000 }, (_, i) => ({
    get expressId() { accesses++; return 3000 + i; },
    type: 'IFCWALL',
  }));
  const rows = [...unrelated, { expressId: 2000, type: 'IFCPROPERTYSINGLEVALUE', attributes: ['Added', null, 42, null] }];
  const snapshot = { isDeleted: () => false, getNewEntities: () => rows };
  const physical = extractMaterialPropertiesForMaterialId(store, 1, snapshot)[0].psets[0].properties[0];
  expect(physical.members).toHaveLength(children.length + 1);
  expect(physical.members?.at(-1)).toMatchObject({ name: 'Added', value: 42 });
  // Two passes for class membership and enumeration, then at most one per
  // reader for material leaves, the property index and the display name.
  expect(accesses).toBeLessThanOrEqual(5 * unrelated.length);
});
