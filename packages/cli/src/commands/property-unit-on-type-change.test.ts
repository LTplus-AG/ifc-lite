/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Real CLI caller (`mutateCommand` / `coerceValue`) unit preservation on whole-number edits and dropping on text edits (#14996). */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractPropertiesOnDemand } from '@ifc-lite/parser';
import { Ifc5Exporter, exportIfcxToStep } from '@ifc-lite/export';
import { loadIfcBytes } from '../loader.js';
import { mutateCommand } from './mutate.js';

const MODEL_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('cli-unit.ifc','2026-01-01T00:00:00',(''),(''),'','','');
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

async function runCli(setArg: string) {
  const dir = await mkdtemp(join(tmpdir(), 'ifc-cli-unit-'));
  try {
    const input = join(dir, 'input.ifc');
    const output = join(dir, 'output.ifc');
    await writeFile(input, MODEL_IFC);
    await mutateCommand([input, '--id', '10', '--set', setArg, '--out', output]);
    const bytes = await readFile(output);
    const store = await loadIfcBytes(bytes, 'mutated');
    return { store, step: bytes.toString('utf8') };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('CLI mutateCommand unit handling (#14996)', () => {
  it('keeps IFCLENGTHMEASURE(45.),#31 across STEP and IFCX when setting 42 mm to whole number 45', async () => {
    const { store, step } = await runCli('Pset_Custom.Width=45');
    expect(propLine(step)).toMatch(/IFCLENGTHMEASURE\(45\.?\),#31\);/);

    const prop = extractPropertiesOnDemand(store, 10).flatMap((s) => s.properties).find((p) => p.name === 'Width');
    expect(prop).toMatchObject({ value: 45, unit: 'mm', dataType: 'IFCLENGTHMEASURE' });

    const ifcx = new Ifc5Exporter(store).export({ onlyKnownProperties: false, includeGeometry: false, preserveStep: true });
    const doc = JSON.parse(ifcx.content) as { data: Array<{ attributes?: Record<string, unknown> }> };
    expect(doc.data.find((n) => n.attributes?.['bsi::ifc::v5a::Pset_Custom::Width'])?.attributes?.['bsi::ifc::v5a::Pset_Custom::Width'])
      .toEqual({ type: 'IfcLengthMeasure', value: 0.045, unit: 'm' });
    const roundtripped = new TextDecoder().decode(exportIfcxToStep(ifcx.content).content);
    expect(propLine(roundtripped)).toMatch(/IFCLENGTHMEASURE\(45\.?\),#31\);/);
  });

  it('drops #31 when CLI turns 42 mm into text', async () => {
    const { step } = await runCli('Pset_Custom.Width=wide');
    expect(propLine(step)).toMatch(/IFCLABEL\('wide'\),\$\);/);
  });

  it('keeps IFCLENGTHMEASURE(5.),#31 when CLI sets an IFCPROPERTYLISTVALUE of lengths to one number (A3)', async () => {
    const { store, step } = await runCli('Pset_Custom.Lengths=5');
    expect(propLine(step, 'Lengths')).toMatch(/IFCLENGTHMEASURE\(5\.?\),#31\);/);
    const prop = extractPropertiesOnDemand(store, 10).flatMap((s) => s.properties).find((p) => p.name === 'Lengths');
    expect(prop).toMatchObject({ value: 5, unit: 'mm', dataType: 'IFCLENGTHMEASURE' });
  });
});
