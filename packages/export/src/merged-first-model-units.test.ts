/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A merge whose first model is itself an earlier merge result, with a metre
 * project and a millimetre project (#14634). The later model joins the first
 * project. None of its elements may end up in a storey of the other project,
 * whose name or GlobalId happens to match. The Rust twin of this test is
 * `rust/export/tests/issue_14634_merge_into_mixed_units.rs`.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, resolveOwningIfcProjectId, extractLengthUnitScale, type IfcDataStore } from '@ifc-lite/parser';
import { MergedExporter } from './merged-exporter.js';

/** One project with its own unit, site, building, storey and wall; `place` names the containers and `placeGuid` starts their GlobalIds. */
function project(base: number, tag: string, prefix: string, place: string, placeGuid: string): string {
  const guid = (of: string, kind: string) => `'${`${of}${kind}`.padEnd(22, '0')}'`;
  const id = (n: number) => `#${base + n}`;
  return `${id(0)}=IFCPROJECT(${guid(tag, 'Proj')},$,'${tag}',$,$,$,$,$,${id(1)});
${id(1)}=IFCUNITASSIGNMENT((${id(2)}));
${id(2)}=IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);
${id(3)}=IFCSITE(${guid(placeGuid, 'Site')},$,'Site ${place}',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
${id(4)}=IFCBUILDING(${guid(placeGuid, 'Bldg')},$,'Building ${place}',$,$,$,$,$,.ELEMENT.,$,$,$);
${id(5)}=IFCBUILDINGSTOREY(${guid(placeGuid, 'Stor')},$,'Level ${place}',$,$,$,$,$,.ELEMENT.,0.);
${id(6)}=IFCRELAGGREGATES(${guid(tag, 'Rela')},$,$,$,${id(0)},(${id(3)}));
${id(7)}=IFCRELAGGREGATES(${guid(tag, 'Relb')},$,$,$,${id(3)},(${id(4)}));
${id(8)}=IFCRELAGGREGATES(${guid(tag, 'Relc')},$,$,$,${id(4)},(${id(5)}));
${id(9)}=IFCWALL(${guid(tag, 'Wall')},$,'Wall ${tag}',$,$,$,$,$,$);
${id(10)}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(tag, 'Reld')},$,$,$,(${id(9)}),${id(5)});`;
}

async function parse(...projects: string[]): Promise<IfcDataStore> {
  const text = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${projects.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
}

/** Metres per unit of the project that holds the wall called `name`. */
function scaleOf(store: IfcDataStore, name: string): number {
  const wall = (store.entityIndex.byType.get('IFCWALL') ?? []).find(id => store.entities.getName(id) === name);
  const owner = wall === undefined ? undefined : resolveOwningIfcProjectId(store.entityIndex, store.relationships, wall);
  if (owner === undefined) throw new Error(`${name} belongs to no project`);
  return extractLengthUnitScale(store.source, store.entityIndex, owner);
}

describe('merging into a model with several projects (#14634)', () => {
  it.each([
    ['the first project, as before', 'one', 'C'],
    ['the second one by name', 'two', 'C'],
    ['the second one by GlobalId', 'two', 'B'],
  ])('keeps the unit of a model whose containers match %s', async (_case, place, placeGuid) => {
    for (const [first, second, scale] of [['$', '.MILLI.', 1], ['.MILLI.', '$', 0.001]] as const) {
      const earlier = await parse(project(1, 'A', first, 'one', 'A'), project(101, 'B', second, 'two', 'B'));
      const later = await parse(project(1, 'C', first, place, placeGuid));
      const { content } = new MergedExporter([
        { id: 'earlier', name: 'earlier.ifc', dataStore: earlier },
        { id: 'later', name: 'later.ifc', dataStore: later },
      ]).export({ schema: 'IFC4', projectStrategy: 'keep-first' });
      const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
      const merged = await new IfcParser().parseColumnar(bytes.slice().buffer, { disableWorkerScan: true });
      expect(scaleOf(merged, 'Wall B'), first).toBeCloseTo(0.001 / scale, 9);
      expect(scaleOf(merged, 'Wall C'), first).toBeCloseTo(scale, 9);
      const guids = [...new TextDecoder().decode(bytes).matchAll(/IFCBUILDINGSTOREY\('([^']+)'/g)].map(([, guid]) => guid);
      expect(new Set(guids).size, first).toBe(guids.length);
    }
  });
});
