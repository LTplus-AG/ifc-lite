/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TypeScript half of the merged unit-verdict parity pin. The Rust half is
 * `rust/export/tests/merged_unit_verdict_parity.rs`; both read
 * `rust/export/tests/fixtures/merged_unit_verdict_vectors.json`, whose `about`
 * documents each field.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { IfcParser } from '@ifc-lite/parser';
import { MergedExporter, type MergeExportOptions, type MergeModelInput } from './merged-exporter.js';

interface Units { records: string[]; assigned: string[] }
interface Case {
  name: string;
  unitReconciliation?: MergeExportOptions['unitReconciliation'];
  first: Units;
  later: Units;
  apart: string[];
  dropped: string[];
}

// NOT guarded by existsSync: a missing fixture means the pin is not enforced.
const cases: Case[] = JSON.parse(readFileSync(
  fileURLToPath(new URL('../../../rust/export/tests/fixtures/merged_unit_verdict_vectors.json', import.meta.url)), 'utf8',
)).cases;

const guid = (key: string) => key.padEnd(22, '0');

async function model(units: Units, tag: string, wall: string): Promise<MergeModelInput> {
  const lines = [
    ...units.records,
    `#20=IFCUNITASSIGNMENT((${units.assigned.join(',')}));`,
    `#21=IFCPROJECT('${guid(`${tag}p`)}',$,'P',$,$,$,$,$,#20);`,
    `#22=IFCBUILDINGSTOREY('${guid(`${tag}s`)}',$,'${tag}',$,$,$,$,$,.ELEMENT.,$);`,
    `#23=IFCWALL('${guid(wall)}',$,'W',$,$,$,$,$,$);`,
    `#24=IFCRELAGGREGATES('${guid(`${tag}a`)}',$,$,$,#21,(#22));`,
    `#25=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(`${tag}c`)}',$,$,$,(#23),#22);`,
  ];
  const text = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
  return { id: tag, name: tag, dataStore: await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer) };
}

describe('merged unit-verdict parity vectors', () => {
  it('has cases', () => expect(cases.length).toBeGreaterThan(0));

  for (const c of cases) it(c.name, async () => {
    const models = [await model(c.first, 'm0', 'v'), await model(c.later, 'm1', 'w'), await model(c.first, 'm2', 'w')];
    const options: MergeExportOptions = { schema: 'IFC4', dropEmptyContainers: true, unitReconciliation: c.unitReconciliation };
    const exporter = new MergedExporter(models);
    for (const { content, stats } of [exporter.export(options), await exporter.exportAsync(options)]) {
      const text = new TextDecoder().decode(content);
      const written = (type: string) => text.split(`=${type}(`).length - 1;
      const apart = c.apart.length > 0;
      expect({ projects: written('IFCPROJECT'), walls: written('IFCWALL'), storeys: written('IFCBUILDINGSTOREY') })
        .toEqual(apart ? { projects: 2, walls: 3, storeys: 3 } : { projects: 1, walls: 2, storeys: 2 });
      expect(stats.federatedModelCount).toBe(apart ? 1 : 0);
      expect(stats.normalizedModelCount).toBe(0);
      expect(stats.warnings.map(w => /^1 model\(s\) (?:had (.*) units differing|were merged .* these units differ: ([A-Z, ]*)\.)/.exec(w)?.slice(1)))
        .toEqual([...(apart ? [[c.apart.join(', '), undefined]] : []), ...(c.dropped.length > 0 ? [[undefined, c.dropped.join(', ')]] : [])]);
    }
  });
});
