/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { extractPropertiesOnDemand, extractTypeEntityOwnProperties } from '@ifc-lite/parser';
import { loadIfcBytes } from '../loader.js';
import { mutateCommand } from './mutate.js';
import { directlyOwnedSetNames, schemas, source } from './test-fixtures/type-mutation.js';

const shared = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0aaaaaaaaaaaaaaaaaaaaa',$,'East',$,$,$,$,$,.NOTDEFINED.);
#2=IFCWALL('0bbbbbbbbbbbbbbbbbbbbb',$,'West',$,$,$,$,$,.NOTDEFINED.);
#3=IFCPROPERTYSET('0ccccccccccccccccccccc',$,'Common','Details',(#5,#6));
#4=IFCRELDEFINESBYPROPERTIES('0ddddddddddddddddddddd',$,$,$,(#1,#2),#3);
#5=IFCPROPERTYLISTVALUE('Codes','Approved',(IFCLABEL('A'),IFCLABEL('B')),$);
#6=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(35.),#7);
#7=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
ENDSEC;
END-ISO-10303-21;`;

async function run(bytes: string | Uint8Array, ...args: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-rename-'));
  try {
    const input = join(dir, 'input.ifc');
    const output = join(dir, 'output.ifc');
    await writeFile(input, bytes);
    const selection = args.includes('--type') ? [] : ['--id', '1'];
    await mutateCommand([input, ...selection, ...args, '--out', output]);
    const result = await readFile(output);
    return { store: await loadIfcBytes(result, 'renamed'), step: result.toString() };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('mutate --rename through STEP export and reparse', () => {
  it('detaches only the selected owner and preserves the original IFC member records', async () => {
    // #13362: a shared export error could corrupt both owners identically.
    const input = await loadIfcBytes(new TextEncoder().encode(shared), 'source');
    const [original] = extractPropertiesOnDemand(input, 1);
    const { store, step } = await run(shared, '--rename', 'Common=Info',
      '--rename', "Info.Codes=Info.Owner's codes", '--rename', 'Info.Width=Dimensions.Width');
    const edited = extractPropertiesOnDemand(store, 1);
    const other = extractPropertiesOnDemand(store, 2);
    expect(other).toEqual([original]);
    expect(edited.map(s => s.name).sort()).toEqual(['Dimensions', 'Info']);
    const info = edited.find(s => s.name === 'Info');
    expect(info?.globalId).not.toBe(original.globalId);
    expect(info?.properties).toEqual([{ ...original.properties[0], name: "Owner's codes" }]);
    expect(edited.find(s => s.name === 'Dimensions')?.properties).toEqual([original.properties[1]]);
    expect(step).toContain("IFCPROPERTYLISTVALUE('Owner''s codes','Approved',(IFCLABEL('A'),IFCLABEL('B')),$)");
    // Independent of the comparison above: the unselected owner keeps the source Width record and its Unit.
    expect(step).toContain("#6=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(35.),#7);");
    expect(step).toMatch(/#3=IFCPROPERTYSET\('0c{21}',\$,'Common','Details',\(#5,#6\)\);/);
    expect(step).toMatch(/#7=IFCSIUNIT\(\*,\.LENGTHUNIT\.,\.MILLI\.,\.METRE\.\);/);
    expect(step).toContain("'Info','Details'");
  });

  it('keeps the type as owner, preserves its quantity set and drops a vacated source', async () => {
    const { store } = await run(source(schemas[1]), '--rename', 'Pset_TestType=Safety',
      '--rename', 'Safety.FireRating=Spec.Rating', '--rename', 'Safety.Code=Spec.Code');
    expect(directlyOwnedSetNames(store)).toEqual(['Qto_TestType', 'Spec']);
    expect(extractTypeEntityOwnProperties(store, 1)[0].properties.map(p => [p.name, p.value]))
      .toEqual([['Rating', 'EI60'], ['Code', 'TYPE-001']]);
  });

  it('preserves an unshared set identity and applies --set to the new path', async () => {
    const { store } = await run(source(schemas[1]), '--rename', 'Pset_TestType=Spec', '--set', 'Spec.Code=Updated');
    expect(directlyOwnedSetNames(store)).toEqual(['Qto_TestType', 'Spec']);
    const [set] = extractTypeEntityOwnProperties(store, 1);
    expect(set.globalId).toBe('0bbbbbbbbbbbbbbbbbbbbb');
    expect(set.properties.map(p => p.value)).toEqual(['EI60', 'Updated']);
  });

  it('trims each path segment while keeping spaces inside a name', async () => {
    const { store } = await run(shared, '--rename', ' Common = Wall data ', '--rename', ' Wall data . Width = Info . Wall width ');
    const sets = extractPropertiesOnDemand(store, 1);
    expect(sets.map(s => s.name).sort()).toEqual(['Info', 'Wall data']);
    expect(sets.find(s => s.name === 'Info')?.properties[0].name).toBe('Wall width');
  });

  it('reports missing sets and members per owner in a type selection', async () => {
    const mixed = shared.replace('(#1,#2)', '(#1)').replace('ENDSEC;\nEND-ISO', `#8=IFCWALL('0eeeeeeeeeeeeeeeeeeeee',$,'North',$,$,$,$,$,.NOTDEFINED.);
#9=IFCPROPERTYSET('0fffffffffffffffffffff',$,'Common',$,(#5));
#10=IFCRELDEFINESBYPROPERTIES('0ggggggggggggggggggggg',$,$,$,(#8),#9);
ENDSEC;
END-ISO`);
    let json = '';
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { json += String(chunk); return true; });
    try {
      const { store } = await run(mixed, '--type', 'IfcWall', '--rename', 'Common.Width=Info.Size', '--json');
      expect(JSON.parse(json)).toMatchObject({ mutated: 1, skipped: expect.arrayContaining([
        expect.objectContaining({ expressId: 2, reason: 'missing-property-set' }),
        expect.objectContaining({ expressId: 8, reason: 'missing-property' }),
      ]) });
      expect(extractPropertiesOnDemand(store, 1).find(s => s.name === 'Info')?.properties[0].name).toBe('Size');
      expect(extractPropertiesOnDemand(store, 2)).toEqual([]);
      expect(extractPropertiesOnDemand(store, 8)[0].properties.map(p => p.name)).toEqual(['Codes']);
    } finally {
      stdout.mockRestore();
    }
  });

  it('refuses a name conflict before writing', async () => {
    await expect(run(shared, '--rename', 'Common.Width=Common.Codes')).rejects.toThrow(/already exists/);
  });
});
