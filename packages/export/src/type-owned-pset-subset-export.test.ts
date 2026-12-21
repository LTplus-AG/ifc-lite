/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression suite for type-owned `IfcTypeObject.HasPropertySets` retention
 * and omitted-reference narrowing across `collectRelatedEntities`,
 * `StepExporter` (`subsetEntityIds`, `visibleOnly`, live overlays), and
 * `exportAnonymizedSubset`.
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RelationshipType } from '@ifc-lite/data';
import { isValidIfcGuid, type RandomSource } from '@ifc-lite/encoding';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import {
  IfcParser,
  extractTypeEntityOwnProperties,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { collectRelatedEntities } from './related-entities.js';
import { exportAnonymizedSubset } from './anonymize-export.js';
import { StepExporter } from './step-exporter.js';
import { splitTopLevelListItems } from './step-argument-parser.js';
import { HAS_PROPERTY_SETS_SLOT } from './type-owned-psets.js';

const enc = (s: string): ArrayBuffer => new TextEncoder().encode(s).buffer as ArrayBuffer;
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const guid = (n: number): string => `0GUID${String(n).padStart(17, '0')}`;

const wrapIfc = (body: string, schema: 'IFC2X3' | 'IFC4' = 'IFC4'): string =>
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n`
  + `FILE_NAME('fixture.ifc','2024-01-01T00:00:00',(''),(''),'','','');\n`
  + `FILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${body.trim()}\nENDSEC;\nEND-ISO-10303-21;`;

async function parse(model: string): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(enc(model));
}

function seededRandom(seed: number): RandomSource {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

/** Every `#N` referenced outside STEP string literals with no `#N=` defining line. */
function findDanglingRefs(content: string): number[] {
  const defined = new Set<number>();
  const lines = content.split('\n');
  for (const line of lines) {
    const def = line.match(/^#(\d+)\s*=/);
    if (def) defined.add(Number(def[1]));
  }
  const dangling = new Set<number>();
  for (const line of lines) {
    const def = line.match(/^#\d+\s*=\s*[A-Z0-9_]+\((.*)\);/i);
    if (!def) continue;
    const stripped = def[1].replace(/'(?:''|[^'])*'/g, "''");
    for (const m of stripped.matchAll(/#(\d+)/g)) {
      const target = Number(m[1]);
      if (!defined.has(target)) dangling.add(target);
    }
  }
  return [...dangling].sort((a, b) => a - b);
}

function lineArgs(content: string, id: number): string[] {
  const match = content.match(new RegExp(`^#${id}\\s*=\\s*\\w+\\((.*)\\);$`, 'm'));
  if (!match) throw new Error(`no exported line for #${id}`);
  return splitTopLevelListItems(match[1]);
}

const WALL_TYPE_MODEL = wrapIfc(`
#1=IFCPROJECT('${guid(1)}',$,'Project Alpha',$,$,$,$,$,$);
#2=IFCBUILDINGSTOREY('${guid(2)}',$,'Ground Floor',$,$,$,$,$,.ELEMENT.,0.);
#3=IFCWALL('${guid(3)}',$,'Wall One',$,$,$,$,$);
#4=IFCWALLTYPE('${guid(4)}',$,'WallType One',$,$,(#5),$,$,$,.STANDARD.);
#5=IFCPROPERTYSET('${guid(5)}',$,'Pset_WallTypeCommon',$,(#6));
#6=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#10=IFCRELAGGREGATES('${guid(10)}',$,$,$,#1,(#2));
#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(11)}',$,$,$,(#3),#2);
#12=IFCRELDEFINESBYTYPE('${guid(12)}',$,$,$,(#3),#4);
`);

describe('type-owned HasPropertySets retention and narrowing in selected STEP export', () => {
  it('retains synthetic IfcWallType.HasPropertySets cleanly, and narrows/redacts when retention is off', async () => {
    const store = await parse(WALL_TYPE_MODEL);

    // Retention ON: collected under IfcRelDefinesByProperties/propertySet with empty relationshipIds.
    const relOn = collectRelatedEntities(store, [3], { IfcRelDefinesByProperties: true });
    expect(relOn.truncated).toBe(false);
    expect(relOn.all.has(4)).toBe(true);
    expect(relOn.all.has(5)).toBe(true);
    expect(
      relOn.groups.find((g) => g.relationship === 'IfcRelDefinesByProperties' && g.role === 'propertySet'),
    ).toEqual({
      relationship: 'IfcRelDefinesByProperties',
      role: 'propertySet',
      expressIds: [5],
      relationshipIds: [],
    });

    const stepKeep = decode(new StepExporter(store).export({ schema: 'IFC4', subsetEntityIds: relOn.all }).content);
    expect(findDanglingRefs(stepKeep)).toEqual([]);
    expect(lineArgs(stepKeep, 4)[HAS_PROPERTY_SETS_SLOT]).toBe('(#5)');
    expect(extractTypeEntityOwnProperties(await parse(stepKeep), 4)).toHaveLength(1);

    const anonKeep = exportAnonymizedSubset(store, relOn.all, { keepPropertySets: true, guidRandom: seededRandom(7) });
    const anonKeepOut = decode(anonKeep.content);
    expect(findDanglingRefs(anonKeepOut)).toEqual([]);
    expect(anonKeep.stats.droppedPropertySetIds).toEqual([]);
    expect(lineArgs(anonKeepOut, 4)[HAS_PROPERTY_SETS_SLOT]).toBe('(#5)');
    expect(anonKeepOut).toContain("'REI60'");
    expect(anonKeepOut).not.toContain(guid(5));
    expect(anonKeepOut).not.toContain('Pset_WallTypeCommon');
    expect(isValidIfcGuid(anonKeep.guidMap.get(guid(5))!)).toBe(true);

    // Retention OFF: default collectRelatedEntities leaves #5 out; bare StepExporter narrows slot 5 to $.
    const relOff = collectRelatedEntities(store, [3]);
    expect(relOff.all.has(5)).toBe(false);
    const stepDefault = decode(new StepExporter(store).export({ schema: 'IFC4', subsetEntityIds: relOff.all }).content);
    expect(findDanglingRefs(stepDefault)).toEqual([]);
    expect(lineArgs(stepDefault, 4)[HAS_PROPERTY_SETS_SLOT]).toBe('$');
    expect(stepDefault).not.toContain('IFCPROPERTYSET');

    // Intentional redaction: keepPropertySets: false drops #5 even when present in includedIds.
    const anonDrop = exportAnonymizedSubset(store, relOn.all, { keepPropertySets: false, guidRandom: seededRandom(8) });
    const anonDropOut = decode(anonDrop.content);
    expect(findDanglingRefs(anonDropOut)).toEqual([]);
    expect(anonDrop.stats.droppedPropertySetIds).toEqual([5]);
    expect(lineArgs(anonDropOut, 4)[HAS_PROPERTY_SETS_SLOT]).toBe('$');
    expect(anonDropOut).not.toContain('REI60');
  });

  it('handles IFC2X3 IfcDoorStyle, predefined property sets, and IfcElementQuantity', async () => {
    const store = await parse(wrapIfc(`
#100=IFCPERSON($,'Doe','Jane',$,$,$,$,$);
#101=IFCORGANIZATION($,'Org',$,$,$);
#102=IFCPERSONANDORGANIZATION(#100,#101,$);
#103=IFCAPPLICATION(#101,'1.0','ifc-lite','ifc-lite');
#104=IFCOWNERHISTORY(#102,#103,$,.NOCHANGE.,$,$,$,0);
#1=IFCPROJECT('${guid(1)}',#104,'Project',$,$,$,$,$,$);
#2=IFCBUILDINGSTOREY('${guid(2)}',#104,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#3=IFCDOOR('${guid(3)}',#104,'Door 1',$,$,$,$,$,2.1,0.9);
#4=IFCDOORSTYLE('${guid(4)}',#104,'Door Style A',$,$,(#5,#6,#7),$,'TAG',.SINGLE_SWING_LEFT.,.NOTDEFINED.,.F.,.F.);
#5=IFCDOORLININGPROPERTIES('${guid(5)}',#104,'Secret Door Lining',$,0.1,0.05,$,$,$,$,0.,$,$,$);
#6=IFCDOORPANELPROPERTIES('${guid(6)}',#104,'Secret Door Panel',$,0.04,.SWINGING.,1.,.MIDDLE.,$);
#7=IFCELEMENTQUANTITY('${guid(7)}',#104,'Qto_DoorBaseQuantities',$,$,(#8));
#8=IFCQUANTITYAREA('Area',$,$,1.89);
#10=IFCRELAGGREGATES('${guid(10)}',#104,$,$,#1,(#2));
#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(11)}',#104,$,$,(#3),#2);
#12=IFCRELDEFINESBYTYPE('${guid(12)}',#104,$,$,(#3),#4);
`, 'IFC2X3'));

    const related = collectRelatedEntities(store, [3], { IfcRelDefinesByProperties: true });
    expect([4, 5, 6, 7].every((id) => related.all.has(id))).toBe(true);

    const stepOut = decode(new StepExporter(store).export({ schema: 'IFC2X3', subsetEntityIds: related.all }).content);
    expect(findDanglingRefs(stepOut)).toEqual([]);
    expect(lineArgs(stepOut, 4)[HAS_PROPERTY_SETS_SLOT]).toBe('(#5,#6,#7)');

    const anonKeepOut = decode(exportAnonymizedSubset(store, related.all, {
      keepPropertySets: true,
      guidRandom: seededRandom(11),
    }).content);
    expect(findDanglingRefs(anonKeepOut)).toEqual([]);
    expect(anonKeepOut).not.toContain('Secret Door Lining');
    expect(anonKeepOut).not.toContain('Secret Door Panel');

    const anonDrop = exportAnonymizedSubset(store, related.all, { keepPropertySets: false, guidRandom: seededRandom(12) });
    expect(findDanglingRefs(decode(anonDrop.content))).toEqual([]);
    expect(anonDrop.stats.droppedPropertySetIds).toEqual([5, 6, 7]);
    expect(lineArgs(decode(anonDrop.content), 4)[HAS_PROPERTY_SETS_SLOT]).toBe('$');
  });

  it('narrows partial and total deselected HasPropertySets in both StepExporter and exportAnonymizedSubset', async () => {
    const store = await parse(wrapIfc(`
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#4=IFCWALLTYPE('${guid(4)}',$,'WallType',$,$,(#5,#7),$,$,$,.STANDARD.);
#5=IFCPROPERTYSET('${guid(5)}',$,'Pset_Keep',$,(#6));
#6=IFCPROPERTYSINGLEVALUE('KeepProp',$,IFCLABEL('kept'),$);
#7=IFCPROPERTYSET('${guid(7)}',$,'Pset_Exclude',$,(#8));
#8=IFCPROPERTYSINGLEVALUE('ExcludedProp',$,IFCLABEL('secret-excluded'),$);
`));

    for (const run of [
      (ids: Set<number>) => decode(new StepExporter(store).export({ schema: 'IFC4', subsetEntityIds: ids }).content),
      (ids: Set<number>) => decode(exportAnonymizedSubset(store, ids, { keepPropertySets: true, guidRandom: seededRandom(14) }).content),
    ]) {
      const partial = run(new Set([1, 4, 5]));
      expect(findDanglingRefs(partial)).toEqual([]);
      expect(lineArgs(partial, 4)[HAS_PROPERTY_SETS_SLOT]).toBe('(#5)');
      expect(partial).toContain("'kept'");
      expect(partial).not.toContain('secret-excluded');

      const empty = run(new Set([1, 4]));
      expect(findDanglingRefs(empty)).toEqual([]);
      expect(lineArgs(empty, 4)[HAS_PROPERTY_SETS_SLOT]).toBe('$');
      expect(empty).not.toContain('IFCPROPERTYSET');
    }
  });

  it('keeps shared types/psets without leaking siblings and nulls excluded property references', async () => {
    const store = await parse(wrapIfc(`
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#2=IFCBUILDINGSTOREY('${guid(2)}',$,'Storey 1',$,$,$,$,$,.ELEMENT.,0.);
#3=IFCBUILDINGSTOREY('${guid(3)}',$,'Storey 2',$,$,$,$,$,.ELEMENT.,3.);
#4=IFCWALL('${guid(4)}',$,'Wall 1',$,$,$,$,$);
#5=IFCWALL('${guid(5)}',$,'Wall 2',$,$,$,$,$);
#6=IFCWALLTYPE('${guid(6)}',$,'SharedWallType',$,$,(#8,#9),$,$,$,.STANDARD.);
#7=IFCWALLTYPE('${guid(7)}',$,'OtherWallType',$,$,(#8),$,$,$,.STANDARD.);
#8=IFCPROPERTYSET('${guid(8)}',$,'Pset_Shared',$,(#10));
#9=IFCPROPERTYSET('${guid(9)}',$,'Pset_AddressRef',$,(#11));
#10=IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCLABEL('45dB'),$);
#11=IFCPROPERTYREFERENCEVALUE('AddressRef',$,$,#50);
#50=IFCPOSTALADDRESS($,$,$,$,('99 Secret Street'),$,'Hidden City',$,'00000','Country');
#20=IFCRELAGGREGATES('${guid(20)}',$,$,$,#1,(#2,#3));
#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(21)}',$,$,$,(#4),#2);
#22=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(22)}',$,$,$,(#5),#3);
#23=IFCRELDEFINESBYTYPE('${guid(23)}',$,$,$,(#4,#5),#6);
#24=IFCRELDEFINESBYPROPERTIES('${guid(24)}',$,$,$,(#6),#8);
`));

    const related = collectRelatedEntities(store, [4], { IfcRelDefinesByProperties: true });
    expect([6, 8, 9].every((id) => related.all.has(id))).toBe(true);
    expect([3, 5, 7].some((id) => related.all.has(id))).toBe(false);
    expect(
      related.groups.find((g) => g.relationship === 'IfcRelDefinesByProperties' && g.role === 'propertySet')?.expressIds,
    ).toEqual([8, 9]);

    const anon = exportAnonymizedSubset(store, related.all, { keepPropertySets: true, guidRandom: seededRandom(20) });
    const anonOut = decode(anon.content);
    expect(findDanglingRefs(anonOut)).toEqual([]);
    expect(anonOut).toContain("'45dB'");
    expect(anonOut).not.toContain('99 Secret Street');
    expect(anon.stats.droppedPropertyReferenceIds).toEqual([11]);
    expect(lineArgs(anonOut, 11)[3]).toBe('$');
  });

  it('preserves valid refs in dirty/mixed HasPropertySets lists while ignoring non-psets and phantom refs', async () => {
    const store = await parse(wrapIfc(`
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#3=IFCWALL('${guid(3)}',$,'Wall',$,$,$,$,$);
#4=IFCWALLTYPE('${guid(4)}',$,'WallType',$,$,(#5,$,'bad',#7,#9,#9999),$,$,$,.STANDARD.);
#5=IFCPROPERTYSET('${guid(5)}',$,'Pset_Keep',$,(#6));
#6=IFCPROPERTYSINGLEVALUE('Keep',$,IFCBOOLEAN(.T.),$);
#7=IFCPROPERTYSET('${guid(7)}',$,'Pset_Drop',$,(#8));
#8=IFCPROPERTYSINGLEVALUE('Drop',$,IFCBOOLEAN(.F.),$);
#9=IFCWALL('${guid(9)}',$,'Unrelated Wall',$,$,$,$,$);
#12=IFCRELDEFINESBYTYPE('${guid(12)}',$,$,$,(#3),#4);
`));

    // Mixed non-ref tokens ($, 'bad') must NOT cause valid #5 and #7 to be dropped.
    const related = collectRelatedEntities(store, [3], { IfcRelDefinesByProperties: true });
    expect(related.all.has(5)).toBe(true);
    expect(related.all.has(7)).toBe(true);
    expect(related.all.has(9)).toBe(false);
    expect(related.all.has(9999)).toBe(false);

    // Narrowing omits excluded model entities (#7, #9) while preserving #5, non-ref tokens, and pre-existing phantom #9999.
    const partialOut = decode(new StepExporter(store).export({
      schema: 'IFC4',
      subsetEntityIds: new Set([1, 3, 4, 5, 12]),
    }).content);
    expect(lineArgs(partialOut, 4)[HAS_PROPERTY_SETS_SLOT]).toBe("(#5,$,'bad',#9999)");
    expect(findDanglingRefs(partialOut)).toEqual([9999]);
  });

  it('respects visibleOnly, effective overlay edits/deletions/creations, and source-vs-overlay separation', async () => {
    const store = await parse(wrapIfc(`
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);
#2=IFCBUILDINGSTOREY('${guid(2)}',$,'Storey',$,$,$,$,$,.ELEMENT.,0.);
#3=IFCWALL('${guid(3)}',$,'Visible Wall',$,$,$,$,$);
#4=IFCWALL('${guid(4)}',$,'Hidden Wall',$,$,$,$,$);
#5=IFCWALLTYPE('${guid(5)}',$,'Visible Type',$,$,(#7,#11),(#15),$,$,.STANDARD.);
#6=IFCWALLTYPE('${guid(6)}',$,'Hidden Type',$,$,(#8),$,$,$,.STANDARD.);
#7=IFCPROPERTYSET('${guid(7)}',$,'Pset_A',$,(#9));
#8=IFCPROPERTYSET('${guid(8)}',$,'Pset_Hidden',$,(#10));
#9=IFCPROPERTYSINGLEVALUE('PropA',$,IFCLABEL('A'),$);
#10=IFCPROPERTYSINGLEVALUE('PropH',$,IFCLABEL('H'),$);
#11=IFCPROPERTYSET('${guid(11)}',$,'Pset_B',$,(#12));
#12=IFCPROPERTYSINGLEVALUE('PropB',$,IFCLABEL('B'),$);
#13=IFCCARTESIANPOINT((0.,0.,0.));
#14=IFCAXIS2PLACEMENT3D(#13,$,$);
#15=IFCREPRESENTATIONMAP(#14,$);
#20=IFCRELAGGREGATES('${guid(20)}',$,$,$,#1,(#2));
#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(21)}',$,$,$,(#3,#4),#2);
#22=IFCRELDEFINESBYTYPE('${guid(22)}',$,$,$,(#3),#5);
#23=IFCRELDEFINESBYTYPE('${guid(23)}',$,$,$,(#4),#6);
`));

    // visibleOnly keeps visible type's psets and drops hidden wall's exclusive type & pset.
    const visibleOut = decode(new StepExporter(store).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([4]),
    }).content);
    expect(findDanglingRefs(visibleOut)).toEqual([]);
    expect(lineArgs(visibleOut, 5)[HAS_PROPERTY_SETS_SLOT]).toBe('(#7,#11)');
    expect(visibleOut).not.toMatch(/^#[468]=/m);

    // Live overlay: editing Pset_A on type #5 while #11 is excluded from subsetEntityIds keeps the
    // generated replacement pset connected to 'EditedA' and narrows #11 out of rewritten HasPropertySets.
    const editView = new MutablePropertyView(null, 'live-edit');
    editView.setProperty(5, 'Pset_A', 'PropA', 'EditedA');
    const editedSubsetOut = decode(new StepExporter(store, editView).export({
      schema: 'IFC4',
      subsetEntityIds: new Set([1, 2, 3, 5, 7, 20, 21, 22]),
    }).content);
    expect(findDanglingRefs(editedSubsetOut)).toEqual([]);
    expect(editedSubsetOut).not.toMatch(/^#11=/m);
    const repMatch = /^\(#(\d+)\)$/.exec(lineArgs(editedSubsetOut, 5)[HAS_PROPERTY_SETS_SLOT]);
    expect(repMatch).not.toBeNull();
    const repId = Number(repMatch![1]);
    expect(repId).not.toBe(7);
    expect(extractTypeEntityOwnProperties(await parse(editedSubsetOut), 5)).toEqual([
      expect.objectContaining({
        name: 'Pset_A',
        properties: [expect.objectContaining({ name: 'PropA', value: 'EditedA' })],
      }),
    ]);

    // No-op deletion of a pset #5 does not own alongside omitted sibling #11 narrows #11 out in full
    // subset export without claiming a delivered modification, and emits nothing in deltaOnly.
    const noopView = new MutablePropertyView(null, 'live-noop');
    noopView.deletePropertySet(5, 'Pset_NotOwned');
    const noopFull = new StepExporter(store, noopView).export({
      schema: 'IFC4',
      subsetEntityIds: new Set([1, 2, 3, 5, 7, 20, 21, 22]),
    });
    const noopFullOut = decode(noopFull.content);
    expect(findDanglingRefs(noopFullOut)).toEqual([]);
    expect(lineArgs(noopFullOut, 5)[HAS_PROPERTY_SETS_SLOT]).toBe('(#7)');
    expect(noopFull.stats.modifiedEntityCount).toBe(0);

    const noopDelta = new StepExporter(store, noopView).export({
      schema: 'IFC4',
      subsetEntityIds: new Set([1, 2, 3, 5, 7, 20, 21, 22]),
      deltaOnly: true,
    });
    expect(noopDelta.stats.entityCount).toBe(0);
    expect(noopDelta.stats.modifiedEntityCount).toBe(0);

    // Live overlay deletion of a source pset narrows HasPropertySets on both source and overlay-created
    // types without narrowing RepresentationMaps (#15).
    const deleteView = new MutablePropertyView(null, 'live-delete');
    const deleteEditor = new StoreEditor(store, deleteView);
    deleteView.deleteEntity(7);
    deleteView.deleteEntity(15);
    const createdTypeId = deleteEditor.addEntity('IfcWallType', [
      guid(500), null, 'CreatedType', null, null, ['#7', '#11'], null, null, null, '.STANDARD.',
    ]).expressId;
    const deletedOut = decode(new StepExporter(store, deleteView).export({ schema: 'IFC4' }).content);
    expect(lineArgs(deletedOut, 5)[HAS_PROPERTY_SETS_SLOT]).toBe('(#11)');
    expect(lineArgs(deletedOut, 5)[HAS_PROPERTY_SETS_SLOT + 1]).toBe('(#15)');
    expect(lineArgs(deletedOut, createdTypeId)[HAS_PROPERTY_SETS_SLOT]).toBe('(#11)');
    expect(findDanglingRefs(deletedOut)).toEqual([15]);

    // Source-domain helpers stay independent of live overlays.
    const rel = collectRelatedEntities(store, [3], { IfcRelDefinesByProperties: true });
    expect(rel.all.has(7)).toBe(true);
    expect(rel.all.has(createdTypeId)).toBe(false);
  });

  it('bounds HasPropertySets expansion by WORK_BUDGET without wasting budget popping leaf psets', async () => {
    const buildFanoutModel = (count: number): string => {
      const base = 10_000;
      const refs: string[] = [];
      const lines = [
        `#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,$);`,
        `#3=IFCWALL('${guid(3)}',$,'Wall',$,$,$,$,$);`,
      ];
      for (let i = 0; i < count; i++) {
        const id = base + i;
        refs.push(`#${id}`);
        lines.push(`#${id}=IFCPROPERTYSET('${guid(id)}',$,'Pset_${i}',$,());`);
      }
      lines.push(`#4=IFCWALLTYPE('${guid(4)}',$,'WallType',$,$,(${refs.join(',')}),$,$,$,.STANDARD.);`);
      lines.push(`#12=IFCRELDEFINESBYTYPE('${guid(12)}',$,$,$,(#3),#4);`);
      return wrapIfc(lines.join('\n'));
    };

    // 4,995 psets + wall (1) + wallType (1) = 4,997 <= WORK_BUDGET (5,000): must NOT truncate.
    // Re-enqueuing leaf psets onto the BFS queue would double-charge them (9,990 > 5,000) and truncate.
    const withinStore = await parse(buildFanoutModel(4_995));
    const withinRel = collectRelatedEntities(withinStore, [3], { IfcRelDefinesByProperties: true });
    expect(withinRel.truncated).toBe(false);
    expect(withinRel.all.has(10_000 + 4_994)).toBe(true);

    // 5,005 psets exceeds WORK_BUDGET: stops mid-list, reports truncated, omits tail, and exports with 0 dangling refs.
    const overStore = await parse(buildFanoutModel(5_005));
    const overRel = collectRelatedEntities(overStore, [3], { IfcRelDefinesByProperties: true });
    expect(overRel.truncated).toBe(true);
    expect(overRel.all.has(10_000)).toBe(true);
    expect(overRel.all.has(10_000 + 5_004)).toBe(false);

    const truncStepOut = decode(new StepExporter(overStore).export({ schema: 'IFC4', subsetEntityIds: overRel.all }).content);
    expect(findDanglingRefs(truncStepOut)).toEqual([]);
    const truncAnonOut = decode(exportAnonymizedSubset(overStore, overRel.all, {
      keepPropertySets: true,
      guidRandom: seededRandom(30),
    }).content);
    expect(findDanglingRefs(truncAnonOut)).toEqual([]);
  }, 30_000);
});

const FZK_HAUS = resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../../../tests/models/ara3d/AC20-FZK-Haus.ifc',
);

describe('real model AC20-FZK-Haus.ifc type-owned HasPropertySets retention', () => {
  it.skipIf(!existsSync(FZK_HAUS))(
    'AC20-FZK-Haus (skipped without `pnpm fixtures`): storeys #479 and #35065 retain, narrow, and reopen cleanly',
    async () => {
      const bytes = await readFile(FZK_HAUS);
      const store = await new IfcParser().parseColumnar(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      );

      const cases: ReadonlyArray<{ storeyId: number; psetIds: readonly number[]; typeId: number }> = [
        { storeyId: 479, psetIds: [17731, 17734, 19460, 19463, 19763, 19766, 23270, 23273, 23275, 24190, 24193, 24195, 31393, 31396, 31398], typeId: 17730 },
        { storeyId: 35065, psetIds: [67451, 67454], typeId: 67450 },
      ];

      for (const { storeyId, psetIds, typeId } of cases) {
        const contained = store.relationships.forward
          .getEdges(storeyId, RelationshipType.ContainsElements)
          .map((e) => e.target);
        expect(contained.length).toBeGreaterThan(0);

        const relOn = collectRelatedEntities(store, contained, { IfcRelDefinesByProperties: true });
        expect(relOn.truncated).toBe(false);
        for (const id of psetIds) expect(relOn.all.has(id)).toBe(true);

        const schema = store.schemaVersion === 'IFC2X3' || store.schemaVersion === 'IFC4' || store.schemaVersion === 'IFC4X3'
          ? store.schemaVersion
          : 'IFC4';

        // Retention ON in both StepExporter and exportAnonymizedSubset, plus reopen check.
        const stepOn = decode(new StepExporter(store).export({ schema, subsetEntityIds: relOn.all }).content);
        expect(findDanglingRefs(stepOn)).toEqual([]);
        expect(extractTypeEntityOwnProperties(await parse(stepOn), typeId).length).toBeGreaterThanOrEqual(2);

        const anonOn = exportAnonymizedSubset(store, relOn.all, { keepPropertySets: true, guidRandom: seededRandom(storeyId) });
        const anonOnOut = decode(anonOn.content);
        expect(findDanglingRefs(anonOnOut)).toEqual([]);
        expect(anonOn.stats.droppedPropertySetIds).toEqual([]);
        expect(extractTypeEntityOwnProperties(await parse(anonOnOut), typeId).length).toBeGreaterThanOrEqual(2);

        // Default collectRelatedEntities (IfcRelDefinesByProperties: false) in bare StepExporter narrows cleanly.
        const relOff = collectRelatedEntities(store, contained);
        const stepOff = decode(new StepExporter(store).export({ schema, subsetEntityIds: relOff.all }).content);
        expect(findDanglingRefs(stepOff)).toEqual([]);
        expect(lineArgs(stepOff, typeId)[HAS_PROPERTY_SETS_SLOT]).toBe('$');

        // Explicit redaction drops all type-owned property definitions.
        const anonDrop = exportAnonymizedSubset(store, relOn.all, { keepPropertySets: false, guidRandom: seededRandom(storeyId + 1) });
        expect(findDanglingRefs(decode(anonDrop.content))).toEqual([]);
        for (const id of psetIds) expect(anonDrop.stats.droppedPropertySetIds).toContain(id);
      }
    },
    30_000,
  );
});
