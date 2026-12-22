/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression guard for a dangling-reference class confirmed on #2398: a
 * `visibleOnly` STEP export drops hidden products from the DATA section but
 * used to emit every `IFCREL*` record verbatim from the source bytes.
 * `IFCREL*` is an unconditional root in `getVisibleEntityIds` (relationships
 * reference products, never the other way round, so they must be roots for
 * psets/materials/types to stay reachable), and the source-iteration loop in
 * `step-exporter.ts` copies a source record's bytes with only retype /
 * attribute / positional mutations applied — nothing filtered a `#N` whose
 * target the closure had just excluded.
 *
 * The result was a file with `#N` references that have no `#N=` defining
 * line. `entity-iteration.ts` states this package's own position on that
 * shape: "STEP output with dangling `#`-references that strict viewers (e.g.
 * BIM Vision) reject, and that makes lenient viewers fall geometry back to
 * the origin".
 *
 * Fixed by `filterHiddenRefsFromRelationshipLine` (`reference-collector.ts`),
 * called from both entity-emission passes in `step-exporter.ts` right after a
 * relationship's line is otherwise ready to write: a hidden id is dropped
 * from a nested list attribute (`RelatedObjects`, `RelatedElements`, …), and
 * a relationship is withheld outright when a hidden id sits in a bare scalar
 * attribute (`RelatingSpace`, `RelatedOpeningElement`, …) or when dropping it
 * from a list would leave that list empty. One syntactic rule covers every
 * `IFCREL*` subtype, including `IFCRELVOIDSELEMENT`'s mirror case (hidden
 * opening, visible host) that `propagateOpeningExclusions` did not reach —
 * that function only deletes the relation when the RELATING element is
 * hidden.
 */

import { describe, expect, it } from 'vitest';
import { MutablePropertyView, StoreEditor, type IfcAttributeValue } from '@ifc-lite/mutations';
import { asSourceBytes, type IfcDataStore } from '@ifc-lite/parser';
import { getEffectiveEntityIndex } from './effective-index.js';
import { StepExporter } from './step-exporter.js';
import { getVisibleEntityIds } from './visible-entity-ids.js';

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

type MockEntityRef = {
  expressId: number;
  type: string;
  byteOffset: number;
  byteLength: number;
  lineNumber: number;
};

/** Same shape as `sourceless-store-export.test.ts`'s file-parsed store. */
function buildParsedStore(entries: Array<[number, string, string]>): IfcDataStore {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const byId = new Map<number, MockEntityRef>();
  const byType = new Map<string, number[]>();
  let offset = 0;

  for (const [id, type, text] of entries) {
    const encoded = encoder.encode(text);
    const upper = type.toUpperCase();
    byId.set(id, { expressId: id, type: upper, byteOffset: offset, byteLength: encoded.byteLength, lineNumber: 0 });
    if (!byType.has(upper)) byType.set(upper, []);
    byType.get(upper)!.push(id);
    parts.push(encoded);
    offset += encoded.byteLength;
  }

  const source = new Uint8Array(offset);
  let position = 0;
  for (const part of parts) {
    source.set(part, position);
    position += part.byteLength;
  }

  return {
    fileSize: offset,
    schemaVersion: 'IFC4',
    entityCount: entries.length,
    parseTime: 0,
    source: asSourceBytes(source),
    entityIndex: { byId, byType },
  } as unknown as IfcDataStore;
}

/** Every `#N` referenced in the output that has no `#N=` defining line. */
function findDanglingRefs(content: string): number[] {
  const defined = new Set<number>();
  for (const m of content.matchAll(/(^|\n)#(\d+)=/g)) defined.add(+m[2]);
  const dangling = new Set<number>();
  for (const m of content.matchAll(/#(\d+)/g)) {
    const id = +m[1];
    if (!defined.has(id)) dangling.add(id);
  }
  return [...dangling].sort((a, b) => a - b);
}

const PROJECT = "#1=IFCPROJECT('0proj0000000000000000',$,'P',$,$,$,$,$,$);\n";
const STOREY = "#2=IFCBUILDINGSTOREY('0stor0000000000000000',$,'S',$,$,$,$,$,$,0.);\n";

describe('visibleOnly does not emit dangling references to excluded products', () => {
  it('leaves the hidden wall in IfcRelContainedInSpatialStructure.RelatedElements', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [3, 'IFCWALL', "#3=IFCWALL('0walA0000000000000000',$,'KeptWall',$,$,$,$,$);\n"],
      [4, 'IFCWALL', "#4=IFCWALL('0walB0000000000000000',$,'HiddenWall',$,$,$,$,$);\n"],
      [21, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', "#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('0cont0000000000000000',$,$,$,(#3,#4),#2);\n"],
      [24, 'IFCRELAGGREGATES', "#24=IFCRELAGGREGATES('0aggr0000000000000000',$,$,$,#1,(#2));\n"],
    ]);

    const content = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([4]),
    }).content);

    // The exclusion itself is correct and deliberate.
    expect(content).not.toContain('#4=IFCWALL');
    // The reference to it is not. Measured: the emitted line is
    // `#21=IFCRELCONTAINEDINSPATIALSTRUCTURE(...,(#3,#4),#2);` — `#4` dangles.
    expect(findDanglingRefs(content)).toEqual([]);
    // No dangling refs must come from REWRITING the list, not from
    // withholding #21 wholesale: the relationship survives with the kept
    // wall still contained and only the hidden one dropped.
    const rel21 = content.match(/^#21=IFCRELCONTAINEDINSPATIALSTRUCTURE\((.*)\);$/m);
    expect(rel21).not.toBeNull();
    expect(rel21![1]).toContain('(#3)');
    expect(rel21![1]).not.toContain('#4');
  });

  it('leaves the hidden wall in IfcRelDefinesByProperties / IfcRelDefinesByType RelatedObjects', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [4, 'IFCWALL', "#4=IFCWALL('0walB0000000000000000',$,'HiddenWall',$,$,$,$,$);\n"],
      [10, 'IFCPROPERTYSET', "#10=IFCPROPERTYSET('0pset0000000000000000',$,'Pset_WallCommon',$,(#11));\n"],
      [11, 'IFCPROPERTYSINGLEVALUE', "#11=IFCPROPERTYSINGLEVALUE('Reference',$,IFCTEXT('R1'),$);\n"],
      [12, 'IFCWALLTYPE', "#12=IFCWALLTYPE('0wtyp0000000000000000',$,'WT',$,$,$,$,$,$,.STANDARD.);\n"],
      [22, 'IFCRELDEFINESBYPROPERTIES', "#22=IFCRELDEFINESBYPROPERTIES('0rdbp0000000000000000',$,$,$,(#4),#10);\n"],
      [23, 'IFCRELDEFINESBYTYPE', "#23=IFCRELDEFINESBYTYPE('0rdbt0000000000000000',$,$,$,(#4),#12);\n"],
    ]);

    const content = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([4]),
    }).content);

    expect(content).not.toContain('#4=IFCWALL');
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('leaves the hidden space in IfcRelSpaceBoundary.RelatingSpace', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [3, 'IFCWALL', "#3=IFCWALL('0walA0000000000000000',$,'KeptWall',$,$,$,$,$);\n"],
      [6, 'IFCSPACE', "#6=IFCSPACE('0spac0000000000000000',$,'HiddenSpace',$,$,$,$,$,$,$);\n"],
      [25, 'IFCRELSPACEBOUNDARY', "#25=IFCRELSPACEBOUNDARY('0rsbd0000000000000000',$,$,$,#6,#3,$,.PHYSICAL.,.EXTERNAL.);\n"],
    ]);

    const content = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([6]),
    }).content);

    expect(content).not.toContain('#6=IFCSPACE');
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('leaves a hidden OPENING in IfcRelVoidsElement — the mirror of the case propagateOpeningExclusions covers', () => {
    // `propagateOpeningExclusions` deletes the relation from `roots` when the
    // RELATING element is hidden. Here the relating wall is visible and the
    // RELATED opening is what the caller hid, so that branch never fires.
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [3, 'IFCWALL', "#3=IFCWALL('0walA0000000000000000',$,'VisibleWall',$,$,$,$,$);\n"],
      [5, 'IFCOPENINGELEMENT', "#5=IFCOPENINGELEMENT('0open0000000000000000',$,'HiddenOpening',$,$,$,$,$);\n"],
      [20, 'IFCRELVOIDSELEMENT', "#20=IFCRELVOIDSELEMENT('0void0000000000000000',$,$,$,#3,#5);\n"],
    ]);

    const content = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([5]),
    }).content);

    expect(content).not.toContain('#5=IFCOPENINGELEMENT');
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('leaves the non-isolated wall in the containment relation under isolation', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [3, 'IFCWALL', "#3=IFCWALL('0walA0000000000000000',$,'Isolated',$,$,$,$,$);\n"],
      [4, 'IFCWALL', "#4=IFCWALL('0walB0000000000000000',$,'Other',$,$,$,$,$);\n"],
      [21, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', "#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('0cont0000000000000000',$,$,$,(#3,#4),#2);\n"],
    ]);

    const content = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
      isolatedEntityIds: new Set([3]),
    }).content);

    expect(content).not.toContain('#4=IFCWALL');
    expect(findDanglingRefs(content)).toEqual([]);
  });
});

