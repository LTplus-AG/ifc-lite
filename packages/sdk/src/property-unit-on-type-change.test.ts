/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Real SDK caller (`bim.mutate.setProperty`) unit preservation on whole-number edits and dropping on type/kind change (#14996). */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter, Ifc5Exporter, exportIfcxToStep } from '@ifc-lite/export';
import { createHeadlessMutateAdapter } from './headless-mutate.js';
import { MutateNamespace } from './namespaces/mutate.js';

const WALL = 10;
const PSET = 'Pset_Custom';

const MODEL_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('sdk-unit.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0xScRe4drECQ4DMSqUjd6d',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#5=IFCBUILDING('0xScRe4drECQ4DMSqUjd6e',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#6=IFCBUILDINGSTOREY('0xScRe4drECQ4DMSqUjd6f',$,'Level 0',$,$,$,$,$,.ELEMENT.,0.);
#7=IFCRELAGGREGATES('0xScRe4drECQ4DMSqUjd6g',$,$,$,#1,(#5));
#8=IFCRELAGGREGATES('0xScRe4drECQ4DMSqUjd6h',$,$,$,#5,(#6));
#9=IFCRELCONTAINEDINSPATIALSTRUCTURE('0xScRe4drECQ4DMSqUjd6i',$,$,$,(#10),#6);
#31=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCWALL('1xScRe4drECQ4DMSqUjd6d',$,'Wall-1',$,$,$,$,$,.STANDARD.);
#20=IFCPROPERTYSET('2xScRe4drECQ4DMSqUjd6d',$,'Pset_Custom',$,(#21));
#21=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(42.),#31);
#22=IFCRELDEFINESBYPROPERTIES('3xScRe4drECQ4DMSqUjd6d',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
`;

function widthLine(stepText: string): string {
  const line = stepText.split('\n').find((l) => l.includes("IFCPROPERTYSINGLEVALUE('Width'"));
  if (!line) throw new Error(`Width line missing in:\n${stepText}`);
  return line;
}

async function setup() {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(MODEL_IFC).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties, 'm');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  const sdk = new MutateNamespace({
    mutate: createHeadlessMutateAdapter(() => view, (ref) => ref.modelId === 'm' && ref.expressId === WALL ? null : 'unknown'),
  });
  return { store, view, sdk, ref: { modelId: 'm', expressId: WALL } };
}

describe('SDK bim.mutate.setProperty unit handling (#14996)', () => {
  it('keeps mm and IFCLENGTHMEASURE when setting 42 mm to whole number 45 via SDK (view, STEP, IFCX)', async () => {
    const { store, view, sdk, ref } = await setup();
    sdk.setProperty(ref, PSET, 'Width', 45);

    const prop = view.getForEntity(WALL).flatMap((s) => s.properties).find((p) => p.name === 'Width');
    expect(prop).toMatchObject({ value: 45, type: PropertyValueType.Real, unit: 'mm', dataType: 'IFCLENGTHMEASURE' });

    const step = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content);
    expect(widthLine(step)).toMatch(/IFCLENGTHMEASURE\(45\.?\),#31\);/);

    const ifcx = new Ifc5Exporter(store, null, view).export({ onlyKnownProperties: false, includeGeometry: false, applyMutations: true, preserveStep: true });
    const doc = JSON.parse(ifcx.content) as { data: Array<{ attributes?: Record<string, unknown> }> };
    expect(doc.data.find((n) => n.attributes?.['bsi::ifc::v5a::Pset_Custom::Width'])?.attributes?.['bsi::ifc::v5a::Pset_Custom::Width'])
      .toEqual({ type: 'IfcLengthMeasure', value: 0.045, unit: 'm' });
    const roundtripped = new TextDecoder().decode(exportIfcxToStep(ifcx.content).content);
    expect(widthLine(roundtripped)).toMatch(/IFCLENGTHMEASURE\(45\.?\),#31\);/);
  });

  it('drops mm when SDK changes measure kind to IfcMassMeasure or turns the number into text', async () => {
    const { store, view, sdk, ref } = await setup();
    sdk.setProperty(ref, PSET, 'Width', 5, 'IfcMassMeasure');
    const massStep = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
    expect(widthLine(massStep)).toMatch(/IFCMASSMEASURE\(5\.?\),\$\);/);

    sdk.setProperty(ref, PSET, 'Width', 'wide');
    const textStep = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content);
    expect(widthLine(textStep)).toMatch(/IFCLABEL\('wide'\),\$\);/);
  });
});
