/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Replacing an occurrence's material association must not leave the old
 * IfcMaterialLayerSetUsage behind. A usage is the per-occurrence record
 * (`AssociatedTo` is `SET [1:?]`), so one that no IfcRelAssociatesMaterial
 * points at any more is a schema violation in the exported file, and nothing
 * can ever reach it again. A shared material, layer set or usage that another
 * occurrence still uses stays.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { assignMaterialInStore } from './material.js';
import { readRelatedLists, resolveAuthoringAnchor } from './resolve-relations.js';

const WALL_A = 10;
const WALL_B = 11;
const BRICK = 20;
const LAYER_SET = 21;
const USAGE = 23;
const CONCRETE = 25;

function fixture(associations: string[]): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('f.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);
#10=IFCWALL('0000000000000000000010',$,'A',$,$,$,$,$,$);
#11=IFCWALL('0000000000000000000011',$,'B',$,$,$,$,$,$);
#20=IFCMATERIAL('Brick',$,$);
#21=IFCMATERIALLAYERSET((#22),'Set',$);
#22=IFCMATERIALLAYER(#20,100.,$,$,$,$,$);
#23=IFCMATERIALLAYERSETUSAGE(#21,.AXIS2.,.POSITIVE.,0.,$);
#25=IFCMATERIAL('Concrete',$,$);
${associations.join('\n')}
ENDSEC;
END-ISO-10303-21;
`;
}

async function replaceMaterial(associations: string[], objects: number[]): Promise<string> {
  const store = await new IfcParser().parseColumnar(
    new TextEncoder().encode(fixture(associations)).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  assignMaterialInStore(editor, resolveAuthoringAnchor(store, view), CONCRETE, objects,
    readRelatedLists(store, 'IfcRelAssociatesMaterial', view));
  const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
  return new TextDecoder().decode(content);
}

const has = (text: string, id: number) => new RegExp(`^#${id}\\s*=`, 'm').test(text);

describe('assignMaterialInStore: the association it replaces', () => {
  it('removes the layer set usage only the replaced association pointed at', async () => {
    const text = await replaceMaterial([`#30=IFCRELASSOCIATESMATERIAL('0000000000000000000030',$,$,$,(#${WALL_A}),#${USAGE});`], [WALL_A]);
    expect(has(text, 30)).toBe(false);
    expect(has(text, USAGE)).toBe(false);
    // What the usage pointed at is shared library content and stays.
    expect(has(text, LAYER_SET)).toBe(true);
    expect(has(text, BRICK)).toBe(true);
    expect(text).toMatch(new RegExp(`IFCRELASSOCIATESMATERIAL\\([^)]*\\(#${WALL_A}\\),#${CONCRETE}\\)`));
  });

  it('keeps a usage another occurrence still uses, and a replaced plain material', async () => {
    const shared = await replaceMaterial([`#30=IFCRELASSOCIATESMATERIAL('0000000000000000000030',$,$,$,(#${WALL_A},#${WALL_B}),#${USAGE});`], [WALL_A]);
    expect(has(shared, USAGE)).toBe(true);
    expect(shared).toMatch(new RegExp(`\\(#${WALL_B}\\),?#${USAGE}\\)`));

    const plain = await replaceMaterial([`#30=IFCRELASSOCIATESMATERIAL('0000000000000000000030',$,$,$,(#${WALL_A}),#${BRICK});`], [WALL_A]);
    expect(has(plain, 30)).toBe(false);
    expect(has(plain, BRICK)).toBe(true);
  });

  it('keeps the usage when a second relationship still names it', async () => {
    const text = await replaceMaterial([
      `#30=IFCRELASSOCIATESMATERIAL('0000000000000000000030',$,$,$,(#${WALL_A}),#${USAGE});`,
      `#31=IFCRELASSOCIATESMATERIAL('0000000000000000000031',$,$,$,(#${WALL_B}),#${USAGE});`,
    ], [WALL_A]);
    expect(has(text, 30)).toBe(false);
    expect(has(text, USAGE)).toBe(true);
  });
});