/**
 * #2548: hiding an element must also keep its associated data out of the
 * file, not just its own defining line and geometry. Before the fix, the
 * `IFCRELDEFINESBYPROPERTIES` root was emitted unconditionally and the
 * closure walked THROUGH it into the pset and its atoms — which are not
 * products, so were never in `excludeIds` — shipping the hidden element's
 * property values as an orphaned line nothing in the output names.
 *
 * `getVisibleEntityIds` treating every `IFCREL*` as an unconditional root is
 * still correct — relationships must stay reachable so a VISIBLE element's
 * psets, materials, types etc. survive. The gap was that the closure walk
 * did not check whether a relationship's own line would survive
 * `filterHiddenRefsFromRelationshipLine` before using it as a bridge into
 * its target. A relationship whose every subject is hidden now propagates no
 * forward references at all, so its target becomes unreachable and is
 * dropped from the closure — the same test this file already applies to
 * `IFCREL*` lines themselves, run one step earlier.
 */
describe('visibleOnly does not ship a hidden element’s associated data (#2548)', () => {
  it('drops Pset content reachable only from the hidden wall', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [4, 'IFCWALL', "#4=IFCWALL('0walB0000000000000000',$,'HiddenWall',$,$,$,$,$);\n"],
      [10, 'IFCPROPERTYSET', "#10=IFCPROPERTYSET('0pset0000000000000000',$,'Pset_Custom',$,(#11));\n"],
      [11, 'IFCPROPERTYSINGLEVALUE', "#11=IFCPROPERTYSINGLEVALUE('Cost',$,IFCTEXT('CONFIDENTIAL'),$);\n"],
      [22, 'IFCRELDEFINESBYPROPERTIES', "#22=IFCRELDEFINESBYPROPERTIES('0rdbp0000000000000000',$,$,$,(#4),#10);\n"],
    ]);

    const content = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([4]),
    }).content);

    expect(content).not.toContain('#4=IFCWALL');
    expect(content).not.toContain('CONFIDENTIAL');
    expect(content).not.toContain('IFCPROPERTYSET');
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('drops quantity sets, the type object, material and classification associated only with the hidden wall', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [4, 'IFCWALL', "#4=IFCWALL('0walB0000000000000000',$,'HiddenWall',$,$,$,$,$);\n"],
      [13, 'IFCELEMENTQUANTITY', "#13=IFCELEMENTQUANTITY('0qset0000000000000000',$,'Qto_WallBaseQuantities',$,(#14));\n"],
      [14, 'IFCQUANTITYLENGTH', "#14=IFCQUANTITYLENGTH('Length',$,$,42.);\n"],
      [23, 'IFCRELDEFINESBYPROPERTIES', "#23=IFCRELDEFINESBYPROPERTIES('0rdbq0000000000000000',$,$,$,(#4),#13);\n"],
      [12, 'IFCWALLTYPE', "#12=IFCWALLTYPE('0wtyp0000000000000000',$,'SecretWallType',$,$,$,$,$,$,.STANDARD.);\n"],
      [24, 'IFCRELDEFINESBYTYPE', "#24=IFCRELDEFINESBYTYPE('0rdbt0000000000000000',$,$,$,(#4),#12);\n"],
      [15, 'IFCMATERIAL', "#15=IFCMATERIAL('SecretMaterial',$,$);\n"],
      [25, 'IFCRELASSOCIATESMATERIAL', "#25=IFCRELASSOCIATESMATERIAL('0rdam0000000000000000',$,$,$,(#4),#15);\n"],
      [16, 'IFCCLASSIFICATION', "#16=IFCCLASSIFICATION($,$,$,'SecretClassificationSource');\n"],
      [17, 'IFCCLASSIFICATIONREFERENCE', "#17=IFCCLASSIFICATIONREFERENCE($,'SEC.001','SecretClassRef',#16,$,$);\n"],
      [26, 'IFCRELASSOCIATESCLASSIFICATION', "#26=IFCRELASSOCIATESCLASSIFICATION('0rdac0000000000000000',$,$,$,(#4),#17);\n"],
    ]);

    const content = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([4]),
    }).content);

    expect(content).not.toContain('#4=IFCWALL');
    expect(content).not.toContain('IFCELEMENTQUANTITY');
    expect(content).not.toContain('IFCWALLTYPE');
    expect(content).not.toContain('IFCMATERIAL');
    expect(content).not.toContain('SecretClassificationSource');
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('control: a VISIBLE wall’s pset, material and type still ship, filter is not over-broad', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [3, 'IFCWALL', "#3=IFCWALL('0walA0000000000000000',$,'KeptWall',$,$,$,$,$);\n"],
      [10, 'IFCPROPERTYSET', "#10=IFCPROPERTYSET('0pset0000000000000000',$,'Pset_Custom',$,(#11));\n"],
      [11, 'IFCPROPERTYSINGLEVALUE', "#11=IFCPROPERTYSINGLEVALUE('Cost',$,IFCTEXT('VISIBLE_COST'),$);\n"],
      [22, 'IFCRELDEFINESBYPROPERTIES', "#22=IFCRELDEFINESBYPROPERTIES('0rdbp0000000000000000',$,$,$,(#3),#10);\n"],
      [15, 'IFCMATERIAL', "#15=IFCMATERIAL('VisibleMaterial',$,$);\n"],
      [25, 'IFCRELASSOCIATESMATERIAL', "#25=IFCRELASSOCIATESMATERIAL('0rdam0000000000000000',$,$,$,(#3),#15);\n"],
    ]);

    const content = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
    }).content);

    expect(content).toContain('#3=IFCWALL');
    expect(content).toContain('VISIBLE_COST');
    expect(content).toContain('VisibleMaterial');
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('keeps a pset shared by a visible AND a hidden wall — the relationship line drops the hidden member, not the pset', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [3, 'IFCWALL', "#3=IFCWALL('0walA0000000000000000',$,'KeptWall',$,$,$,$,$);\n"],
      [4, 'IFCWALL', "#4=IFCWALL('0walB0000000000000000',$,'HiddenWall',$,$,$,$,$);\n"],
      [10, 'IFCPROPERTYSET', "#10=IFCPROPERTYSET('0pset0000000000000000',$,'Pset_Shared',$,(#11));\n"],
      [11, 'IFCPROPERTYSINGLEVALUE', "#11=IFCPROPERTYSINGLEVALUE('Reference',$,IFCTEXT('SHARED'),$);\n"],
      [22, 'IFCRELDEFINESBYPROPERTIES', "#22=IFCRELDEFINESBYPROPERTIES('0rdbp0000000000000000',$,$,$,(#3,#4),#10);\n"],
    ]);

    const content = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([4]),
    }).content);

    expect(content).not.toContain('#4=IFCWALL');
    expect(content).toContain('#3=IFCWALL');
    expect(content).toContain('SHARED');
    expect(findDanglingRefs(content)).toEqual([]);
  });

  // CodeRabbit finding on #2637: the closure's own `extractRelationshipRefGroups`
  // parser (`reference-collector.ts`) only pushed MATCHED `#N` items into a
  // list group, so a list holding one hidden ref alongside a non-reference
  // item collapsed to "every remaining id excluded" and blocked bridging.
  // `filterHiddenRefsFromRelationshipLine` — the function that actually
  // decides whether the relationship's OWN line survives — treats that same
  // non-reference item as an unconditional survivor (it only ever drops an
  // `#N` item), so the line was never going to be withheld. The two
  // predicates disagreeing dropped a visible pset from the closure the
  // emitted line still names. Purely SYNTACTIC (this file's own header notes
  // the fix applies to every `IFCREL*` shape, not just schema-realistic
  // ones), so the inline `IFCLABEL('X')` list member below does not need to
  // be a real IFC attribute value — only a non-`#N` list item.
  it('bridges into the pset when a hidden ref sits in a list alongside a non-reference survivor', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [4, 'IFCWALL', "#4=IFCWALL('0walB0000000000000000',$,'HiddenWall',$,$,$,$,$);\n"],
      [10, 'IFCPROPERTYSET', "#10=IFCPROPERTYSET('0pset0000000000000000',$,'Pset_Custom',$,(#11));\n"],
      [11, 'IFCPROPERTYSINGLEVALUE', "#11=IFCPROPERTYSINGLEVALUE('Cost',$,IFCTEXT('SURVIVOR_COST'),$);\n"],
      [22, 'IFCRELDEFINESBYPROPERTIES', "#22=IFCRELDEFINESBYPROPERTIES('0rdbp0000000000000000',$,$,$,(#4,IFCLABEL('X')),#10);\n"],
    ]);

    const content = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([4]),
    }).content);

    expect(content).not.toContain('#4=IFCWALL');
    expect(content).toContain('SURVIVOR_COST');
    expect(content).toContain('#10=IFCPROPERTYSET');
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('retains hosted IfcOpeningElement, IfcRelVoidsElement, and IfcRelFillsElement when host wall and filler door are isolated', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [3, 'IFCWALL', "#3=IFCWALL('0walA0000000000000000',$,'IsolatedWall',$,$,$,$,$);\n"],
      [4, 'IFCWALL', "#4=IFCWALL('0walB0000000000000000',$,'OtherWall',$,$,$,$,$);\n"],
      [5, 'IFCOPENINGELEMENT', "#5=IFCOPENINGELEMENT('0open0000000000000000',$,'HostedOpening',$,$,$,$,$);\n"],
      [6, 'IFCDOOR', "#6=IFCDOOR('0door0000000000000000',$,'HostedDoor',$,$,$,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_LEFT.,$);\n"],
      [7, 'IFCOPENINGELEMENT', "#7=IFCOPENINGELEMENT('0openB000000000000000',$,'OtherOpening',$,$,$,$,$);\n"],
      [20, 'IFCRELVOIDSELEMENT', "#20=IFCRELVOIDSELEMENT('0voidA000000000000000',$,$,$,#3,#5);\n"],
      [21, 'IFCRELFILLSELEMENT', "#21=IFCRELFILLSELEMENT('0fillA000000000000000',$,$,$,#5,#6);\n"],
      [22, 'IFCRELVOIDSELEMENT', "#22=IFCRELVOIDSELEMENT('0voidB000000000000000',$,$,$,#4,#7);\n"],
    ]);

    const wallAndDoor = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
      isolatedEntityIds: new Set([3, 6]),
    }).content);
    expect(wallAndDoor).toContain('#3=IFCWALL');
    expect(wallAndDoor).toContain('#5=IFCOPENINGELEMENT');
    expect(wallAndDoor).toContain('#6=IFCDOOR');
    expect(wallAndDoor).toContain('#20=IFCRELVOIDSELEMENT');
    expect(wallAndDoor).toContain('#21=IFCRELFILLSELEMENT');
    expect(wallAndDoor).not.toContain('#4=IFCWALL');
    expect(wallAndDoor).not.toContain('#7=IFCOPENINGELEMENT');
    expect(wallAndDoor).not.toContain('#22=IFCRELVOIDSELEMENT');
    expect(findDanglingRefs(wallAndDoor)).toEqual([]);

    // Isolating only the host wall preserves its opening cutout without pulling the unselected door.
    const wallOnly = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
      isolatedEntityIds: new Set([3]),
    }).content);
    expect(wallOnly).toContain('#3=IFCWALL');
    expect(wallOnly).toContain('#5=IFCOPENINGELEMENT');
    expect(wallOnly).toContain('#20=IFCRELVOIDSELEMENT');
    expect(wallOnly).not.toContain('#6=IFCDOOR');
    expect(wallOnly).not.toContain('#21=IFCRELFILLSELEMENT');
    expect(findDanglingRefs(wallOnly)).toEqual([]);

    // Explicitly hiding the opening overrides host-driven promotion.
    const hiddenOpening = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([5]),
      isolatedEntityIds: new Set([3, 6]),
    }).content);
    expect(hiddenOpening).toContain('#3=IFCWALL');
    expect(hiddenOpening).not.toContain('#5=IFCOPENINGELEMENT');
    expect(hiddenOpening).not.toContain('#20=IFCRELVOIDSELEMENT');
    expect(hiddenOpening).not.toContain('#21=IFCRELFILLSELEMENT');
    expect(findDanglingRefs(hiddenOpening)).toEqual([]);

    // Isolating only an opening without its host still excludes the orphaned opening.
    const openingWithoutHost = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
      isolatedEntityIds: new Set([7]),
    }).content);
    expect(openingWithoutHost).not.toContain('#4=IFCWALL');
    expect(openingWithoutHost).not.toContain('#7=IFCOPENINGELEMENT');
    expect(openingWithoutHost).not.toContain('#22=IFCRELVOIDSELEMENT');
    expect(findDanglingRefs(openingWithoutHost)).toEqual([]);
  });

  it('retains hosted IfcProjectionElement under isolation unless explicitly hidden', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [3, 'IFCWALL', "#3=IFCWALL('0walA0000000000000000',$,'IsolatedWall',$,$,$,$,$);\n"],
      [8, 'IFCPROJECTIONELEMENT', "#8=IFCPROJECTIONELEMENT('0proj0000000000000000',$,'WallProjection',$,$,$,$,$);\n"],
      [23, 'IFCRELPROJECTSELEMENT', "#23=IFCRELPROJECTSELEMENT('0rprj0000000000000000',$,$,$,#3,#8);\n"],
    ]);

    const kept = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
      isolatedEntityIds: new Set([3]),
    }).content);
    expect(kept).toContain('#8=IFCPROJECTIONELEMENT');
    expect(kept).toContain('#23=IFCRELPROJECTSELEMENT');
    expect(findDanglingRefs(kept)).toEqual([]);
  });
});

