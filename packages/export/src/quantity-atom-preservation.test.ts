/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Editing one quantity of a set regenerates the whole set. The quantities nobody
 * edited keep their `Description` and `Formula` as the source wrote them; the
 * edited one keeps its `Description` and loses its `Formula`, which described the
 * old value. Each test reads the saved file back. IFC2X3 quantities have no
 * `Formula`, so that file must not gain one.
 */

import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const WALL = 8;

const IFC4_SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('f.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);
#40=IFCQUANTITYLENGTH('One','first description',$,3.,'a*b');
#41=IFCQUANTITYLENGTH('Two','second description',$,4.,'c*d');
#42=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1Q1',$,'Qto_Pair',$,$,(#40,#41));
#43=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1Q2',$,$,$,(#8),#42);
ENDSEC;
END-ISO-10303-21;`;

const IFC2X3_SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('f.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$);
#40=IFCQUANTITYLENGTH('One','first description',$,3.);
#41=IFCQUANTITYLENGTH('Two','second description',$,4.);
#42=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1Q1',$,'Qto_Pair',$,$,(#40,#41));
#43=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1Q2',$,$,$,(#8),#42);
ENDSEC;
END-ISO-10303-21;`;

async function exportEdited(
  source: string,
  schema: 'IFC2X3' | 'IFC4',
  edit: (view: MutablePropertyView) => void,
): Promise<string> {
  const store: IfcDataStore = await new IfcParser().parseColumnar(
    new TextEncoder().encode(source).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id: number) => extractPropertiesOnDemand(store, id));
  edit(view);
  const { content } = new StepExporter(store, view).export({ schema, applyMutations: true });
  return new TextDecoder().decode(content);
}

describe('an unedited quantity keeps its Description and Formula', () => {
  it('an unedited quantity keeps its Description and Formula', async () => {
    const text = await exportEdited(IFC4_SOURCE, 'IFC4', (v) => v.setQuantity(WALL, 'Qto_Pair', 'One', 5, QuantityType.Length));
    // The edited quantity: new value, Description kept, Formula dropped.
    expect(text).toContain("IFCQUANTITYLENGTH('One','first description',$,5.,$);");
    // The unedited sibling in the same set keeps both.
    expect(text).toContain("IFCQUANTITYLENGTH('Two','second description',$,4.,'c*d');");
    expect(text).not.toContain("IFCQUANTITYLENGTH('Two',$,$,4.,$);");
  });

  it('an unedited quantity keeps its Description in IFC2X3, which has no Formula', async () => {
    const text = await exportEdited(IFC2X3_SOURCE, 'IFC2X3', (v) => v.setQuantity(WALL, 'Qto_Pair', 'One', 5, QuantityType.Length));
    expect(text).toContain("IFCQUANTITYLENGTH('One','first description',$,5.);");
    expect(text).toContain("IFCQUANTITYLENGTH('Two','second description',$,4.);");
    expect(text).not.toContain("'c*d'");
  });
});
