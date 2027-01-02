/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities } from '@ifc-lite/parser';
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

function buildTypeOwnedModel(measureLiteral: string): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('missing-type-qty-export.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'Project',$,$,$,$,$,$);
#10=IFCWALLTYPE('0Type000000000000000010',$,'Wall Type',$,$,(#22),$,$,$,.STANDARD.);
#20=IFCQUANTITYLENGTH('Length',$,$,${measureLiteral},$);
#21=IFCQUANTITYLENGTH('Width',$,$,0.2,$);
#22=IFCELEMENTQUANTITY('0Qset000000000000000022',$,'Qto_WallBaseQuantities',$,$,(#20,#21));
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

  it('keeps untouched type-owned "$" across sibling edits and persists an explicit "$" -> "0." edit', async () => {
    const siblingStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildTypeOwnedModel('$')).buffer as ArrayBuffer);
    const siblingView = new MutablePropertyView(null, 'type-sib');
    siblingView.setOnDemandExtractor((id) => extractPropertiesOnDemand(siblingStore, id));
    siblingView.setOnDemandQuantityExtractor((id) => (
      id === 10 ? extractTypeEntityOwnQuantities(siblingStore, id) : extractQuantitiesOnDemand(siblingStore, id)
    ));
    siblingView.setQuantity(10, 'Qto_WallBaseQuantities', 'Width', 0.25, QuantityType.Length);

    for (const preserveSource of [true, false]) {
      const out = new TextDecoder().decode(
        new StepExporter(siblingStore, siblingView).export({ schema: 'IFC4', applyMutations: true, preserveSource }).content,
      );
      expect(out).toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,\$,\$\);/);
      expect(out).not.toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,0\.,\$\);/);
      expect(out).toMatch(/IFCQUANTITYLENGTH\('Width',\$,\$,0\.25,\$\);/);
    }

    const zeroEditStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildTypeOwnedModel('$')).buffer as ArrayBuffer);
    const zeroEditView = new MutablePropertyView(null, 'type-zero');
    zeroEditView.setOnDemandExtractor((id) => extractPropertiesOnDemand(zeroEditStore, id));
    zeroEditView.setOnDemandQuantityExtractor((id) => (
      id === 10 ? extractTypeEntityOwnQuantities(zeroEditStore, id) : extractQuantitiesOnDemand(zeroEditStore, id)
    ));
    zeroEditView.setQuantity(10, 'Qto_WallBaseQuantities', 'Length', 0, QuantityType.Length);

    for (const preserveSource of [true, false]) {
      const out = new TextDecoder().decode(
        new StepExporter(zeroEditStore, zeroEditView).export({ schema: 'IFC4', applyMutations: true, preserveSource }).content,
      );
      expect(out).toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,0\.,\$\);/);
      expect(out).not.toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,\$,\$\);/);
    }
  });
});