describe('host-feature indexed visibility traversal regressions', () => {
  it.each(['visible-host-first', 'hidden-host-first'] as const)(
    'preserves a multi-host feature when at least one host survives (%s)',
    (order) => {
      const rels: Array<[number, string, string]> = order === 'visible-host-first'
        ? [
          [20, 'IFCRELVOIDSELEMENT', "#20=IFCRELVOIDSELEMENT('0voidA000000000000000',$,$,$,#3,#5);\n"],
          [21, 'IFCRELVOIDSELEMENT', "#21=IFCRELVOIDSELEMENT('0voidB000000000000000',$,$,$,#4,#5);\n"],
        ]
        : [
          [21, 'IFCRELVOIDSELEMENT', "#21=IFCRELVOIDSELEMENT('0voidB000000000000000',$,$,$,#4,#5);\n"],
          [20, 'IFCRELVOIDSELEMENT', "#20=IFCRELVOIDSELEMENT('0voidA000000000000000',$,$,$,#3,#5);\n"],
        ];

      const store = buildParsedStore([
        [1, 'IFCPROJECT', PROJECT],
        [2, 'IFCBUILDINGSTOREY', STOREY],
        [3, 'IFCWALL', "#3=IFCWALL('0walA0000000000000000',$,'KeptWall',$,$,$,$,$);\n"],
        [4, 'IFCWALL', "#4=IFCWALL('0walB0000000000000000',$,'HiddenWall',$,$,$,$,$);\n"],
        [5, 'IFCOPENINGELEMENT', "#5=IFCOPENINGELEMENT('0openS000000000000000',$,'SharedOpening',$,$,$,$,$);\n"],
        ...rels,
      ]);

      // Isolation of one host keeps the shared feature and drops only the hidden host's relation.
      const isolated = decode(new StepExporter(store).export({
        schema: 'IFC4',
        visibleOnly: true,
        hiddenEntityIds: new Set<number>(),
        isolatedEntityIds: new Set([3]),
      }).content);
      expect(isolated).toContain('#3=IFCWALL');
      expect(isolated).toContain('#5=IFCOPENINGELEMENT');
      expect(isolated).toContain('#20=IFCRELVOIDSELEMENT');
      expect(isolated).not.toContain('#4=IFCWALL');
      expect(isolated).not.toContain('#21=IFCRELVOIDSELEMENT');
      expect(findDanglingRefs(isolated)).toEqual([]);

      // Filtered mode hiding one host keeps the shared feature for the remaining visible host.
      const filteredOneHidden = decode(new StepExporter(store).export({
        schema: 'IFC4',
        visibleOnly: true,
        hiddenEntityIds: new Set([4]),
      }).content);
      expect(filteredOneHidden).toContain('#3=IFCWALL');
      expect(filteredOneHidden).toContain('#5=IFCOPENINGELEMENT');
      expect(filteredOneHidden).toContain('#20=IFCRELVOIDSELEMENT');
      expect(filteredOneHidden).not.toContain('#4=IFCWALL');
      expect(filteredOneHidden).not.toContain('#21=IFCRELVOIDSELEMENT');
      expect(findDanglingRefs(filteredOneHidden)).toEqual([]);

      // Hiding every host excludes the shared feature and both relations.
      const bothHidden = decode(new StepExporter(store).export({
        schema: 'IFC4',
        visibleOnly: true,
        hiddenEntityIds: new Set([3, 4]),
      }).content);
      expect(bothHidden).not.toContain('#5=IFCOPENINGELEMENT');
      expect(bothHidden).not.toContain('#20=IFCRELVOIDSELEMENT');
      expect(bothHidden).not.toContain('#21=IFCRELVOIDSELEMENT');
      expect(findDanglingRefs(bothHidden)).toEqual([]);

      // Explicitly hiding the shared feature is never overridden by a visible host.
      const explicitlyHidden = decode(new StepExporter(store).export({
        schema: 'IFC4',
        visibleOnly: true,
        hiddenEntityIds: new Set([5]),
        isolatedEntityIds: new Set([3, 5]),
      }).content);
      expect(explicitlyHidden).toContain('#3=IFCWALL');
      expect(explicitlyHidden).not.toContain('#5=IFCOPENINGELEMENT');
      expect(explicitlyHidden).not.toContain('#20=IFCRELVOIDSELEMENT');
      expect(explicitlyHidden).not.toContain('#21=IFCRELVOIDSELEMENT');
      expect(findDanglingRefs(explicitlyHidden)).toEqual([]);
    },
  );

  it('propagates unordered feature chains for inclusion and exclusion without reintroducing hidden intermediates', () => {
    // Relationships are intentionally reversed: SubOpening <- Opening <- Projection <- Wall.
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [3, 'IFCWALL', "#3=IFCWALL('0walC0000000000000000',$,'ChainWall',$,$,$,$,$);\n"],
      [5, 'IFCPROJECTIONELEMENT', "#5=IFCPROJECTIONELEMENT('0projC000000000000000',$,'WallProj',$,$,$,$,$);\n"],
      [6, 'IFCOPENINGELEMENT', "#6=IFCOPENINGELEMENT('0openC000000000000000',$,'ProjHole',$,$,$,$,$);\n"],
      [7, 'IFCOPENINGELEMENT', "#7=IFCOPENINGELEMENT('0subC0000000000000000',$,'SubHole',$,$,$,$,$);\n"],
      [8, 'IFCDOOR', "#8=IFCDOOR('0doorC000000000000000',$,'HoleFill',$,$,$,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_LEFT.,$);\n"],
      [23, 'IFCRELVOIDSELEMENT', "#23=IFCRELVOIDSELEMENT('0rel3C000000000000000',$,$,$,#6,#7);\n"],
      [22, 'IFCRELVOIDSELEMENT', "#22=IFCRELVOIDSELEMENT('0rel2C000000000000000',$,$,$,#5,#6);\n"],
      [21, 'IFCRELPROJECTSELEMENT', "#21=IFCRELPROJECTSELEMENT('0rel1C000000000000000',$,$,$,#3,#5);\n"],
      [24, 'IFCRELFILLSELEMENT', "#24=IFCRELFILLSELEMENT('0fillC000000000000000',$,$,$,#6,#8);\n"],
    ]);

    // Isolating the root wall promotes the full reversed chain without pulling the unselected filler door.
    const wallIsolated = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
      isolatedEntityIds: new Set([3]),
    }).content);
    expect(wallIsolated).toContain('#3=IFCWALL');
    expect(wallIsolated).toContain('#5=IFCPROJECTIONELEMENT');
    expect(wallIsolated).toContain('#6=IFCOPENINGELEMENT');
    expect(wallIsolated).toContain('#7=IFCOPENINGELEMENT');
    expect(wallIsolated).toContain('#21=IFCRELPROJECTSELEMENT');
    expect(wallIsolated).toContain('#22=IFCRELVOIDSELEMENT');
    expect(wallIsolated).toContain('#23=IFCRELVOIDSELEMENT');
    expect(wallIsolated).not.toContain('#8=IFCDOOR');
    expect(wallIsolated).not.toContain('#24=IFCRELFILLSELEMENT');
    expect(findDanglingRefs(wallIsolated)).toEqual([]);

    // Hiding an intermediate feature blocks downstream promotion even if downstream IDs are isolated.
    const hiddenMiddle = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([5]),
      isolatedEntityIds: new Set([3, 6, 7]),
    }).content);
    expect(hiddenMiddle).toContain('#3=IFCWALL');
    expect(hiddenMiddle).not.toContain('#5=IFCPROJECTIONELEMENT');
    expect(hiddenMiddle).not.toContain('#6=IFCOPENINGELEMENT');
    expect(hiddenMiddle).not.toContain('#7=IFCOPENINGELEMENT');
    expect(hiddenMiddle).not.toContain('#21=IFCRELPROJECTSELEMENT');
    expect(hiddenMiddle).not.toContain('#22=IFCRELVOIDSELEMENT');
    expect(hiddenMiddle).not.toContain('#23=IFCRELVOIDSELEMENT');
    expect(findDanglingRefs(hiddenMiddle)).toEqual([]);

    // Filtered hiding of the host wall excludes the whole chain while keeping the separate door product.
    const hiddenWall = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([3]),
    }).content);
    expect(hiddenWall).not.toContain('#3=IFCWALL');
    expect(hiddenWall).not.toContain('#5=IFCPROJECTIONELEMENT');
    expect(hiddenWall).not.toContain('#6=IFCOPENINGELEMENT');
    expect(hiddenWall).not.toContain('#7=IFCOPENINGELEMENT');
    expect(hiddenWall).toContain('#8=IFCDOOR');
    expect(hiddenWall).not.toContain('#24=IFCRELFILLSELEMENT');
    expect(findDanglingRefs(hiddenWall)).toEqual([]);
  });

  it('preserves fills, holes, filtered visibility, and exact subsetEntityIds contracts', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [3, 'IFCWALL', "#3=IFCWALL('0walF0000000000000000',$,'HostWall',$,$,$,$,$);\n"],
      [5, 'IFCOPENINGELEMENT', "#5=IFCOPENINGELEMENT('0openF000000000000000',$,'WallHole',$,$,$,$,$);\n"],
      [6, 'IFCDOOR', "#6=IFCDOOR('0doorF000000000000000',$,'FillDoor',$,$,$,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_LEFT.,$);\n"],
      [9, 'IFCOPENINGELEMENT', "#9=IFCOPENINGELEMENT('0peepF000000000000000',$,'DoorHole',$,$,$,$,$);\n"],
      [20, 'IFCRELVOIDSELEMENT', "#20=IFCRELVOIDSELEMENT('0vwalF000000000000000',$,$,$,#3,#5);\n"],
      [21, 'IFCRELFILLSELEMENT', "#21=IFCRELFILLSELEMENT('0fillF000000000000000',$,$,$,#5,#6);\n"],
      [22, 'IFCRELVOIDSELEMENT', "#22=IFCRELVOIDSELEMENT('0vdorF000000000000000',$,$,$,#6,#9);\n"],
    ]);

    // Isolating only the door keeps its own hosted hole without pulling the wall or wall opening.
    const doorOnly = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
      isolatedEntityIds: new Set([6]),
    }).content);
    expect(doorOnly).toContain('#6=IFCDOOR');
    expect(doorOnly).toContain('#9=IFCOPENINGELEMENT');
    expect(doorOnly).toContain('#22=IFCRELVOIDSELEMENT');
    expect(doorOnly).not.toContain('#3=IFCWALL');
    expect(doorOnly).not.toContain('#5=IFCOPENINGELEMENT');
    expect(doorOnly).not.toContain('#20=IFCRELVOIDSELEMENT');
    expect(doorOnly).not.toContain('#21=IFCRELFILLSELEMENT');
    expect(findDanglingRefs(doorOnly)).toEqual([]);

    // Hiding the filler door preserves the wall and its hole while excluding the door's own hole.
    const hiddenDoor = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([6]),
      isolatedEntityIds: new Set([3, 6]),
    }).content);
    expect(hiddenDoor).toContain('#3=IFCWALL');
    expect(hiddenDoor).toContain('#5=IFCOPENINGELEMENT');
    expect(hiddenDoor).toContain('#20=IFCRELVOIDSELEMENT');
    expect(hiddenDoor).not.toContain('#6=IFCDOOR');
    expect(hiddenDoor).not.toContain('#9=IFCOPENINGELEMENT');
    expect(hiddenDoor).not.toContain('#21=IFCRELFILLSELEMENT');
    expect(hiddenDoor).not.toContain('#22=IFCRELVOIDSELEMENT');
    expect(findDanglingRefs(hiddenDoor)).toEqual([]);

    // Exact subsetEntityIds mode keeps only explicitly named entities without host-feature promotion.
    const exactSubset = decode(new StepExporter(store).export({
      schema: 'IFC4',
      subsetEntityIds: new Set([1, 2, 3]),
    }).content);
    expect(exactSubset).toContain('#3=IFCWALL');
    expect(exactSubset).not.toContain('#5=IFCOPENINGELEMENT');
    expect(exactSubset).not.toContain('#6=IFCDOOR');
    expect(exactSubset).not.toContain('#9=IFCOPENINGELEMENT');
    expect(findDanglingRefs(exactSubset)).toEqual([]);
  });

  it('handles malformed host-feature cycles deterministically without spinning or leaking hidden objects', () => {
    // Hidden host #4 feeding a 2-cycle #5 <-> #6, plus a separate self-loop on #3.
    const fedCycleStore = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [3, 'IFCWALL', "#3=IFCWALL('0walS0000000000000000',$,'SelfLoopWall',$,$,$,$,$);\n"],
      [4, 'IFCWALL', "#4=IFCWALL('0walH0000000000000000',$,'HiddenHost',$,$,$,$,$);\n"],
      [5, 'IFCOPENINGELEMENT', "#5=IFCOPENINGELEMENT('0cycA0000000000000000',$,'CycleA',$,$,$,$,$);\n"],
      [6, 'IFCOPENINGELEMENT', "#6=IFCOPENINGELEMENT('0cycB0000000000000000',$,'CycleB',$,$,$,$,$);\n"],
      [20, 'IFCRELVOIDSELEMENT', "#20=IFCRELVOIDSELEMENT('0self0000000000000000',$,$,$,#3,#3);\n"],
      [21, 'IFCRELVOIDSELEMENT', "#21=IFCRELVOIDSELEMENT('0feed0000000000000000',$,$,$,#4,#5);\n"],
      [22, 'IFCRELVOIDSELEMENT', "#22=IFCRELVOIDSELEMENT('0ab000000000000000000',$,$,$,#5,#6);\n"],
      [23, 'IFCRELVOIDSELEMENT', "#23=IFCRELVOIDSELEMENT('0ba000000000000000000',$,$,$,#6,#5);\n"],
    ]);

    // Hiding #4 must exclude the entire #5 <-> #6 cycle instead of letting #5 and #6 prop each other up.
    const hiddenHostCycle = decode(new StepExporter(fedCycleStore).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([4]),
    }).content);
    expect(hiddenHostCycle).toContain('#3=IFCWALL');
    expect(hiddenHostCycle).not.toContain('#4=IFCWALL');
    expect(hiddenHostCycle).not.toContain('#5=IFCOPENINGELEMENT');
    expect(hiddenHostCycle).not.toContain('#6=IFCOPENINGELEMENT');
    expect(hiddenHostCycle).not.toContain('#21=IFCRELVOIDSELEMENT');
    expect(hiddenHostCycle).not.toContain('#22=IFCRELVOIDSELEMENT');
    expect(hiddenHostCycle).not.toContain('#23=IFCRELVOIDSELEMENT');
    expect(findDanglingRefs(hiddenHostCycle)).toEqual([]);

    // Isolating #5 without its hidden host #4 still excludes the cycle.
    const isolatedCycleMember = decode(new StepExporter(fedCycleStore).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
      isolatedEntityIds: new Set([5]),
    }).content);
    expect(isolatedCycleMember).not.toContain('#5=IFCOPENINGELEMENT');
    expect(isolatedCycleMember).not.toContain('#6=IFCOPENINGELEMENT');
    expect(findDanglingRefs(isolatedCycleMember)).toEqual([]);

    // Isolating #4 promotes the whole cycle; explicitly hiding #5 excludes both #5 and #6.
    const visibleHostCycle = decode(new StepExporter(fedCycleStore).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
      isolatedEntityIds: new Set([4]),
    }).content);
    expect(visibleHostCycle).toContain('#4=IFCWALL');
    expect(visibleHostCycle).toContain('#5=IFCOPENINGELEMENT');
    expect(visibleHostCycle).toContain('#6=IFCOPENINGELEMENT');
    expect(findDanglingRefs(visibleHostCycle)).toEqual([]);

    const hiddenCycleEntry = decode(new StepExporter(fedCycleStore).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([5]),
      isolatedEntityIds: new Set([4]),
    }).content);
    expect(hiddenCycleEntry).toContain('#4=IFCWALL');
    expect(hiddenCycleEntry).not.toContain('#5=IFCOPENINGELEMENT');
    expect(hiddenCycleEntry).not.toContain('#6=IFCOPENINGELEMENT');
    expect(findDanglingRefs(hiddenCycleEntry)).toEqual([]);

    // Pure cycle #5 <-> #6 feeding child #7 (no external host).
    const pureCycleStore = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [5, 'IFCWALL', "#5=IFCWALL('0pcycA000000000000000',$,'PureA',$,$,$,$,$);\n"],
      [6, 'IFCOPENINGELEMENT', "#6=IFCOPENINGELEMENT('0pcycB000000000000000',$,'PureB',$,$,$,$,$);\n"],
      [7, 'IFCOPENINGELEMENT', "#7=IFCOPENINGELEMENT('0pcycC000000000000000',$,'ChildC',$,$,$,$,$);\n"],
      [21, 'IFCRELVOIDSELEMENT', "#21=IFCRELVOIDSELEMENT('0pab00000000000000000',$,$,$,#5,#6);\n"],
      [22, 'IFCRELVOIDSELEMENT', "#22=IFCRELVOIDSELEMENT('0pba00000000000000000',$,$,$,#6,#5);\n"],
      [23, 'IFCRELVOIDSELEMENT', "#23=IFCRELVOIDSELEMENT('0pbc00000000000000000',$,$,$,#6,#7);\n"],
    ]);

    // Nothing hidden: pure cycle and child survive.
    const allVisible = decode(new StepExporter(pureCycleStore).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
    }).content);
    expect(allVisible).toContain('#5=IFCWALL');
    expect(allVisible).toContain('#6=IFCOPENINGELEMENT');
    expect(allVisible).toContain('#7=IFCOPENINGELEMENT');
    expect(findDanglingRefs(allVisible)).toEqual([]);

    // Isolating #5 promotes #6 and #7; isolating only #7 without visible #5/#6 excludes #7.
    const isolatedRoot = decode(new StepExporter(pureCycleStore).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
      isolatedEntityIds: new Set([5]),
    }).content);
    expect(isolatedRoot).toContain('#5=IFCWALL');
    expect(isolatedRoot).toContain('#6=IFCOPENINGELEMENT');
    expect(isolatedRoot).toContain('#7=IFCOPENINGELEMENT');
    expect(findDanglingRefs(isolatedRoot)).toEqual([]);

    const isolatedOrphanChild = decode(new StepExporter(pureCycleStore).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
      isolatedEntityIds: new Set([7]),
    }).content);
    expect(isolatedOrphanChild).not.toContain('#5=IFCWALL');
    expect(isolatedOrphanChild).not.toContain('#6=IFCOPENINGELEMENT');
    expect(isolatedOrphanChild).not.toContain('#7=IFCOPENINGELEMENT');
    expect(findDanglingRefs(isolatedOrphanChild)).toEqual([]);

    // Explicitly hiding #5 excludes #5, #6, and #7 even if #6 and #7 are isolated.
    const hiddenPureCycleMember = decode(new StepExporter(pureCycleStore).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([5]),
      isolatedEntityIds: new Set([6, 7]),
    }).content);
    expect(hiddenPureCycleMember).not.toContain('#5=IFCWALL');
    expect(hiddenPureCycleMember).not.toContain('#6=IFCOPENINGELEMENT');
    expect(hiddenPureCycleMember).not.toContain('#7=IFCOPENINGELEMENT');
    expect(findDanglingRefs(hiddenPureCycleMember)).toEqual([]);
  });

  it('traverses deep reverse-ordered feature chains iteratively without stack overflow', () => {
    const depth = 2000;
    const entries: Array<[number, string, string]> = [
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [10, 'IFCWALL', "#10=IFCWALL('0deepW000000000000000',$,'DeepWall',$,$,$,$,$);\n"],
    ];
    for (let i = 1; i <= depth; i++) {
      const id = 10 + i;
      entries.push([id, 'IFCOPENINGELEMENT', `#${id}=IFCOPENINGELEMENT('0op${String(i).padStart(19, '0')}',$,'Op${i}',$,$,$,$,$);\n`]);
    }
    // Emit relations in reverse order to exercise worst-case rescan order.
    for (let i = depth; i >= 1; i--) {
      const relId = 10000 + i;
      const hostId = 10 + i - 1;
      const featureId = 10 + i;
      entries.push([relId, 'IFCRELVOIDSELEMENT', `#${relId}=IFCRELVOIDSELEMENT('0rv${String(i).padStart(19, '0')}',$,$,$,#${hostId},#${featureId});\n`]);
    }
    const store = buildParsedStore(entries);

    const promoted = getVisibleEntityIds(store, new Set(), new Set([10]));
    expect(promoted.roots.has(10)).toBe(true);
    expect(promoted.roots.has(10 + depth)).toBe(true);
    expect(promoted.hiddenProductIds.has(10 + depth)).toBe(false);

    const midHidden = 10 + Math.floor(depth / 2);
    const blocked = getVisibleEntityIds(store, new Set([midHidden]), new Set([10]));
    expect(blocked.roots.has(midHidden - 1)).toBe(true);
    expect(blocked.roots.has(midHidden)).toBe(false);
    expect(blocked.hiddenProductIds.has(midHidden)).toBe(true);
    expect(blocked.roots.has(10 + depth)).toBe(false);
    expect(blocked.hiddenProductIds.has(10 + depth)).toBe(true);
    expect(blocked.roots.has(10000 + Math.floor(depth / 2) + 1)).toBe(false);

    const excluded = getVisibleEntityIds(store, new Set([10]), null);
    expect(excluded.hiddenProductIds.has(10 + depth)).toBe(true);
    expect(excluded.roots.has(10 + depth)).toBe(false);
    expect(excluded.roots.has(10000 + depth)).toBe(false);
  });
});

