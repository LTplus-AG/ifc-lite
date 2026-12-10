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
import { IfcParser, asSourceBytes, deterministicGlobalId } from '@ifc-lite/parser';
import { getCompleteEntityIndex, inSourceOrder } from './entity-iteration.js';
import { isSharedContainerType, readLocalGuids } from './merged-guid.js';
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
    guids: readLocalGuids(inSourceOrder(index), bytes), typeOf: id => index.get(id)!.type.toUpperCase(),
    origin: { schema: 'IFC4', scale: 1, bytes, index }, modelId: String(position), isFirst: position === 0, compatible: true,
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

  it('uses source byte order for firstLocal and marks repeated newly-introduced GlobalIds unknown (#12719)', async () => {
    const wallGuid = guid('wall');
    const a = await plannerModel([
      `#6=IFCWALL('${wallGuid}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);`,
    ], 0);
    // Out-of-order IDs in B: #9 (edited) precedes #6 (identical) in source bytes.
    const bEditedFirst = await plannerModel([
      `#9=IFCWALL('${wallGuid}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`,
      `#6=IFCWALL('${wallGuid}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);`,
    ], 1);
    const planner1 = new PlannerGuids(scale => scale === 1, isSharedContainerType);
    planner1.plan(a);
    expect(planner1.plan(bEditedFirst)).toEqual(new Map());

    // Out-of-order IDs in B: #9 (identical) precedes #6 (edited) in source bytes -> #9 unifies onto A's #6.
    const bIdenticalFirst = await plannerModel([
      `#9=IFCWALL('${wallGuid}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);`,
      `#6=IFCWALL('${wallGuid}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`,
    ], 1);
    const planner2 = new PlannerGuids(scale => scale === 1, isSharedContainerType);
    planner2.plan(a);
    expect(planner2.plan(bIdenticalFirst)).toEqual(new Map([[9, 6]]));

    // Newly-introduced GlobalId repeated inside introducing model A is recorded as unknown (matching Rust empty_guids.rs),
    // whether IDs are ascending or out of order.
    const dupGuid = guid('dupnew');
    for (const lines of [
      [`#6=IFCWALL('${dupGuid}',$,'Wall 1',$,$,$,$,'W-1',.STANDARD.);`, `#9=IFCWALL('${dupGuid}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);`],
      [`#9=IFCWALL('${dupGuid}',$,'Wall 1',$,$,$,$,'W-1',.STANDARD.);`, `#6=IFCWALL('${dupGuid}',$,'Wall 2',$,$,$,$,'W-2',.STANDARD.);`],
    ]) {
      const aDup = await plannerModel(lines, 0);
      const bRepeat = await plannerModel([
        `#6=IFCWALL('${dupGuid}',$,'Wall 1',$,$,$,$,'W-1',.STANDARD.);`,
      ], 1);
      const planner3 = new PlannerGuids(scale => scale === 1, isSharedContainerType);
      planner3.plan(aDup);
      expect(planner3.plan(bRepeat)).toEqual(new Map());
    }
  });

  it('skips a GlobalId the model still writes when replaying a re-stamp, so a later repeat unifies onto that record (#12719)', async () => {
    // Twin of the Rust `a_re_stamp_skips_a_global_id_its_model_still_writes_so_a_later_repeat_unifies_onto_that_record`.
    const wall = guid('wall'), k = deterministicGlobalId(`${wall}#1`);
    const a = await plannerModel([`#6=IFCWALL('${wall}',$,'Wall',$,$,$,$,'W-1',.STANDARD.);`], 0);
    const b = await plannerModel([
      `#6=IFCWALL('${wall}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`,
      `#7=IFCWALL('${k}',$,'Other',$,$,$,$,'W-2',.STANDARD.);`,
    ], 1);
    const c = await plannerModel([`#7=IFCWALL('${k}',$,'Other',$,$,$,$,'W-2',.STANDARD.);`], 2);
    const planner = new PlannerGuids(scale => scale === 1, isSharedContainerType);
    planner.plan(a);
    expect(planner.plan(b)).toEqual(new Map());
    expect(planner.plan(c)).toEqual(new Map([[7, 107]]));

    // B wrote K before the re-stamp skips it: that skip is certain, so the re-stamped copy is recorded and C's
    // repeat of it unifies.
    const bWroteK = await plannerModel([
      `#5=IFCWALL('${k}',$,'Other',$,$,$,$,'W-2',.STANDARD.);`,
      `#6=IFCWALL('${wall}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`,
    ], 1);
    const cRepeat = await plannerModel([`#6=IFCWALL('${deterministicGlobalId(`${wall}#1#0`)}',$,'Wall (edited)',$,$,$,$,'W-1',.STANDARD.);`], 2);
    const planner2 = new PlannerGuids(scale => scale === 1, isSharedContainerType);
    planner2.plan(a);
    expect(planner2.plan(bWroteK)).toEqual(new Map());
    expect(planner2.plan(cRepeat)).toEqual(new Map([[6, 106]]));
  });
  it('re-stamps repeated copies in source order, as Rust does, so a later repeat binds to the same copy (#12719)', async () => {
    // Twin of the Rust `re_stamps_repeated_copies_in_source_order_so_a_later_repeat_binds_to_the_same_copy`.
    const g = guid('wall'), j = deterministicGlobalId(`${g}#1`), k = deterministicGlobalId(`${g}#1#0`);
    const line = (id: number, gid: string, name: string) => `#${id}=IFCWALL('${gid}',$,'${name}',$,$,$,$,'W-1',.STANDARD.);`;
    const a = await plannerModel([line(6, g, 'Wall')], 0);
    // B lists #9 (X) before #6 (Y): X is re-stamped J and Y is re-stamped K.
    const b = await plannerModel([line(9, g, 'Wall X'), line(6, g, 'Wall Y'), line(10, guid('h'), 'Other')], 1);
    for (const [repeat, onto] of [[line(7, k, 'Wall Y'), 106], [line(7, j, 'Wall X'), 109]] as const) {
      const planner = new PlannerGuids(scale => scale === 1, isSharedContainerType);
      planner.plan(a);
      expect(planner.plan(b)).toEqual(new Map());
      expect(planner.plan(await plannerModel([repeat], 2))).toEqual(new Map([[7, onto]]));
    }
  });

  it('updates a kept product shape on adoption so later copies compare against it (#13132)', async () => {
    const wall = guid('wall');
    const wallModel = async (position: number, name: string, depth: string | null) => {
      const shape = depth === null ? [] : [
        '#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);',
        '#21=IFCDIRECTION((0.,0.,1.));',
        `#22=IFCEXTRUDEDAREASOLID(#20,#11,#21,${depth});`,
        "#23=IFCSHAPEREPRESENTATION(#12,'Body','SweptSolid',(#22));",
        '#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));',
      ];
      return plannerModel([
        '#10=IFCCARTESIANPOINT((0.,0.,0.));',
        '#11=IFCAXIS2PLACEMENT3D(#10,$,$);',
        "#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);",
        ...shape,
        `#25=IFCWALL('${wall}',$,'${name}',$,$,$,${depth === null ? '$' : '#24'},'W-1',.STANDARD.);`,
      ], position);
    };

    const p1 = new PlannerGuids(scale => scale === 1, isSharedContainerType);
    p1.plan(await wallModel(0, 'Wall', null));
    expect(p1.plan(await wallModel(1, 'Wall', '3.'))).toEqual(new Map([[25, 25]]));
    expect(p1.plan(await wallModel(2, 'Wall', '5.'))).toEqual(new Map());

    const p2 = new PlannerGuids(scale => scale === 1, isSharedContainerType);
    p2.plan(await wallModel(0, 'Wall', null));
    expect(p2.plan(await wallModel(1, 'Wall', '3.'))).toEqual(new Map([[25, 25]]));
    expect(p2.plan(await wallModel(2, 'Wall', '3.'))).toEqual(new Map([[25, 25]]));

    // Kept-apart copy whose Representation was `$`, adopting from C, rejects D's differing shape (both via original and minted GUID).
    const minted = deterministicGlobalId(`${wall}#1`);
    const mintedWall = async (position: number, depth: string) => plannerModel([
      '#10=IFCCARTESIANPOINT((0.,0.,0.));',
      '#11=IFCAXIS2PLACEMENT3D(#10,$,$);',
      "#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);",
      '#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);',
      '#21=IFCDIRECTION((0.,0.,1.));',
      `#22=IFCEXTRUDEDAREASOLID(#20,#11,#21,${depth});`,
      "#23=IFCSHAPEREPRESENTATION(#12,'Body','SweptSolid',(#22));",
      '#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));',
      `#25=IFCWALL('${minted}',$,'Wall (edited)',$,$,$,#24,'W-1',.STANDARD.);`,
    ], position);

    for (const [dMatches, dSource] of [[false, '5.'], [true, '3.']] as const) {
      for (const useMinted of [false, true]) {
        const p3 = new PlannerGuids(scale => scale === 1, isSharedContainerType);
        p3.plan(await wallModel(0, 'Wall', '1.'));
        expect(p3.plan(await wallModel(1, 'Wall (edited)', null))).toEqual(new Map());
        expect(p3.plan(await wallModel(2, 'Wall (edited)', '3.'))).toEqual(new Map([[25, 125]]));
        const d = useMinted ? await mintedWall(3, dSource) : await wallModel(3, 'Wall (edited)', dSource);
        expect(p3.plan(d)).toEqual(dMatches ? new Map([[25, 125]]) : new Map());
      }
    }
  });
});
