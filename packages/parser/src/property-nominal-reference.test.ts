/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';
import { EntityExtractor } from './entity-extractor.js';
import { IfcParser } from './index.js';

// #16153. STEP references and numbers have the same decoded JavaScript value.
it('reports a reference in NominalValue as unreadable, without changing a number or quoted text', async () => {
  const input = new TextEncoder().encode(`ISO-10303-21;
HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#20=IFCWALL('0000000000000000000020',$,'Wall',$,$,$,$,$,$);
#43=IFCPROPERTYSINGLEVALUE('FireRating',$,/* source */#999,$);
#44=IFCPROPERTYSINGLEVALUE('Count',$,999,$);
#45=IFCPROPERTYSINGLEVALUE('Text',$,IFCLABEL('#999'),$);
#46=IFCPROPERTYSINGLEVALUE('Integer',$,IFCINTEGER(999),$);
#47=IFCPROPERTYSET('0000000000000000000047',$,'Wall',$,(#43,#44,#45,#46));
#48=IFCRELDEFINESBYPROPERTIES('0000000000000000000048',$,$,$,(#20),#47);
ENDSEC;
END-ISO-10303-21;`);
  const store = await new IfcParser().parseColumnar(input.buffer, { disableWorkerScan: true });
  const warnings = vi.spyOn(console, 'warn');
  try {
    const properties = store.getProperties(20)[0].properties;
    expect(properties).toMatchObject([
      { name: 'FireRating', value: null, structure: 'reference' },
      { name: 'Count', value: 999 },
      { name: 'Text', value: '#999' },
      { name: 'Integer', value: 999 },
    ]);
    store.getProperties(20);
    const reported = warnings.mock.calls.map((call) => call.join(' ')).filter((line) => line.includes('FireRating'));
    expect(reported).toEqual([expect.stringMatching(/#43.*FireRating.*#999/)]);
  } finally {
    warnings.mockRestore();
  }
});

it('rejects wrapped and existing references and reports only ten examples per load (#16153)', async () => {
  const bad = Array.from({ length: 12 }, (_, i) =>
    `#${100 + i}=IFCPROPERTYSINGLEVALUE('P${i}',$,${i ? '#20' : 'IFCINTEGER(#999)'},$);`);
  const input = new TextEncoder().encode(`ISO-10303-21;
HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#20=IFCWALL('0000000000000000000020',$,'Wall',$,$,$,$,$,$);
${bad.join('\n')}
#47=IFCPROPERTYSET('0000000000000000000047',$,'Wall',$,(${bad.map((_, i) => '#' + (100 + i)).join(',')}));
#48=IFCRELDEFINESBYPROPERTIES('0000000000000000000048',$,$,$,(#20),#47);
ENDSEC;
END-ISO-10303-21;`);
  const notes: string[] = [];
  const store = await new IfcParser().parseColumnar(input.buffer, {
    disableWorkerScan: true, onDiagnostic: message => notes.push(message),
  });
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    for (const properties of [store.getProperties(20), store.getProperties(20)]) {
      expect(properties[0].properties.map(p => p.value)).toEqual(bad.map(() => null));
    }
    const lines = notes.filter(message => message.includes('NominalValue'));
    expect(lines).toHaveLength(11);
    expect(lines[0]).toMatch(/#100.*P0.*#999/);
    expect(lines[1]).toMatch(/#101.*P1.*#20/);
    expect(lines.at(-1)).toMatch(/further.*suppressed/i);
    expect(warnings.mock.calls.filter(([line]) => String(line).includes('NominalValue'))).toHaveLength(11);
  } finally {
    warnings.mockRestore();
  }
});

it('decodes each good property once and keeps the values (#16153)', async () => {
  const literals = ['2', 'IFCREAL(2.5)', 'IFCINTEGER(3)', "IFCLABEL('#999')"];
  const properties = Array.from({ length: 40 }, (_, i) =>
    `#${100 + i}=IFCPROPERTYSINGLEVALUE('N${i}',$,${literals[i % 4]},$);`);
  const input = new TextEncoder().encode(`ISO-10303-21;
HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#20=IFCWALL('0000000000000000000020',$,'Wall',$,$,$,$,$,$);
${properties.join('\n')}
#47=IFCPROPERTYSET('0000000000000000000047',$,'Wall',$,(${properties.map((_, i) => '#' + (100 + i)).join(',')}));
#48=IFCRELDEFINESBYPROPERTIES('0000000000000000000048',$,$,$,(#20),#47);
ENDSEC;
END-ISO-10303-21;`);
  const store = await new IfcParser().parseColumnar(input.buffer, { disableWorkerScan: true });
  const decoded = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
  try {
    const values = store.getProperties(20)[0].properties.map(p => p.value);
    expect(values).toEqual(properties.map((_, i) => [2, 2.5, 3, '#999'][i % 4]));
    const reads = decoded.mock.calls.filter(([ref]) => ref.type === 'IFCPROPERTYSINGLEVALUE');
    expect(reads.map(([ref]) => ref.expressId)).toEqual(properties.map((_, i) => 100 + i));
  } finally {
    decoded.mockRestore();
  }
});