describe('malformed host-feature relationships and hidden-feature roots', () => {
  it('ignores malformed host-feature relationships whose host or feature slot is omitted alongside OwnerHistory', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [9, 'IFCOWNERHISTORY', '#9=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);\n'],
      [3, 'IFCWALL', "#3=IFCWALL('0walI0000000000000000',#9,'IsolatedWall',$,$,$,$,$);\n"],
      [4, 'IFCWALL', "#4=IFCWALL('0walH0000000000000000',#9,'OtherWall',$,$,$,$,$);\n"],
      [5, 'IFCOPENINGELEMENT', "#5=IFCOPENINGELEMENT('0opnM0000000000000000',#9,'OmittedHostOpening',$,$,$,$,$);\n"],
      // Malformed: host slot omitted ($), OwnerHistory (#9) sits in slot 1.
      [20, 'IFCRELVOIDSELEMENT', "#20=IFCRELVOIDSELEMENT('0omh0000000000000000',#9,$,$,$,#5);\n"],
      // Malformed: feature slot omitted ($), OwnerHistory (#9) sits in slot 1.
      [21, 'IFCRELPROJECTSELEMENT', "#21=IFCRELPROJECTSELEMENT('0omf0000000000000000',#9,$,$,#4,$);\n"],
      // Valid host-feature link from #4 -> #5 so filtered hiding of #4 must exclude #5.
      [22, 'IFCRELVOIDSELEMENT', "#22=IFCRELVOIDSELEMENT('0val0000000000000000',#9,$,$,#4,#5);\n"],
    ]);

    // Isolating #3 must not promote #5 or #4 via OwnerHistory (#9) from #20/#21.
    const isolated = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
      isolatedEntityIds: new Set([3]),
    }).content);
    expect(isolated).toContain('#3=IFCWALL');
    expect(isolated).not.toContain('#4=IFCWALL');
    expect(isolated).not.toContain('#5=IFCOPENINGELEMENT');
    expect(isolated).not.toContain('#20=IFCRELVOIDSELEMENT');
    expect(isolated).not.toContain('#21=IFCRELPROJECTSELEMENT');
    expect(isolated).not.toContain('#22=IFCRELVOIDSELEMENT');
    expect(findDanglingRefs(isolated)).toEqual([]);

    // Hiding #4 must still exclude #5; malformed #20 must not treat #9 as a surviving host.
    const hiddenHost = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([4]),
    }).content);
    expect(hiddenHost).toContain('#3=IFCWALL');
    expect(hiddenHost).not.toContain('#4=IFCWALL');
    expect(hiddenHost).not.toContain('#5=IFCOPENINGELEMENT');
    expect(hiddenHost).not.toContain('#20=IFCRELVOIDSELEMENT');
    expect(hiddenHost).not.toContain('#21=IFCRELPROJECTSELEMENT');
    expect(hiddenHost).not.toContain('#22=IFCRELVOIDSELEMENT');
    expect(findDanglingRefs(hiddenHost)).toEqual([]);
  });

  it('does not promote an unrelated non-feature product referenced as a hosted feature under isolation', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [3, 'IFCWALL', "#3=IFCWALL('0walU0000000000000000',$,'IsolatedWall',$,$,$,$,$);\n"],
      [4, 'IFCWALL', "#4=IFCWALL('0walX0000000000000000',$,'UnrelatedWall',$,$,$,$,$);\n"],
      [5, 'IFCOPENINGELEMENT', "#5=IFCOPENINGELEMENT('0opnU0000000000000000',$,'LegitWallOpening',$,$,$,$,$);\n"],
      [6, 'IFCDOOR', "#6=IFCDOOR('0dorX0000000000000000',$,'UnrelatedDoor',$,$,$,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_LEFT.,$);\n"],
      [7, 'IFCOPENINGELEMENT', "#7=IFCOPENINGELEMENT('0opnX0000000000000000',$,'UnrelatedWallOpening',$,$,$,$,$);\n"],
      // Control: legitimate opening on #3 must still be promoted.
      [20, 'IFCRELVOIDSELEMENT', "#20=IFCRELVOIDSELEMENT('0leg0000000000000000',$,$,$,#3,#5);\n"],
      // Malformed: unrelated non-feature products (#4 wall, #6 door) placed in the feature slot.
      [21, 'IFCRELVOIDSELEMENT', "#21=IFCRELVOIDSELEMENT('0badW000000000000000',$,$,$,#3,#4);\n"],
      [22, 'IFCRELPROJECTSELEMENT', "#22=IFCRELPROJECTSELEMENT('0badD000000000000000',$,$,$,#3,#6);\n"],
      // Transitive feature hosted by the unrelated wall #4 must not be promoted either.
      [23, 'IFCRELVOIDSELEMENT', "#23=IFCRELVOIDSELEMENT('0subW000000000000000',$,$,$,#4,#7);\n"],
    ]);

    const isolated = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set<number>(),
      isolatedEntityIds: new Set([3]),
    }).content);

    expect(isolated).toContain('#3=IFCWALL');
    expect(isolated).toContain('#5=IFCOPENINGELEMENT');
    expect(isolated).toContain('#20=IFCRELVOIDSELEMENT');
    expect(isolated).not.toContain('#4=IFCWALL');
    expect(isolated).not.toContain('#6=IFCDOOR');
    expect(isolated).not.toContain('#7=IFCOPENINGELEMENT');
    expect(isolated).not.toContain('#21=IFCRELVOIDSELEMENT');
    expect(isolated).not.toContain('#22=IFCRELPROJECTSELEMENT');
    expect(isolated).not.toContain('#23=IFCRELVOIDSELEMENT');
    expect(findDanglingRefs(isolated)).toEqual([]);
  });

  it('does not exclude a shared non-product entity referenced as a feature of a hidden host', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [15, 'IFCLOCALPLACEMENT', '#15=IFCLOCALPLACEMENT($,#16);\n'],
      [16, 'IFCAXIS2PLACEMENT3D', '#16=IFCAXIS2PLACEMENT3D(#17,$,$);\n'],
      [17, 'IFCCARTESIANPOINT', '#17=IFCCARTESIANPOINT((0.,0.,0.));\n'],
      [18, 'IFCPROPERTYSET', "#18=IFCPROPERTYSET('0psh0000000000000000',$,'Pset_Shared',$,(#19));\n"],
      [19, 'IFCPROPERTYSINGLEVALUE', "#19=IFCPROPERTYSINGLEVALUE('Code',$,IFCTEXT('SHARED_NON_PRODUCT'),$);\n"],
      [3, 'IFCWALL', "#3=IFCWALL('0walK0000000000000000',$,'KeptWall',$,$,#15,$,$);\n"],
      [4, 'IFCWALL', "#4=IFCWALL('0walD0000000000000000',$,'HiddenWall',$,$,#15,$,$);\n"],
      [25, 'IFCRELDEFINESBYPROPERTIES', "#25=IFCRELDEFINESBYPROPERTIES('0rdpS000000000000000',$,$,$,(#3,#4),#18);\n"],
      // Malformed: hidden host #4 points at shared non-product placement #15 and property set #18.
      [20, 'IFCRELVOIDSELEMENT', "#20=IFCRELVOIDSELEMENT('0badP000000000000000',$,$,$,#4,#15);\n"],
      [21, 'IFCRELPROJECTSELEMENT', "#21=IFCRELPROJECTSELEMENT('0badQ000000000000000',$,$,$,#4,#18);\n"],
    ]);

    for (const options of [
      { schema: 'IFC4' as const, visibleOnly: true, hiddenEntityIds: new Set([4]), isolatedEntityIds: null },
      { schema: 'IFC4' as const, visibleOnly: true, hiddenEntityIds: new Set<number>(), isolatedEntityIds: new Set([3]) },
    ]) {
      const content = decode(new StepExporter(store).export(options).content);
      expect(content).toContain('#3=IFCWALL');
      expect(content).toContain('#15=IFCLOCALPLACEMENT');
      expect(content).toContain('#16=IFCAXIS2PLACEMENT3D');
      expect(content).toContain('#17=IFCCARTESIANPOINT');
      expect(content).toContain('#18=IFCPROPERTYSET');
      expect(content).toContain('SHARED_NON_PRODUCT');
      expect(content).not.toContain('#4=IFCWALL');
      expect(content).not.toContain('#20=IFCRELVOIDSELEMENT');
      expect(content).not.toContain('#21=IFCRELPROJECTSELEMENT');
      expect(findDanglingRefs(content)).toEqual([]);
    }
  });

  it('removes host-feature relationships from visibility roots when the hosted feature is explicitly hidden', () => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [3, 'IFCWALL', "#3=IFCWALL('0walR0000000000000000',$,'VisibleWall',$,$,$,$,$);\n"],
      [5, 'IFCOPENINGELEMENT', "#5=IFCOPENINGELEMENT('0opnR0000000000000000',$,'HiddenOpening',$,$,$,$,$);\n"],
      [6, 'IFCPROJECTIONELEMENT', "#6=IFCPROJECTIONELEMENT('0prjR0000000000000000',$,'HiddenProjection',$,$,$,$,$);\n"],
      [20, 'IFCRELVOIDSELEMENT', "#20=IFCRELVOIDSELEMENT('0rvdR000000000000000',$,$,$,#3,#5);\n"],
      [21, 'IFCRELPROJECTSELEMENT', "#21=IFCRELPROJECTSELEMENT('0rpjR000000000000000',$,$,$,#3,#6);\n"],
    ]);

    for (const isolatedIds of [null, new Set([3])] as const) {
      const { roots, hiddenProductIds } = getVisibleEntityIds(store, new Set([5, 6]), isolatedIds);
      expect(roots.has(3)).toBe(true);
      expect(roots.has(5)).toBe(false);
      expect(roots.has(6)).toBe(false);
      expect(hiddenProductIds.has(5)).toBe(true);
      expect(hiddenProductIds.has(6)).toBe(true);
      expect(roots.has(20)).toBe(false);
      expect(roots.has(21)).toBe(false);

      const exported = new StepExporter(store).export({
        schema: 'IFC4',
        visibleOnly: true,
        hiddenEntityIds: new Set([5, 6]),
        isolatedEntityIds: isolatedIds,
      });
      const content = decode(exported.content);
      expect(content).toContain('#3=IFCWALL');
      expect(content).not.toContain('#5=IFCOPENINGELEMENT');
      expect(content).not.toContain('#6=IFCPROJECTIONELEMENT');
      expect(content).not.toContain('#20=IFCRELVOIDSELEMENT');
      expect(content).not.toContain('#21=IFCRELPROJECTSELEMENT');
      expect(findDanglingRefs(content)).toEqual([]);
      expect(exported.stats.warnings).toEqual([]);
    }
  });
});

