/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `PlannerGuids` must never unify what the emit pass keeps apart (#12648). A
 * repeat it cannot see through ends in the output only when it decides a
 * container, so the verdict on a property set is checked here directly. The
 * Rust twin is `rust/export/src/merged/empty_guids_tests.rs`.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, asSourceBytes } from '@ifc-lite/parser';
import { getCompleteEntityIndex } from './entity-iteration.js';
import { isSharedContainerType, readLocalGuids } from './merged-guid.js';
import { inheritedUnitLookup } from './merged-inherited-units.js';
import { PlannerGuids, type PlannerGuidModel } from './merged-planner-guids.js';

const guid = (label: string): string => (label + '0'.repeat(22)).slice(0, 22);

async function plannerModel(lines: string[], position: number): Promise<PlannerGuidModel> {
  const text = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');", "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;', 'DATA;', `#1=IFCPROJECT('${guid(`project${position}`)}',$,'P',$,$,$,$,$,$);`, ...lines, 'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');
  const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
  const index = getCompleteEntityIndex(dataStore);
  const bytes = asSourceBytes(dataStore.source!);
  return {
    guids: readLocalGuids(index, bytes), typeOf: id => index.get(id)!.type.toUpperCase(),
    origin: { schema: 'IFC4', scale: 1, bytes, index, units: inheritedUnitLookup(dataStore) }, modelId: String(position), isFirst: position === 0, compatible: true,
    offset: position * 100, effectiveScale: 1, keepsGuids: true, canUnify: () => true,
    unifiedEarlier: () => false, isIncluded: () => true,
  };
}

describe('PlannerGuids (#12648)', () => {
  it('records no copy of a set the emit pass withholds with its unified type', async () => {
    // B's type unifies onto A's; its set repeats A's p2 with other content, so the emit pass keeps it apart and
    // then withholds it with the type. C's p2 set matches only that set, so the emit pass writes it apart.
    const x = "#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);";
    const type = `#40=IFCWALLTYPE('${guid('walltype')}',$,'WT',$,$,(#30),$,$,$,.STANDARD.);`;
    const a = await plannerModel([
      x, "#21=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('y'),$);",
      `#30=IFCPROPERTYSET('${guid('p1')}',$,'Pset_T',$,(#20));`,
      `#32=IFCPROPERTYSET('${guid('p2')}',$,'Pset_T',$,(#21));`, type,
    ], 0);
    const b = await plannerModel([x, `#30=IFCPROPERTYSET('${guid('p2')}',$,'Pset_T',$,(#20));`, type], 1);
    const c = await plannerModel([x, `#30=IFCPROPERTYSET('${guid('p2')}',$,'Pset_T',$,(#20));`], 2);
    const planner = new PlannerGuids(scale => scale === 1, isSharedContainerType);
    planner.plan(a);
    expect(planner.plan(b)).toEqual(new Map([[40, 40]]));
    expect(planner.plan(c)).toEqual(new Map());
  });
});
