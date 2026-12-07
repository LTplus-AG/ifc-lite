/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `dropEmptyContainers` (#3643): the "Merge Projects" recipe step that container
 * MATCHING (`mergeSites` / `mergeBuildings` / `mergeStoreys`) leaves behind.
 *
 * Asserted through the public `MergedExporter`, on the emitted STEP text: a
 * container that ends up holding nothing is not written, nothing that survives
 * still names it, and a container only a later model fills is kept.
 */

import { describe, it, expect } from 'vitest';
import { MergedExporter, type MergeModelInput } from './merged-exporter.js';
import { argRefs, classifyRefs, leadingGuid, refList } from './merged-empty-containers-refs.js';
import { collectRefsInByteRange } from './reference-collector.js';
import { asSourceBytes, type IfcDataStore } from '@ifc-lite/parser';

type MockEntityRef = { expressId: number; type: string; byteOffset: number; byteLength: number; lineNumber: number };
type MockDataStore = Omit<IfcDataStore, 'entityIndex'> & {
  entityIndex: { byId: Map<number, MockEntityRef>; byType: Map<string, number[]> };
};
type MockMergeModelInput = Omit<MergeModelInput, 'dataStore'> & { dataStore: MockDataStore };

/** Build a minimal IfcDataStore from `[expressId, type, stepText]` lines. */
function buildModel(id: string, entries: Array<[number, string, string]>): MockMergeModelInput {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const byId = new Map<number, MockEntityRef>();
  const byType = new Map<string, number[]>();
  let offset = 0;
  for (const [expressId, type, text] of entries) {
    const encoded = encoder.encode(text);
    const upper = type.toUpperCase();
    byId.set(expressId, { expressId, type: upper, byteOffset: offset, byteLength: encoded.byteLength, lineNumber: 0 });
    if (!byType.has(upper)) byType.set(upper, []);
    byType.get(upper)!.push(expressId);
    parts.push(encoded);
    offset += encoded.byteLength;
  }
  const source = new Uint8Array(offset);
  let pos = 0;
  for (const part of parts) {
    source.set(part, pos);
    pos += part.byteLength;
  }
  const dataStore = {
    fileSize: offset,
    schemaVersion: 'IFC4',
    entityCount: entries.length,
    parseTime: 0,
    source: asSourceBytes(source),
    entityIndex: { byId, byType },
  } as unknown as MockDataStore;
  return { id, name: id, dataStore };
}

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** A valid 22-char IFC GlobalId from a short, charset-safe label. */
const guid = (label: string): string => (label + '0'.repeat(22)).slice(0, 22);

/** Every `#N` reference in the output with no `#N=` definition. */
function danglingRefs(content: string): number[] {
  const defined = new Set<number>();
  for (const m of content.matchAll(/(^|\n)#(\d+)=/g)) defined.add(+m[2]);
  const dangling = new Set<number>();
  for (const m of content.matchAll(/#(\d+)/g)) {
    if (!defined.has(+m[1])) dangling.add(+m[1]);
  }
  return [...dangling].sort((a, b) => a - b);
}

/**
 * Project → Site → Building → two storeys; the wall sits on the storey named by
 * `wallStorey`, so the other storey holds nothing.
 */
function tree(salt: string, wallStorey: 4 | 5): MockMergeModelInput {
  return buildModel(`m${salt}`, [
    [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('p' + salt)}',$,'P',$,$,$,$,$,$);`],
    [2, 'IFCSITE', `#2=IFCSITE('${guid('s' + salt)}',$,'Site',$,$,$,$,$,$,$,$,$,$,$);`],
    [3, 'IFCBUILDING', `#3=IFCBUILDING('${guid('b' + salt)}',$,'Building',$,$,$,$,$,$,$,$,$);`],
    [4, 'IFCBUILDINGSTOREY', `#4=IFCBUILDINGSTOREY('${guid('g' + salt)}',$,'Level 0',$,$,$,$,$,$,0.);`],
    [5, 'IFCBUILDINGSTOREY', `#5=IFCBUILDINGSTOREY('${guid('f' + salt)}',$,'Level 1',$,$,$,$,$,$,3.);`],
    [6, 'IFCWALL', `#6=IFCWALL('${guid('w' + salt)}',$,'Wall',$,$,$,$,$,$);`],
    [7, 'IFCRELAGGREGATES', `#7=IFCRELAGGREGATES('${guid('a' + salt)}',$,$,$,#1,(#2));`],
    [8, 'IFCRELAGGREGATES', `#8=IFCRELAGGREGATES('${guid('c' + salt)}',$,$,$,#2,(#3));`],
    [9, 'IFCRELAGGREGATES', `#9=IFCRELAGGREGATES('${guid('d' + salt)}',$,$,$,#3,(#4,#5));`],
    [10, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', `#10=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('e' + salt)}',$,$,$,(#6),#${wallStorey});`],
  ]);
}

const OPTIONS = { schema: 'IFC4' as const, projectStrategy: 'keep-first' as const };

describe('MergedExporter dropEmptyContainers', () => {
  it('drops a storey no model fills, and leaves nothing naming it', () => {
    const merged = new MergedExporter([tree('0', 4), tree('1', 4)] as MergeModelInput[])
      .export({ ...OPTIONS, dropEmptyContainers: true });
    const content = decode(merged.content);

    expect(merged.stats.droppedContainerCount).toBe(1);
    expect(content).not.toContain("'Level 1'");
    expect(content).toContain("'Level 0'");
    // Its site and building only hold a storey, and survive on that alone.
    expect(content).toContain('=IFCSITE(');
    expect(content).toContain('=IFCBUILDING(');
    // The aggregation that listed both storeys is narrowed, not withheld.
    const storeyId = /#(\d+)=IFCBUILDINGSTOREY/.exec(content)![1];
    expect(content).toContain(`,(#${storeyId}));`);
    expect(danglingRefs(content)).toEqual([]);
  });

  it('keeps a container that only a later model fills', () => {
    // Model A's Level 1 is empty; model B's same-named storey carries the wall
    // and unifies onto it. Emptiness is a fact about the MERGED model.
    const merged = new MergedExporter([tree('0', 4), tree('1', 5)] as MergeModelInput[])
      .export({ ...OPTIONS, dropEmptyContainers: true });
    const content = decode(merged.content);

    expect(merged.stats.droppedContainerCount).toBe(0);
    expect(content).toContain("'Level 1'");
    expect(danglingRefs(content)).toEqual([]);
  });

  it('is off by default and inert when nothing is empty', () => {
    const models = () => [tree('0', 4), tree('1', 5)] as MergeModelInput[];
    const baseline = new MergedExporter(models()).export(OPTIONS);
    const asked = new MergedExporter(models()).export({ ...OPTIONS, dropEmptyContainers: true });

    expect(baseline.stats.droppedContainerCount).toBe(0);
    // The run that ASKED is the one that could misreport: with the flag absent
    // the count is 0 by construction, so only this assertion can catch a planner
    // that claims a drop it did not make.
    expect(asked.stats.droppedContainerCount).toBe(0);
    // Byte-identical: asking for the drop cannot perturb a merge with nothing
    // to drop (the header is deterministic apart from the timestamp, which both
    // exports take in the same test tick).
    expect(decode(asked.content).split('DATA;')[1]).toBe(decode(baseline.content).split('DATA;')[1]);
  });

  it('keeps an empty container a non-relationship entity names', () => {
    // Nothing can narrow a reference from a non-IfcRel entity, so dropping the
    // space would leave a dangling `#ref` — it stays instead.
    const model = buildModel('m0', [
      [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('p')}',$,'P',$,$,$,$,$,$);`],
      [2, 'IFCSPACE', `#2=IFCSPACE('${guid('sp')}',$,'Space',$,$,$,$,$,$,$,$);`],
      [3, 'IFCRELAGGREGATES', `#3=IFCRELAGGREGATES('${guid('a')}',$,$,$,#1,(#2));`],
      [4, 'IFCPRESENTATIONLAYERASSIGNMENT', '#4=IFCPRESENTATIONLAYERASSIGNMENT(\'L\',$,(#2),$);'],
    ]);
    const merged = new MergedExporter([model] as MergeModelInput[])
      .export({ ...OPTIONS, dropEmptyContainers: true });
    const content = decode(merged.content);

    expect(merged.stats.droppedContainerCount).toBe(0);
    expect(content).toContain('=IFCSPACE(');
    expect(danglingRefs(content)).toEqual([]);
  });

  it('drops an empty space and the relationships that only named it', () => {
    const model = buildModel('m0', [
      [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('p')}',$,'P',$,$,$,$,$,$);`],
      [2, 'IFCBUILDINGSTOREY', `#2=IFCBUILDINGSTOREY('${guid('g')}',$,'Level 0',$,$,$,$,$,$,0.);`],
      [3, 'IFCSPACE', `#3=IFCSPACE('${guid('sp')}',$,'Empty room',$,$,$,$,$,$,$,$);`],
      [4, 'IFCWALL', `#4=IFCWALL('${guid('w')}',$,'Wall',$,$,$,$,$,$);`],
      [5, 'IFCRELAGGREGATES', `#5=IFCRELAGGREGATES('${guid('a')}',$,$,$,#1,(#2));`],
      [6, 'IFCRELAGGREGATES', `#6=IFCRELAGGREGATES('${guid('c')}',$,$,$,#2,(#3));`],
      [7, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', `#7=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('e')}',$,$,$,(#4),#2);`],
      [8, 'IFCPROPERTYSET', `#8=IFCPROPERTYSET('${guid('ps')}',$,'Pset_SpaceCommon',$,());`],
      [9, 'IFCRELDEFINESBYPROPERTIES', `#9=IFCRELDEFINESBYPROPERTIES('${guid('r')}',$,$,$,(#3),#8);`],
    ]);
    const merged = new MergedExporter([model] as MergeModelInput[])
      .export({ ...OPTIONS, dropEmptyContainers: true });
    const content = decode(merged.content);

    expect(merged.stats.droppedContainerCount).toBe(1);
    expect(content).not.toContain('=IFCSPACE(');
    // The aggregation and the property assignment named only the dropped space,
    // so both go with it — while the storey that holds the wall stays.
    expect(content).not.toContain('=IFCRELDEFINESBYPROPERTIES(');
    expect(content).toContain('=IFCBUILDINGSTOREY(');
    expect(content).toContain('=IFCWALL(');
    // The property set itself is left behind, unreferenced but valid.
    expect(content).toContain('=IFCPROPERTYSET(');
    expect(danglingRefs(content)).toEqual([]);
  });

  // #3789 follow-up: `topLevelAttrs`'s record regex required its type name
  // immediately adjacent to '(' (no `\s*`, unlike the sibling fix this issue
  // made to entity-extractor.ts). Its two callers react to a parse failure
  // differently: `recordBlocks` treats it conservatively (every container the
  // unparseable line names is BLOCKED from dropping, masking the bug for a
  // relationship that names a container which should survive). `recordEdges`
  // has no such fallback -- a wrapped or commented IfcRelAggregates line
  // silently contributes no edge, so a storey it aggregates that would
  // otherwise be legitimately empty stays un-droppable, because the same line
  // also trips the `recordBlocks` fallback that blocks it. Net effect: before
  // this fix, a storey whose ONLY defining relationship line is wrapped or
  // commented can never be dropped, even when #3643 says it should be.
  it('drops an otherwise-empty storey whose aggregation line is wrapped across a CRLF', () => {
    const model = buildModel('m0', [
      [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('p')}',$,'P',$,$,$,$,$,$);`],
      [2, 'IFCBUILDING', `#2=IFCBUILDING('${guid('b')}',$,'Building',$,$,$,$,$,$,$,$,$);`],
      [3, 'IFCBUILDINGSTOREY', `#3=IFCBUILDINGSTOREY('${guid('g')}',$,'Empty level',$,$,$,$,$,$,0.);`],
      [4, 'IFCBUILDINGSTOREY', `#4=IFCBUILDINGSTOREY('${guid('h')}',$,'Occupied level',$,$,$,$,$,$,3.);`],
      [5, 'IFCWALL', `#5=IFCWALL('${guid('w')}',$,'Wall',$,$,$,$,$,$);`],
      [6, 'IFCRELAGGREGATES', `#6=IFCRELAGGREGATES('${guid('a')}',$,$,$,#1,(#2));`],
      // The empty storey's aggregation is wrapped -- the one under test.
      [7, 'IFCRELAGGREGATES', `#7=IFCRELAGGREGATES\r\n('${guid('c')}',$,$,$,#2,(#3));`],
      [8, 'IFCRELAGGREGATES', `#8=IFCRELAGGREGATES('${guid('d')}',$,$,$,#2,(#4));`],
      [9, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', `#9=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('e')}',$,$,$,(#5),#4);`],
    ]);
    const merged = new MergedExporter([model] as MergeModelInput[])
      .export({ ...OPTIONS, dropEmptyContainers: true });
    const content = decode(merged.content);

    expect(merged.stats.droppedContainerCount).toBe(1);
    expect(content).not.toContain("'Empty level'");
    expect(content).toContain("'Occupied level'");
    expect(content).toContain('=IFCBUILDING(');
    expect(danglingRefs(content)).toEqual([]);
  });

  it('drops an otherwise-empty storey whose aggregation line carries a comment before its "("', () => {
    const model = buildModel('m0', [
      [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('p')}',$,'P',$,$,$,$,$,$);`],
      [2, 'IFCBUILDING', `#2=IFCBUILDING('${guid('b')}',$,'Building',$,$,$,$,$,$,$,$,$);`],
      [3, 'IFCBUILDINGSTOREY', `#3=IFCBUILDINGSTOREY('${guid('g')}',$,'Empty level',$,$,$,$,$,$,0.);`],
      [4, 'IFCBUILDINGSTOREY', `#4=IFCBUILDINGSTOREY('${guid('h')}',$,'Occupied level',$,$,$,$,$,$,3.);`],
      [5, 'IFCWALL', `#5=IFCWALL('${guid('w')}',$,'Wall',$,$,$,$,$,$);`],
      [6, 'IFCRELAGGREGATES', `#6=IFCRELAGGREGATES('${guid('a')}',$,$,$,#1,(#2));`],
      // The empty storey's aggregation carries a comment before its "(" -- the
      // one under test.
      [7, 'IFCRELAGGREGATES', `#7=IFCRELAGGREGATES/* c */('${guid('c')}',$,$,$,#2,(#3));`],
      [8, 'IFCRELAGGREGATES', `#8=IFCRELAGGREGATES('${guid('d')}',$,$,$,#2,(#4));`],
      [9, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', `#9=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('e')}',$,$,$,(#5),#4);`],
    ]);
    const merged = new MergedExporter([model] as MergeModelInput[])
      .export({ ...OPTIONS, dropEmptyContainers: true });
    const content = decode(merged.content);

    expect(merged.stats.droppedContainerCount).toBe(1);
    expect(content).not.toContain("'Empty level'");
    expect(content).toContain("'Occupied level'");
    expect(content).toContain('=IFCBUILDING(');
    expect(danglingRefs(content)).toEqual([]);
  });

  // Adversarial-review gap: `singleRef` (and the `refList` items it feeds)
  // used to be the one caller in this file still on the narrow
  // `/^#(\d+)$/` regex, unlike `topLevelAttrs`'s record-prefix match above.
  //
  // A comment-wrapped LIST MEMBER (here, the aggregation's sole
  // `RelatedObjects` entry) failed `refList`'s `singleRef` match, so
  // `recordEdges` read the list as having no members at all — no edge, no
  // content. `recordBlocks`' independent `classifyRefs` pass then ALSO
  // failed to recognize it as a direct reference and fell back to treating
  // it as an unrewritable nested ref, force-blocking the storey from ever
  // being dropped — masking the recordEdges bug for every OTHER shape (an
  // over-cautious "never drop" is not itself visible as wrong output). The
  // one case that surfaces it: an otherwise-empty storey whose ONLY mention
  // is this corrupted list entry stays in the file instead of being dropped.
  it('drops an otherwise-empty storey whose aggregation list member is comment-wrapped', () => {
    const model = buildModel('m0', [
      [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('p')}',$,'P',$,$,$,$,$,$);`],
      [2, 'IFCBUILDING', `#2=IFCBUILDING('${guid('b')}',$,'Building',$,$,$,$,$,$,$,$,$);`],
      [3, 'IFCBUILDINGSTOREY', `#3=IFCBUILDINGSTOREY('${guid('g')}',$,'Empty level',$,$,$,$,$,$,0.);`],
      [4, 'IFCBUILDINGSTOREY', `#4=IFCBUILDINGSTOREY('${guid('h')}',$,'Occupied level',$,$,$,$,$,$,3.);`],
      [5, 'IFCWALL', `#5=IFCWALL('${guid('w')}',$,'Wall',$,$,$,$,$,$);`],
      [6, 'IFCRELAGGREGATES', `#6=IFCRELAGGREGATES('${guid('a')}',$,$,$,#1,(#2));`],
      // The empty storey's ONLY mention is this list member -- comment-wrapped,
      // the one under test.
      [7, 'IFCRELAGGREGATES', `#7=IFCRELAGGREGATES('${guid('c')}',$,$,$,#2,(/* void */#3));`],
      [8, 'IFCRELAGGREGATES', `#8=IFCRELAGGREGATES('${guid('d')}',$,$,$,#2,(#4));`],
      [9, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', `#9=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('e')}',$,$,$,(#5),#4);`],
    ]);
    const merged = new MergedExporter([model] as MergeModelInput[])
      .export({ ...OPTIONS, dropEmptyContainers: true });
    const content = decode(merged.content);

    expect(merged.stats.droppedContainerCount).toBe(1);
    expect(content).not.toContain("'Empty level'");
    expect(content).toContain("'Occupied level'");
    expect(content).toContain('=IFCBUILDING(');
    expect(danglingRefs(content)).toEqual([]);
  });

  // #12740: STEP `/* ... */` comments (including comments with apostrophes, `#`
  // or `=`) must be skipped before opening `'...'` string literals across the
  // empty-container reference scanners, matching Rust `line_edit::arg_refs`.
  it('argRefs, refList, classifyRefs, and leadingGuid skip comments and match collectRefsInByteRange (#12740)', () => {
    const encoder = new TextEncoder();
    const cases: Array<[string, number[]]> = [
      ["#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('g',$,$,/* it's */$,(#9),#6);", [9, 6]],
      ["#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('g',/* #99 it's */$,$,(#9),/* ' #88 */#6);", [9, 6]],
      ["#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('it''s #99',$,$,$,(#9),#6);", [9, 6]],
      ["#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('a /* not a comment',$,$,$,(#9),#6);", [9, 6]],
      ["#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('a\\S\\'#99',$,$,$,(#9),#6);", [9, 6]],
      ["#31/* k=v */=IFCRELCONTAINEDINSPATIALSTRUCTURE('g',$,$,$,(#9),#6);", [9, 6]],
      ["#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('g',$,$,/* unterminated #99", []],
      ["#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('g',$,$,/*/#99", []],
    ];
    for (const [line, expected] of cases) {
      const bytes = encoder.encode(line);
      expect(argRefs(line), `string: ${line}`).toEqual(expected);
      expect(argRefs(bytes), `bytes: ${line}`).toEqual(expected);
      // Parity with `collectRefsInByteRange` (which includes the leading `#31` id).
      expect(collectRefsInByteRange(bytes, 0, bytes.length).slice(1), `parity: ${line}`).toEqual(expected);
    }

    // Fragment with `=` inside a quoted string must not jump into the string.
    expect(argRefs("IFCCOMPOUND('a=b',#6)")).toEqual([6]);
    expect(classifyRefs("#4=IFCSOMETHING('g',IFCCOMPOUND('a=b',#6));")).toEqual([[6, true]]);

    // Comment-wrapped list attributes and comment-prefixed GlobalIds.
    expect(refList("/* it's */(#9,#6)/* end */")).toEqual([9, 6]);
    expect(classifyRefs("#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('g',$,$,$,/* it's */(#9),#6);")).toEqual([
      [9, false],
      [6, false],
    ]);
    expect(leadingGuid("#4=IFCBUILDINGSTOREY(/* it's */'0123456789012345678901',$,'Level 0',$,$,$,$,$,$,0.);"))
      .toBe('0123456789012345678901');
  });

  it('dropEmptyContainers keeps a container referenced past an apostrophe in a comment (#12740)', () => {
    // Non-relationship referrer with an apostrophe inside a `/* ... */` comment before `#2`:
    // before #12740, `argRefs` opened a fake string at `it's`, missed `#2`, and dropped the space.
    const blockedByCommentedReferrer = buildModel('m0', [
      [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('p')}',$,'P',$,$,$,$,$,$);`],
      [2, 'IFCSPACE', `#2=IFCSPACE('${guid('sp')}',$,'Space',$,$,$,$,$,$,$,$);`],
      [3, 'IFCRELAGGREGATES', `#3=IFCRELAGGREGATES('${guid('a')}',$,$,$,#1,(#2));`],
      [4, 'IFCPRESENTATIONLAYERASSIGNMENT', "#4=IFCPRESENTATIONLAYERASSIGNMENT('L',/* it's */$,(#2),$);"],
    ]);
    const blockedRes = new MergedExporter([blockedByCommentedReferrer] as MergeModelInput[])
      .export({ ...OPTIONS, dropEmptyContainers: true });
    const blockedOut = decode(blockedRes.content);
    expect(blockedRes.stats.droppedContainerCount).toBe(0);
    expect(blockedOut).toContain('=IFCSPACE(');
    expect(danglingRefs(blockedOut)).toEqual([]);

    // Later model filling an earlier model's storey through the exact `#12740` comment shape
    // plus a comment-wrapped RelatedElements list `/* it's */(#9)`: storey stays and wall keeps it.
    const m0 = buildModel('m0', [
      [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('p0')}',$,'P',$,$,$,$,$,$);`],
      [2, 'IFCSITE', `#2=IFCSITE('${guid('s0')}',$,'Site',$,$,$,$,$,$,$,$,$,$,$);`],
      [3, 'IFCBUILDING', `#3=IFCBUILDING('${guid('b0')}',$,'Building',$,$,$,$,$,$,$,$,$);`],
      [4, 'IFCBUILDINGSTOREY', `#4=IFCBUILDINGSTOREY('${guid('st')}',$,'Level 0',$,$,$,$,$,$,0.);`],
      [5, 'IFCRELAGGREGATES', `#5=IFCRELAGGREGATES('${guid('a0')}',$,$,$,#1,(#2));`],
      [6, 'IFCRELAGGREGATES', `#6=IFCRELAGGREGATES('${guid('c0')}',$,$,$,#2,(#3));`],
      [7, 'IFCRELAGGREGATES', `#7=IFCRELAGGREGATES('${guid('d0')}',$,$,$,#3,(#4));`],
    ]);
    const m1 = buildModel('m1', [
      [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('p1')}',$,'P',$,$,$,$,$,$);`],
      [2, 'IFCSITE', `#2=IFCSITE('${guid('s1')}',$,'Site',$,$,$,$,$,$,$,$,$,$,$);`],
      [3, 'IFCBUILDING', `#3=IFCBUILDING('${guid('b1')}',$,'Building',$,$,$,$,$,$,$,$,$);`],
      [6, 'IFCBUILDINGSTOREY', `#6=IFCBUILDINGSTOREY(/* it's */'${guid('st')}',$,'Level 0',$,$,$,$,$,$,0.);`],
      [9, 'IFCWALL', `#9=IFCWALL('${guid('w1')}',$,'Wall',$,$,$,$,$,$);`],
      [10, 'IFCRELAGGREGATES', `#10=IFCRELAGGREGATES('${guid('a1')}',$,$,$,#1,(#2));`],
      [11, 'IFCRELAGGREGATES', `#11=IFCRELAGGREGATES('${guid('c1')}',$,$,$,#2,(#3));`],
      [12, 'IFCRELAGGREGATES', `#12=IFCRELAGGREGATES('${guid('d1')}',$,$,$,#3,(#6));`],
      [31, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', `#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('e1')}',$,$,/* it's */$,/* it's */(#9),#6);`],
    ]);
    const merged = new MergedExporter([m0, m1] as MergeModelInput[])
      .export({ ...OPTIONS, dropEmptyContainers: true });
    const mergedOut = decode(merged.content);
    expect(merged.stats.droppedContainerCount).toBe(0);
    expect(mergedOut).toContain("'Level 0'");
    expect(mergedOut).toContain('=IFCRELCONTAINEDINSPATIALSTRUCTURE(');
    expect(danglingRefs(mergedOut)).toEqual([]);
  });

  // #12740 / PR #13018 review: planner (`unwrapStepListSlot`) and line rewriter
  // (`filterHiddenRefsFromRelationshipLine`) must agree on comment-prefixed and
  // comment-wrapped lists so dropping an empty container strips its `#id`
  // cleanly while preserving non-empty survivors with zero dangling references.
  it('rewrites comment-prefixed aggregation lists when dropping an empty container alongside a survivor (#12740)', () => {
    for (const relatedList of ['/* list */(#9,#6)', '/* list */(/* drop */#9,/* keep */#6)/* end */']) {
      const model = buildModel('m0', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('p')}',$,'P',$,$,$,$,$,$);`],
        [4, 'IFCBUILDING', `#4=IFCBUILDING('${guid('b')}',$,'Building',$,$,$,$,$,$,$,$,$);`],
        [6, 'IFCBUILDINGSTOREY', `#6=IFCBUILDINGSTOREY('${guid('k')}',$,'Occupied level',$,$,$,$,$,$,0.);`],
        [9, 'IFCBUILDINGSTOREY', `#9=IFCBUILDINGSTOREY('${guid('d')}',$,'Empty level',$,$,$,$,$,$,3.);`],
        [12, 'IFCWALL', `#12=IFCWALL('${guid('w')}',$,'Wall',$,$,$,$,$,$);`],
        [2, 'IFCRELAGGREGATES', `#2=IFCRELAGGREGATES('${guid('a')}',$,$,$,#1,(#4));`],
        [10, 'IFCRELAGGREGATES', `#10=IFCRELAGGREGATES('${guid('r')}',$,$,$,#4,${relatedList});`],
        [11, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', `#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('c')}',$,$,$,(#12),#6);`],
      ]);
      const merged = new MergedExporter([model] as MergeModelInput[])
        .export({ ...OPTIONS, dropEmptyContainers: true });
      const content = decode(merged.content);

      expect(merged.stats.droppedContainerCount, relatedList).toBe(1);
      expect(content, relatedList).not.toContain("'Empty level'");
      expect(content, relatedList).toContain("'Occupied level'");
      expect(content, relatedList).toMatch(/=IFCRELAGGREGATES\([^;]*#4,\/\* list \*\/\([^;)]*#6\)/);
      expect(content, relatedList).not.toMatch(/=IFCRELAGGREGATES\([^;]*#9\b/);
      expect(danglingRefs(content), relatedList).toEqual([]);
    }
  });
});
