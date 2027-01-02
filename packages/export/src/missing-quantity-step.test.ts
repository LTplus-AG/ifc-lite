/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

function buildModel(measureLiteral: string): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('missing-qty-export.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'Project',$,$,$,$,$,$);
#10=IFCWALL('0Wall000000000000000010',$,'Wall 1',$,$,$,$,'W1',$);
#20=IFCQUANTITYLENGTH('Length',$,$,${measureLiteral},$);
#21=IFCELEMENTQUANTITY('0Qset000000000000000021',$,'Qto_WallBaseQuantities',$,$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('0Rel0000000000000000022',$,$,$,(#10),#21);
ENDSEC;
END-ISO-10303-21;
`;
}

describe('StepExporter preserves missing ($) quantity measurement on regeneration (#16209)', () => {
  it('writes "$" instead of "0." for an omitted measurement when sibling quantity is added, and keeps explicit "0."', async () => {
    const missingStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildModel('$')).buffer as ArrayBuffer);
    const missingView = new MutablePropertyView(null, 'm');
    missingView.setOnDemandExtractor((id) => extractPropertiesOnDemand(missingStore, id));
    missingView.setOnDemandQuantityExtractor((id) => extractQuantitiesOnDemand(missingStore, id));
    missingView.setQuantity(10, 'Qto_WallBaseQuantities', 'Height', 3, QuantityType.Length);

    const missingOut = new TextDecoder().decode(
      new StepExporter(missingStore, missingView).export({ schema: 'IFC4', applyMutations: true, preserveSource: false }).content,
    );
    expect(missingOut).toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,\$,\$\);/);
    expect(missingOut).not.toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,0\.,\$\);/);

    const zeroStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildModel('0.')).buffer as ArrayBuffer);
    const zeroView = new MutablePropertyView(null, 'z');
    zeroView.setOnDemandExtractor((id) => extractPropertiesOnDemand(zeroStore, id));
    zeroView.setOnDemandQuantityExtractor((id) => extractQuantitiesOnDemand(zeroStore, id));
    zeroView.setQuantity(10, 'Qto_WallBaseQuantities', 'Height', 3, QuantityType.Length);

    const zeroOut = new TextDecoder().decode(
      new StepExporter(zeroStore, zeroView).export({ schema: 'IFC4', applyMutations: true, preserveSource: false }).content,
    );
    expect(zeroOut).toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,0\.,\$\);/);
  });
});