// #14411 — visibility and STEP emission must agree on the edited host.
for (const [relation, hostSlot, feature] of [
  ['IFCRELVOIDSELEMENT', 'RelatingBuildingElement', 'IFCOPENINGELEMENT'],
  ['IFCRELPROJECTSELEMENT', 'RelatingElement', 'IFCPROJECTIONELEMENT'],
] as const) {
  it.each(['named', 'positional', 'both'])('follows the effective host of ' + relation + ' after %s edits', mode => {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [2, 'IFCBUILDINGSTOREY', STOREY],
      [3, 'IFCWALL', "#3=IFCWALL('0walE0000000000000000',$,'OldHostWall',$,$,$,$,$);\n"],
      [4, 'IFCWALL', "#4=IFCWALL('0walF0000000000000000',$,'NewHostWall',$,$,$,$,$);\n"],
      [5, feature, `#5=${feature}('0opnE0000000000000000',$,'Feature',$,$,$,$,$);\n`],
      [20, relation, `#20=${relation}('0voidE000000000000000',$,$,$,#3,#5);\n`],
    ]);
    const view = new MutablePropertyView(null, 'test-model');
    const editor = new StoreEditor(store, view);
    if (mode !== 'positional') editor.setAttribute(20, hostSlot, mode === 'both' ? '#3' : '#4');
    if (mode !== 'named') editor.setPositionalAttribute(20, 4, '#4');
    const render = (isolated: number[], hidden: number[], applyMutations = true) => {
      const out = decode(new StepExporter(store, view).export({
        schema: 'IFC4', visibleOnly: true, applyMutations,
        hiddenEntityIds: new Set(hidden),
        isolatedEntityIds: isolated.length ? new Set(isolated) : undefined,
      }).content);
      expect(findDanglingRefs(out)).toEqual([]);
      return out;
    };
    for (const out of [render([4], []), render([], [3])]) {
      expect(out).toContain(`#5=${feature}`);
      expect(out).toContain(`#20=${relation}('0voidE000000000000000',$,$,$,#4,#5);`);
      expect(out).not.toContain('#3=IFCWALL');
    }
    for (const out of [render([3], []), render([], [4])]) {
      expect(out).toContain('#3=IFCWALL');
      expect(out).not.toContain(`#5=${feature}`);
      expect(out).not.toContain(`#20=${relation}`);
    }
    expect(render([3], [], false)).toContain(`#20=${relation}('0voidE000000000000000',$,$,$,#3,#5);`);
  });
}

