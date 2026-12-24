/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14993: ColumnarParser populates EntityTable.description and objectType
 * for ordinary elements from the file (both Uint8Array and blocked sources),
 * without needing any edit.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, contiguousSourceBytes } from '../src/index.js';

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('desc.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCPROJECT('0GUID00000000000000010',$,'Project','Project desc',$,$,$,$,$);
#11=IFCBUILDINGSTOREY('0GUID00000000000000011',$,'Level 0','Storey desc','Storey kind',$,$,$,.ELEMENT.,0.);
#20=IFCWALL('0GUID00000000000000020',$,'Old','Old text','Old type',$,$,$,$);
#21=IFCWALL('0GUID00000000000000021',$,'''A''','''B''','''C''',$,$,$,$);
#30=IFCWALLTYPE('0GUID00000000000000030',$,'Wall Type','Type desc',$,$,$,$,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;`;

describe('ColumnarParser Description and ObjectType columns (#14993)', () => {
  it('populates Description and ObjectType from a Uint8Array source', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(MODEL).buffer as ArrayBuffer, {
      disableWorkerScan: true,
    });
    expect(store.entities.getDescription(10)).toBe('Project desc');
    expect(store.entities.getDescription(11)).toBe('Storey desc');
    expect(store.entities.getObjectType(11)).toBe('Storey kind');
    expect(store.entities.getDescription(20)).toBe('Old text');
    expect(store.entities.getObjectType(20)).toBe('Old type');
    expect(store.entities.getName(21)).toBe("'A'");
    expect(store.entities.getDescription(21)).toBe("'B'");
    expect(store.entities.getObjectType(21)).toBe("'C'");
    expect(store.entities.getDescription(30)).toBe('Type desc');
  });

  it('populates Description and ObjectType from a blocked IfcSourceBytes source', async () => {
    const bytes = new TextEncoder().encode(MODEL);
    const blocked = contiguousSourceBytes(bytes);
    const store = await new IfcParser().parseColumnar(blocked, { disableWorkerScan: true });
    expect(store.entities.getDescription(10)).toBe('Project desc');
    expect(store.entities.getDescription(20)).toBe('Old text');
    expect(store.entities.getObjectType(20)).toBe('Old type');
    expect(store.entities.getDescription(21)).toBe("'B'");
    expect(store.entities.getObjectType(21)).toBe("'C'");
  });
});
