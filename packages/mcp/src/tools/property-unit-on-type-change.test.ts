/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Real MCP caller (`entity_set_property`) unit preservation on whole-number edits and dropping on text edits (#14996). */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter, Ifc5Exporter, exportIfcxToStep } from '@ifc-lite/export';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { fullScope } from '../auth/scope.js';
import { loadIfcModel } from '../loader.js';
import { mutationTools } from './mutate.js';

const MODEL_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('mcp-unit.ifc','2026-01-01T00:00:00',(''),(''),'','','');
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
#20=IFCPROPERTYSET('2xScRe4drECQ4DMSqUjd6d',$,'Pset_Custom',$,(#21,#23));
#21=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(42.),#31);
#23=IFCPROPERTYLISTVALUE('Lengths',$,(IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(20.)),#31);
#22=IFCRELDEFINESBYPROPERTIES('3xScRe4drECQ4DMSqUjd6d',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
`;

function propLine(stepText: string, name = 'Width'): string {
  const line = stepText.split('\n').find((l) => l.includes(`IFCPROPERTYSINGLEVALUE('${name}'`));
  if (!line) throw new Error(`${name} line missing in:\n${stepText}`);
  return line;
}

let tmp: string;
const setPropertyTool = mutationTools.find((t) => t.name === 'entity_set_property')!;

async function openSession() {
  const ctx: ToolContext = {
    registry: new InMemoryModelRegistry(),
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [tmp] },
  };
  const loaded = await loadIfcModel(join(tmp, 'm.ifc'), { modelId: 'm' });
  ctx.registry.add(loaded);
  return { ctx, loaded };
}

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'ifc-mcp-unit-'));
  await writeFile(join(tmp, 'm.ifc'), MODEL_IFC, 'utf-8');
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('MCP entity_set_property unit handling (#14996)', () => {
  it('keeps IFCLENGTHMEASURE(45.),#31 across view, STEP, and IFCX when setting 42 mm to whole number 45', async () => {
    const { ctx, loaded } = await openSession();
    const res = await setPropertyTool.handler({ model_id: 'm', express_id: 10, pset: 'Pset_Custom', name: 'Width', value: 45 }, ctx);
    expect(res.isError).toBeUndefined();

    const view = loaded.backend.getMutationView()!;
    const prop = view.getForEntity(10).flatMap((s) => s.properties).find((p) => p.name === 'Width');
    expect(prop).toMatchObject({ value: 45, type: PropertyValueType.Real, unit: 'mm', dataType: 'IFCLENGTHMEASURE' });

    const step = new TextDecoder().decode(new StepExporter(loaded.store, view).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content);
    expect(propLine(step)).toMatch(/IFCLENGTHMEASURE\(45\.?\),#31\);/);

    const ifcx = new Ifc5Exporter(loaded.store, null, view).export({ onlyKnownProperties: false, includeGeometry: false, applyMutations: true, preserveStep: true });
    const doc = JSON.parse(ifcx.content) as { data: Array<{ attributes?: Record<string, unknown> }> };
    expect(doc.data.find((n) => n.attributes?.['bsi::ifc::v5a::Pset_Custom::Width'])?.attributes?.['bsi::ifc::v5a::Pset_Custom::Width'])
      .toEqual({ type: 'IfcLengthMeasure', value: 0.045, unit: 'm' });
    const roundtripped = new TextDecoder().decode(exportIfcxToStep(ifcx.content).content);
    expect(propLine(roundtripped)).toMatch(/IFCLENGTHMEASURE\(45\.?\),#31\);/);
  });

  it('drops #31 when MCP turns 42 mm into text', async () => {
    const { ctx, loaded } = await openSession();
    const res = await setPropertyTool.handler({ model_id: 'm', express_id: 10, pset: 'Pset_Custom', name: 'Width', value: 'wide' }, ctx);
    expect(res.isError).toBeUndefined();

    const view = loaded.backend.getMutationView()!;
    const step = new TextDecoder().decode(new StepExporter(loaded.store, view).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content);
    expect(propLine(step)).toMatch(/IFCLABEL\('wide'\),\$\);/);
  });

  it('keeps IFCLENGTHMEASURE(5.),#31 when MCP sets an IFCPROPERTYLISTVALUE of lengths to one number (A3)', async () => {
    const { ctx, loaded } = await openSession();
    const res = await setPropertyTool.handler({ model_id: 'm', express_id: 10, pset: 'Pset_Custom', name: 'Lengths', value: 5 }, ctx);
    expect(res.isError).toBeUndefined();

    const view = loaded.backend.getMutationView()!;
    const prop = view.getForEntity(10).flatMap((s) => s.properties).find((p) => p.name === 'Lengths');
    expect(prop).toMatchObject({ value: 5, type: PropertyValueType.Real, unit: 'mm', dataType: 'IFCLENGTHMEASURE' });
    const step = new TextDecoder().decode(new StepExporter(loaded.store, view).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content);
    expect(propLine(step, 'Lengths')).toMatch(/IFCLENGTHMEASURE\(5\.?\),#31\);/);
  });
});