// #14411 — reference collection accepts lists, but a host or opening must be scalar.
it.each(['edited host', 'edited opening', 'created host', 'created opening'])(
  'does not promote an opening through an aggregate in the %s slot', mode => {
    const created = mode.startsWith('created');
    const host = mode.endsWith('host');
    const rows: Array<[number, string, string]> = [
      [1, 'IFCPROJECT', PROJECT],
      [3, 'IFCWALL', "#3=IFCWALL('0walE0000000000000000',$,'Wall',$,$,$,$,$);\n"],
      [4, 'IFCWALL', "#4=IFCWALL('0walF0000000000000000',$,'Original',$,$,$,$,$);\n"],
      [5, 'IFCOPENINGELEMENT', "#5=IFCOPENINGELEMENT('0opnE0000000000000000',$,'Opening',$,$,$,$,$);\n"],
    ];
    if (!created) rows.push([20, 'IFCRELVOIDSELEMENT', "#20=IFCRELVOIDSELEMENT('0voidE000000000000000',$,$,$,#4,#5);\n"]);
    const store = buildParsedStore(rows);
    const view = new MutablePropertyView(null, 'test-model');
    const editor = new StoreEditor(store, view);
    let relationId = 20;
    if (created) {
      relationId = editor.addEntity('IfcRelVoidsElement', [
        '0voidE000000000000000', null, null, null, host ? ['#3'] : '#4', host ? '#5' : ['#5'],
      ]).expressId;
    } else {
      editor.setPositionalAttribute(20, host ? 4 : 5, host ? ['#3'] : ['#5']);
    }
    const index = getEffectiveEntityIndex(store, view, true);
    if (created) expect(index.refsOf(relationId)).toEqual([host ? 3 : 4, 5]);
    // Neither the list member nor the old source host may promote the opening.
    for (const wall of [3, 4]) {
      const { roots } = getVisibleEntityIds(store, new Set(), new Set([wall]), index);
      expect(roots.has(wall)).toBe(true);
      expect(roots.has(5)).toBe(false);
    }
  },
);

// #14411 — a list where one host or feature belongs may hide a feature, never add one.
describe('host-feature relations holding a list', () => {
  type Edit = (editor: StoreEditor) => void;
  const relation = (type: string, host: string, feature: string): [number, string, string] =>
    [20, type, `#20=${type}('0voidL000000000000000',$,$,$,${host},${feature});\n`];
  const add = (host: IfcAttributeValue, feature: IfcAttributeValue, type = 'IfcRelVoidsElement'): Edit => editor => {
    editor.addEntity(type, ['0voidM000000000000000', null, null, null, host, feature]);
  };
  const edit = (slot: number, value: IfcAttributeValue): Edit => editor => { editor.setPositionalAttribute(20, slot, value); };

  /** Which of walls 3 and 4, openings 5 and 6 and door 7 (filling opening 5) the export holds. */
  function shown(rows: Array<[number, string, string]>, edits: Edit[], hidden: number[], isolated?: number[]): number[] {
    const store = buildParsedStore([
      [1, 'IFCPROJECT', PROJECT],
      [3, 'IFCWALL', "#3=IFCWALL('0walL0000000000000000',$,'Wall',$,$,$,$,$);\n"],
      [4, 'IFCWALL', "#4=IFCWALL('0walM0000000000000000',$,'Other wall',$,$,$,$,$);\n"],
      [5, 'IFCOPENINGELEMENT', "#5=IFCOPENINGELEMENT('0opnL0000000000000000',$,'Opening',$,$,$,$,$);\n"],
      [6, 'IFCOPENINGELEMENT', "#6=IFCOPENINGELEMENT('0opnM0000000000000000',$,'Other opening',$,$,$,$,$);\n"],
      [7, 'IFCDOOR', "#7=IFCDOOR('0dooL0000000000000000',$,'Door',$,$,$,$,$,$,$);\n"],
      [8, 'IFCRELFILLSELEMENT', "#8=IFCRELFILLSELEMENT('0filL0000000000000000',$,$,$,#5,#7);\n"],
      ...rows,
    ]);
    const view = new MutablePropertyView(null, 'test-model');
    const editor = new StoreEditor(store, view);
    for (const apply of edits) apply(editor);
    const out = decode(new StepExporter(store, view).export({
      schema: 'IFC4', visibleOnly: true, hiddenEntityIds: new Set(hidden),
      isolatedEntityIds: isolated && new Set(isolated),
    }).content);
    expect(findDanglingRefs(out)).toEqual([]);
    return [3, 4, 5, 6, 7].filter(id => out.includes(`\n#${id}=`));
  }

  const lists: Array<[string, IfcAttributeValue, IfcAttributeValue]> = [
    ['one item', ['#3'], ['#5']],
    ['a nested list', [['#3']], [['#5']]],
    ['several items', ['#4', '#3'], ['#6', '#5']],
  ];
  const cases = lists.flatMap(([name, hosts, features]): Array<[string, Array<[number, string, string]>, Edit, boolean]> => [
    [`${name} in an added host`, [], add(hosts, '#5'), false],
    [`${name} in an added opening`, [], add('#3', features), name === 'several items'],
    [`${name} in an edited host`, [relation('IFCRELVOIDSELEMENT', '#3', '#5')], edit(4, hosts), false],
    [`${name} in an edited opening`, [relation('IFCRELVOIDSELEMENT', '#3', '#5')], edit(5, features), name === 'several items'],
  ]);
  it.each(cases)('hides the opening with its wall but never adds it: %s', (_name, rows, change, both) => {
    // The door keeps its own visibility.
    expect(shown(rows, [change], [3])).toEqual(both ? [4, 7] : [4, 6, 7]);
    expect(shown(rows, [change], [], [3])).toEqual([3]);
  });

  const fileLists: Array<[string, string, string, number[]]> = [
    ['one item in the host slot', '(#3)', '#5', [4, 6, 7]],
    ['one item in the opening slot', '#3', '(#5)', [4, 6, 7]],
    ['several items in the host slot', '(#4,#3)', '#5', [4, 6, 7]],
    ['several items in the opening slot', '#3', '(#6,#5)', [4, 7]],
    ['a list in both slots', '(#3)', '(#5)', [4, 6, 7]],
  ];
  it.each(fileLists)('hides through an unedited file row but never adds: %s', (_name, host, feature, left) => {
    const rows = [relation('IFCRELVOIDSELEMENT', host, feature)];
    const renameWall: Edit = editor => { editor.setAttribute(4, 'Name', 'Renamed'); };
    const renameRow: Edit = editor => { editor.setAttribute(20, 'Name', 'Renamed'); };
    for (const edits of [[], [renameWall], [renameRow]]) {
      expect(shown(rows, edits, [3])).toEqual(left);
      expect(shown(rows, edits, [], [3])).toEqual([3]);
    }
  });

  it('keeps an opening whose file row lists its wall when a valid file row hosts it', () => {
    const valid: [number, string, string] = [21, 'IFCRELVOIDSELEMENT', "#21=IFCRELVOIDSELEMENT('0voidN000000000000000',$,$,$,#4,#5);\n"];
    for (const list of [relation('IFCRELVOIDSELEMENT', '(#3)', '#5'), relation('IFCRELVOIDSELEMENT', '#3', '(#5)')]) {
      expect(shown([list, valid], [], [3])).toEqual([4, 5, 6, 7]);
      expect(shown([list, valid], [], [4])).toEqual([3, 6, 7]);
    }
  });

  it('does not let a feature that hosts itself outlive its opening', () => {
    const row = (id: number, host: string, feature: string): [number, string, string] =>
      [id, 'IFCRELVOIDSELEMENT', `#${id}=IFCRELVOIDSELEMENT('0voidS0000000000000${id}',$,$,$,${host},${feature});\n`];
    const itself = row(22, '#6', '#6');
    // Through its opening, and directly; a plain reference and a list agree.
    for (const wall of ['#3', '(#3)']) {
      expect(shown([row(20, wall, '#5'), row(21, '#5', '#6'), itself], [], [3])).toEqual([4, 7]);
      expect(shown([row(20, wall, '#6'), itself], [], [3])).toEqual([4, 5, 7]);
      expect(shown([row(20, wall, '#5'), row(21, '#5', '#6'), itself], [], [4])).toEqual([3, 5, 6, 7]);
    }
  });

  it('hides an opening when any wall in the list is hidden', () => {
    for (const hosts of [['#3', '#4'], ['#4', '#3']]) for (const hidden of [3, 4]) {
      expect(shown([], [add(hosts, '#5')], [hidden])).toEqual([hidden === 3 ? 4 : 3, 6, 7]);
      // A wall left out of an isolation counts as hidden, even for an isolated opening.
      const kept = hidden === 3 ? 4 : 3;
      expect(shown([], [add(hosts, '#5')], [], [kept, 5])).toEqual([kept]);
    }
  });

  it('ignores an empty list', () => {
    for (const change of [add([], '#5'), add('#3', [])]) {
      expect(shown([], [change], [3])).toEqual([4, 5, 6, 7]);
      expect(shown([], [change], [], [3])).toEqual([3]);
    }
  });

  it('follows a valid relation over a list', () => {
    const valid = relation('IFCRELVOIDSELEMENT', '#4', '#5');
    for (const list of [add('#3', ['#5']), add(['#3'], '#5')]) {
      expect(shown([valid], [list], [3])).toEqual([4, 5, 6, 7]);
      expect(shown([valid], [list], [4])).toEqual([3, 6, 7]);
      expect(shown([valid], [list], [], [4])).toEqual([4, 5]);
      expect(shown([valid], [list], [], [3])).toEqual([3]);
    }
  });

  it.each(['(#5)', '((#5))'])('hides through a file relation retyped from IfcRelAggregates holding %s', feature => {
    const rows = [relation('IFCRELAGGREGATES', '#3', feature)];
    const retype: Edit = editor => { expect(editor.setEntityType(20, 'IfcRelVoidsElement')).toBe(true); };
    expect(shown(rows, [retype], [3])).toEqual([4, 6, 7]);
    expect(shown(rows, [retype], [], [3])).toEqual([3]);
  });

  it('hides what only the hidden feature hosts', () => {
    const projected = relation('IFCRELPROJECTSELEMENT', '#5', '#6');
    expect(shown([projected], [add('#3', ['#5'])], [3])).toEqual([4, 7]);
    expect(shown([projected], [add('#3', ['#5']), add('#4', '#6')], [3])).toEqual([4, 6, 7]);
  });
});
