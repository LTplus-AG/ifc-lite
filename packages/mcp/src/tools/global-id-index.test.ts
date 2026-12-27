/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression and differential tests for GlobalId lookup indexing.
 *
 * Imports only public/pre-existing entry points (`findByGlobalId`,
 * `resolveGlobalIds`, `diffTools`, `loadIfcModel`, `loadIfcModelFromBytes`) so
 * the test-revert oracle can run these tests directly against `main`.
 */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { EntityNode } from '@ifc-lite/query';
import { iterateEffectiveEntityIds } from '@ifc-lite/mutations';
import { compressSource, compressSourceInPlace, createSyntheticDataStore } from '@ifc-lite/parser';
import { createBimContext } from '@ifc-lite/sdk';
import { pendingOverlay } from '@ifc-lite/sdk/headless';
import { fullScope } from '../auth/scope.js';
import {
  DEFAULT_CONFIG,
  InMemoryModelRegistry,
  NOOP_PROGRESS,
  SILENT_LOGGER,
  type LoadedModel,
  type ToolContext,
} from '../context.js';
import { HeadlessLikeBackend } from '../headless-backend.js';
import { loadIfcModel, loadIfcModelFromBytes } from '../loader.js';
import { diffTools } from './diff.js';
import { undoPendingMutations } from './mutation-undo.js';
import { findByGlobalId, resolveGlobalIds } from './util.js';

const wallFixture = fileURLToPath(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
const ifcxFixture = fileURLToPath(new URL('../../../../apps/viewer/public/samples/hello-wall.ifcx', import.meta.url));
const fzkFixture = fileURLToPath(new URL('../../../../tests/models/ara3d/AC20-FZK-Haus.ifc', import.meta.url));

/** Reference scan mirroring the original linear implementation on main. */
function referenceFindByGlobalId(model: LoadedModel, globalId: string): number | null {
  const overlay = pendingOverlay(model);
  for (const created of overlay?.created ?? []) {
    if (created.globalId === globalId) return created.expressId;
  }
  for (const { expressId, overlayCreated } of iterateEffectiveEntityIds(model.store, model.backend.getMutationView())) {
    if (overlayCreated) continue;
    if (new EntityNode(model.store, expressId).globalId === globalId) return expressId;
  }
  return null;
}

function referenceResolveGlobalIds(model: LoadedModel, globalIds: Iterable<string>): Map<string, number[]> {
  const wanted = new Set(globalIds);
  const carriers = new Map<string, number[]>();
  if (wanted.size === 0) return carriers;
  const note = (globalId: string, expressId: number): void => {
    const list = carriers.get(globalId);
    if (list) list.push(expressId);
    else carriers.set(globalId, [expressId]);
  };
  const overlay = pendingOverlay(model);
  for (const created of overlay?.created ?? []) {
    if (wanted.has(created.globalId)) note(created.globalId, created.expressId);
  }
  for (const { expressId, overlayCreated } of iterateEffectiveEntityIds(model.store, model.backend.getMutationView())) {
    if (overlayCreated) continue;
    const globalId = new EntityNode(model.store, expressId).globalId;
    if (wanted.has(globalId)) note(globalId, expressId);
  }
  return carriers;
}

function referenceCollectGlobalIds(model: LoadedModel): Set<string> {
  const overlay = pendingOverlay(model);
  const gids = new Set<string>();
  for (const { expressId, overlayCreated } of iterateEffectiveEntityIds(model.store, model.backend.getMutationView())) {
    if (overlayCreated) continue;
    const gid = new EntityNode(model.store, expressId).globalId;
    if (gid) gids.add(gid);
  }
  for (const entity of overlay?.created ?? []) gids.add(entity.globalId);
  return gids;
}

function makeStep(body: string, schema = 'IFC4'): Uint8Array {
  const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-01-01',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${body}
ENDSEC;
END-ISO-10303-21;
`;
  return new TextEncoder().encode(text);
}

/** Build a valid uncompressed (STORE) ZIP archive containing a single `.ifc` entry. */
function makeStoredZip(entryName: string, payload: Uint8Array): Uint8Array {
  const nameBytes = new TextEncoder().encode(entryName);
  let crc = 0xffffffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload[i];
    for (let b = 0; b < 8; b++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const localLen = 30 + nameBytes.length + payload.length;
  const centralLen = 46 + nameBytes.length;
  const out = new Uint8Array(localLen + centralLen + 22);
  const view = new DataView(out.buffer);
  // Local file header
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint32(14, crc, true);
  view.setUint32(18, payload.length, true);
  view.setUint32(22, payload.length, true);
  view.setUint16(26, nameBytes.length, true);
  out.set(nameBytes, 30);
  out.set(payload, 30 + nameBytes.length);
  // Central directory header
  const cd = localLen;
  view.setUint32(cd, 0x02014b50, true);
  view.setUint16(cd + 4, 20, true);
  view.setUint16(cd + 6, 20, true);
  view.setUint32(cd + 16, crc, true);
  view.setUint32(cd + 20, payload.length, true);
  view.setUint32(cd + 24, payload.length, true);
  view.setUint16(cd + 28, nameBytes.length, true);
  out.set(nameBytes, cd + 46);
  // End of central directory
  const eocd = cd + centralLen;
  view.setUint32(eocd, 0x06054b50, true);
  view.setUint16(eocd + 8, 1, true);
  view.setUint16(eocd + 10, 1, true);
  view.setUint32(eocd + 12, centralLen, true);
  view.setUint32(eocd + 16, cd, true);
  return out;
}

function makeModelFromStore(store: LoadedModel['store'], id = 'm'): LoadedModel {
  const backend = new HeadlessLikeBackend(store, `${id}.ifc`, id);
  return {
    id,
    name: `${id}.ifc`,
    bim: createBimContext({ backend }),
    store,
    backend,
    loadedAt: Date.now(),
  };
}

function makeCtx(models: LoadedModel[]): ToolContext {
  const registry = new InMemoryModelRegistry();
  for (const m of models) registry.add(m);
  return {
    registry,
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: DEFAULT_CONFIG,
  };
}

function assertDifferentialParity(model: LoadedModel, queries: string[]): void {
  for (const gid of queries) {
    expect(findByGlobalId(model, gid), `findByGlobalId(${JSON.stringify(gid)})`).toBe(
      referenceFindByGlobalId(model, gid),
    );
  }
  const actual = resolveGlobalIds(model, queries);
  const expected = referenceResolveGlobalIds(model, queries);
  expect([...actual.entries()]).toEqual([...expected.entries()]);
  // Also verify reverse query order preserves exact store-visit key order.
  const reversed = [...queries].reverse();
  expect([...resolveGlobalIds(model, reversed).entries()]).toEqual([...referenceResolveGlobalIds(model, reversed).entries()]);
}

describe('GlobalId index regression and differential parity', () => {
  it('reads zero store records on a second lookup (regression: fails on main)', async () => {
    const lines: string[] = [];
    for (let i = 1; i <= 200; i++) {
      lines.push(`#${i}=IFCCARTESIANPOINT((${i}.,0.,0.));`);
    }
    lines.push(
      `#300=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);`,
      `#301=IFCWALL('0000000000000000000002',$,'W1',$,$,$,$,$,.STANDARD.);`,
      `#302=IFCWALL('0000000000000000000003',$,'W2',$,$,$,$,$,.STANDARD.);`,
      `#303=IFCPROPERTYSET('0000000000000000000004',$,'Pset_WallCommon',$,());`,
    );
    const model = await loadIfcModelFromBytes(makeStep(lines.join('\n')), 'geom-heavy.ifc');
    try {
      // First lookup warms the per-store index.
      expect(findByGlobalId(model, '0000000000000000000002')).toBe(301);

      const getEntitySpy = vi.spyOn(model.store, 'getEntity');
      const getGlobalIdSpy = vi.spyOn(model.store.entities, 'getGlobalId');
      const byIdGetSpy = vi.spyOn(model.store.entityIndex.byId, 'get');
      const decodeSpy = vi.spyOn(model.store.source, 'decodeUtf8');

      // Second lookups (table entity, non-table pset, miss, bulk, diff) must read 0 records.
      expect(findByGlobalId(model, '0000000000000000000003')).toBe(302);
      expect(findByGlobalId(model, '0000000000000000000004')).toBe(303);
      expect(findByGlobalId(model, 'no-such-guid-000000000')).toBeNull();
      expect(resolveGlobalIds(model, [
        '0000000000000000000001',
        '0000000000000000000004',
        'missing',
      ])).toEqual(new Map([
        ['0000000000000000000001', [300]],
        ['0000000000000000000004', [303]],
      ]));

      const modelDiffTool = diffTools.find((t) => t.name === 'model_diff')!;
      const diffRes = await modelDiffTool.handler(
        { a: model.id, b: model.id, by_entity: true, by_content: false },
        makeCtx([model]),
      );
      expect(diffRes.structuredContent).toMatchObject({
        entityDiff: { added: [], removed: [], common: 4 },
      });

      expect(getEntitySpy).toHaveBeenCalledTimes(0);
      expect(getGlobalIdSpy).toHaveBeenCalledTimes(0);
      expect(byIdGetSpy).toHaveBeenCalledTimes(0);
      expect(decodeSpy).toHaveBeenCalledTimes(0);
    } finally {
      model.backend.dispose();
    }
  });

  it('matches the reference scan on real STEP, IFCX, and IFCZIP fixtures', async () => {
    const stepModel = await loadIfcModel(wallFixture);
    const ifcxModel = await loadIfcModel(ifcxFixture);
    const zipBytes = makeStoredZip('wall.ifc', makeStep(`
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);
#2=IFCWALL('0000000000000000000002',$,'W',$,$,$,$,$,.STANDARD.);
#3=IFCPROPERTYSET('0000000000000000000003',$,'Pset',$,());
`));
    const zipModel = await loadIfcModelFromBytes(zipBytes, 'bundle.ifczip');
    try {
      for (const m of [stepModel, ifcxModel, zipModel]) {
        const allGids = [...referenceCollectGlobalIds(m)];
        expect(allGids.length).toBeGreaterThan(0);
        assertDifferentialParity(m, [...allGids, 'missing-guid', '']);
      }
    } finally {
      stepModel.backend.dispose();
      ifcxModel.backend.dispose();
      zipModel.backend.dispose();
    }
  });

  it.skipIf(!existsSync(fzkFixture))('matches every GlobalId on AC20-FZK-Haus including non-table records', async () => {
    const model = await loadIfcModel(fzkFixture);
    try {
      const refCarriers = referenceResolveGlobalIds(model, referenceCollectGlobalIds(model));
      const allGids = [...refCarriers.keys()];
      expect(allGids.length).toBeGreaterThan(1000);
      expect(resolveGlobalIds(model, allGids)).toEqual(refCarriers);
      const step = Math.max(1, Math.floor(allGids.length / 20));
      for (let i = 0; i < allGids.length; i += step) {
        const gid = allGids[i];
        expect(findByGlobalId(model, gid)).toBe(refCarriers.get(gid)![0]);
      }
      for (const gid of [allGids[0], allGids[allGids.length - 1], 'missing']) {
        expect(findByGlobalId(model, gid)).toBe(referenceFindByGlobalId(model, gid));
      }
      const modelDiffTool = diffTools.find((t) => t.name === 'model_diff')!;
      const diffRes = await modelDiffTool.handler(
        { a: model.id, b: model.id, by_entity: true, by_content: false },
        makeCtx([model]),
      );
      expect(diffRes.structuredContent).toMatchObject({
        entityDiff: { added: [], removed: [], common: allGids.length },
      });
    } finally {
      model.backend.dispose();
    }
  }, 30_000);

  it('preserves exact non-IfcRoot, unknown-type, null, empty, malformed, escaped, comment and wide-record semantics', async () => {
    const wideAttrs = Array.from({ length: 260 }, () => '$').join(',');
    const body = [
      // Duplicate GlobalId where non-table Pset (#5) enters byType BEFORE any IfcWall (#41).
      `#5=IFCPROPERTYSET('DupCrossBucket00000001',$,'FirstInByType',$,());`,
      // Known non-IfcRoot with string attr 0: must NOT match.
      `#10=IFCMATERIAL('Concrete',$,$);`,
      `#11=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCLABEL('Yes'),$);`,
      `#12=IFCORGANIZATION('OrgId',$,$,$,$);`,
      // Unknown vendor type with string attr 0 vs bare enum attr 0.
      `#20=IFCVENDORWIDGET('VendorGuid000000000001',$,'V');`,
      `#21=IFCVENDORWIDGET(.USERDEFINED.,$,'EnumAttr0');`,
      // Known IfcRoot with null, empty, malformed, escaped, comment, multiline, wide (>256 attrs).
      `#30=IFCWALL($,$,'NullGid',$,$,$,$,$,.STANDARD.);`,
      `#31=IFCWALL('',$,'EmptyGid',$,$,$,$,$,.STANDARD.);`,
      `#32=IFCWALL('short-malformed',$,'Short',$,$,$,$,$,.STANDARD.);`,
      `#33=IFCPROPERTYSET('O''Brien\\X2\\00FC\\X0\\',$,'EscapedPset',$,());`,
      `#34=IFCPROPERTYSET(/* comment */ 'CommentedGuid000000001',$,'Commented',$,());`,
      `#35=IFCPROPERTYSET(\n  'MultilineGuid000000001',\n  $,'Wrapped',$,());`,
      `#36=IFCPROPERTYSET('TooWideGuid00000000001',${wideAttrs});`,
      `#37=IFCPROPERTYSET(.NOTDEFINED.,$,'BareEnumOnKnownRoot',$,());`,
      `#38=IFCPROPERTYSET(1.5abc,$,'MalformedNumOnKnownRoot',$,());`,
      `#41=IFCWALL('DupCrossBucket00000001',$,'SecondInByType',$,$,$,$,$,.STANDARD.);`,
      `#42=IFCWALL('DupSameBucket000000001',$,'FirstWall',$,$,$,$,$,.STANDARD.);`,
      `#43=IFCWALL('DupSameBucket000000001',$,'SecondWall',$,$,$,$,$,.STANDARD.);`,
    ].join('\n');

    const model = await loadIfcModelFromBytes(makeStep(body), 'edges.ifc');
    try {
      const queries = [
        'Concrete',
        'IsExternal',
        'OrgId',
        'VendorGuid000000000001',
        '.USERDEFINED.',
        'USERDEFINED',
        '',
        'short-malformed',
        "O'Brienü",
        'CommentedGuid000000001',
        'MultilineGuid000000001',
        'TooWideGuid00000000001',
        '.NOTDEFINED.',
        '1.5abc',
        'DupCrossBucket00000001',
        'DupSameBucket000000001',
        'nonexistent',
      ];
      assertDifferentialParity(model, queries);
      // Confirm key invariants explicitly.
      expect(findByGlobalId(model, 'Concrete')).toBeNull();
      expect(findByGlobalId(model, 'IsExternal')).toBeNull();
      expect(findByGlobalId(model, 'VendorGuid000000000001')).toBe(20);
      expect(findByGlobalId(model, '.USERDEFINED.')).toBeNull();
      expect(findByGlobalId(model, "O'Brienü")).toBe(33);
      expect(findByGlobalId(model, 'CommentedGuid000000001')).toBe(34);
      expect(findByGlobalId(model, 'TooWideGuid00000000001')).toBeNull();
      // Pset #5 appeared before Wall #41 in byType order, even though Wall #41 is in EntityTable.
      expect(findByGlobalId(model, 'DupCrossBucket00000001')).toBe(5);
      expect(resolveGlobalIds(model, ['DupCrossBucket00000001']).get('DupCrossBucket00000001')).toEqual([5, 41]);
      expect(resolveGlobalIds(model, ['DupSameBucket000000001']).get('DupSameBucket000000001')).toEqual([42, 43]);
    } finally {
      model.backend.dispose();
    }
  });

  it('tracks creates, deletes, retypes, undo, and model_diff accurately without rebuilding stalely', async () => {
    const body = [
      `#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);`,
      `#2=IFCWALL('0000000000000000000002',$,'W1',$,$,$,$,$,.STANDARD.);`,
      `#3=IFCWALL('0000000000000000000002',$,'W2',$,$,$,$,$,.STANDARD.);`,
      `#4=IFCWALL('0000000000000000000004',$,'W4',$,$,$,$,$,.STANDARD.);`,
    ].join('\n');
    const model = await loadIfcModelFromBytes(makeStep(body), 'mutations.ifc');
    const queries = ['0000000000000000000001', '0000000000000000000002', '0000000000000000000004', '0000000000000000000099'];
    try {
      // Warm index before mutations.
      assertDifferentialParity(model, queries);

      model.backend.ensureEditor();
      const view = model.backend.getMutationView()!;

      // Create queued twin for duplicate GlobalId + brand-new GlobalId.
      const twinId = model.backend.store.addEntity(model.id, {
        type: 'IfcWall',
        attributes: [`'0000000000000000000002'`, null, `'Twin'`],
      }).expressId;
      const freshId = model.backend.store.addEntity(model.id, {
        type: 'IfcWall',
        attributes: [`'0000000000000000000099'`, null, `'Fresh'`],
      }).expressId;
      expect(findByGlobalId(model, '0000000000000000000002')).toBe(twinId);
      expect(resolveGlobalIds(model, ['0000000000000000000002']).get('0000000000000000000002')).toEqual([twinId, 2, 3]);
      expect(findByGlobalId(model, '0000000000000000000099')).toBe(freshId);
      assertDifferentialParity(model, queries);

      // Delete first store carrier (#2) and sole carrier (#4), plus retype #3.
      view.deleteEntity(2);
      view.deleteEntity(4);
      view.setEntityType(3, 'IfcBeam');
      expect(resolveGlobalIds(model, ['0000000000000000000002']).get('0000000000000000000002')).toEqual([twinId, 3]);
      expect(findByGlobalId(model, '0000000000000000000004')).toBeNull();
      assertDifferentialParity(model, queries);

      // Delete queued twin -> falls back to live #3.
      view.deleteEntity(twinId);
      expect(findByGlobalId(model, '0000000000000000000002')).toBe(3);
      assertDifferentialParity(model, queries);

      // Undo delete of #4 -> #4 returns immediately.
      view.restoreFromTombstone(4);
      expect(findByGlobalId(model, '0000000000000000000004')).toBe(4);
      assertDifferentialParity(model, queries);

      // Undo via mutation-undo helper on a fresh delete.
      view.deleteEntity(4);
      expect(findByGlobalId(model, '0000000000000000000004')).toBeNull();
      undoPendingMutations(view, 1);
      expect(findByGlobalId(model, '0000000000000000000004')).toBe(4);
      assertDifferentialParity(model, queries);

      // model_diff reflects live creates and deletes identically to referenceCollectGlobalIds.
      const baseModel = await loadIfcModelFromBytes(makeStep(body), 'base.ifc', 'base');
      try {
        const modelDiffTool = diffTools.find((t) => t.name === 'model_diff')!;
        const diffRes = await modelDiffTool.handler(
          { a: baseModel.id, b: model.id, by_entity: true, by_content: false },
          makeCtx([baseModel, model]),
        );
        const ed = (diffRes.structuredContent as { entityDiff: { added: string[]; removed: string[]; common: number } }).entityDiff;
        expect(ed.added).toEqual(['0000000000000000000099']);
        expect(ed.removed).toEqual([]);
        expect(ed.common).toBe(3);
      } finally {
        baseModel.backend.dispose();
      }
    } finally {
      model.backend.dispose();
    }
  });

  it('handles empty stores, synthetic non-root EntityTable GlobalIds, compressed sources, and in-place store updates', async () => {
    // 1. Empty store
    const empty = makeModelFromStore(createSyntheticDataStore({ schemaVersion: 'IFC4', fileSize: 0, entities: [] }), 'empty');
    expect(findByGlobalId(empty, 'anything')).toBeNull();
    expect(resolveGlobalIds(empty, ['anything'])).toEqual(new Map());
    empty.backend.dispose();

    // 2. Synthetic store where a known non-IfcRoot explicitly carries a GlobalId in EntityTable
    const synth = makeModelFromStore(createSyntheticDataStore({
      schemaVersion: 'IFC4',
      fileSize: 0,
      entities: [
        { expressId: 1, type: 'IfcMaterial', globalId: 'MaterialGid00000000001', name: 'Steel' },
        { expressId: 2, type: 'IfcWall', globalId: 'WallGid000000000000001', name: 'W1' },
      ],
    }), 'synth');
    assertDifferentialParity(synth, ['MaterialGid00000000001', 'WallGid000000000000001', 'missing']);
    expect(findByGlobalId(synth, 'MaterialGid00000000001')).toBe(1);
    synth.backend.dispose();

    // 3. Block-compressed (non-resident) source bytes
    const raw = makeStep(`
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);
#2=IFCPROPERTYSET('0000000000000000000002',$,'CompressedPset',$,());
`);
    const compressedModel = await loadIfcModelFromBytes(raw, 'compressed.ifc');
    try {
      const payload = compressSource(compressedModel.store.source.materialize());
      compressSourceInPlace(compressedModel.store.source, payload);
      expect(compressedModel.store.source.isResident).toBe(false);
      assertDifferentialParity(compressedModel, ['0000000000000000000001', '0000000000000000000002', 'missing']);
    } finally {
      compressedModel.backend.dispose();
    }

    // 4. In-place store mutation invalidates cached index (e.g., tabular type override or replaced entityIndex)
    const ifcx = await loadIfcModel(ifcxFixture);
    try {
      const firstGid = [...referenceCollectGlobalIds(ifcx)][0];
      expect(findByGlobalId(ifcx, firstGid)).not.toBeNull();
      const firstId = ifcx.store.entities.expressId[0];
      ifcx.store.entities.setTypeOverride(firstId, 'IfcBeam');
      assertDifferentialParity(ifcx, [firstGid]);
    } finally {
      ifcx.backend.dispose();
    }
  });

  it('matches main when STEP record ids repeat with another class or the same class', async () => {
    const otherClassBody = [
      `#1=IFCMATERIAL('m',$,$);`,
      `#2=IFCWALL('000000000000000000000A',$,'W',$,$,$,$,$,.STANDARD.);`,
      `#1=IFCPROPERTYSET('000000000000000000000A',$,'P',$,());`,
    ].join('\n');
    const sameClassBody = [
      `#5=IFCWALL('000000000000000000000B',$,'First',$,$,$,$,$,.STANDARD.);`,
      `#6=IFCWALL('000000000000000000000C',$,'Mid',$,$,$,$,$,.STANDARD.);`,
      `#5=IFCWALL('000000000000000000000C',$,'Second',$,$,$,$,$,.STANDARD.);`,
    ].join('\n');
    const m1 = await loadIfcModelFromBytes(makeStep(otherClassBody), 'repeat-other.ifc');
    const m2 = await loadIfcModelFromBytes(makeStep(sameClassBody), 'repeat-same.ifc');
    try {
      assertDifferentialParity(m1, ['000000000000000000000A', 'm', 'missing']);
      expect(findByGlobalId(m1, '000000000000000000000A')).toBe(1);
      expect(resolveGlobalIds(m1, ['000000000000000000000A']).get('000000000000000000000A')).toEqual([1, 2, 1]);
      assertDifferentialParity(m2, ['000000000000000000000B', '000000000000000000000C', 'missing']);
    } finally {
      m1.backend.dispose();
      m2.backend.dispose();
    }
  });

  it('preserves model_diff GlobalId order after deleting the first carrier of a duplicate', async () => {
    const body = [
      `#1=IFCWALL('000000000000000000000A',$,'A1',$,$,$,$,$,.STANDARD.);`,
      `#2=IFCWALL('000000000000000000000B',$,'B1',$,$,$,$,$,.STANDARD.);`,
      `#3=IFCWALL('000000000000000000000A',$,'A2',$,$,$,$,$,.STANDARD.);`,
    ].join('\n');
    const left = await loadIfcModelFromBytes(makeStep(body), 'dup-del.ifc', 'left');
    const empty = makeModelFromStore(createSyntheticDataStore({ schemaVersion: 'IFC4', fileSize: 0, entities: [] }), 'empty');
    try {
      // Warm index before deletion, then tombstone the first carrier of A (#1).
      expect(findByGlobalId(left, '000000000000000000000A')).toBe(1);
      left.backend.ensureEditor();
      left.backend.getMutationView()!.deleteEntity(1);

      const modelDiffTool = diffTools.find((t) => t.name === 'model_diff')!;
      const res = await modelDiffTool.handler(
        { a: 'left', b: 'empty', by_entity: true, by_content: false },
        makeCtx([left, empty]),
      );
      const removed = (res.structuredContent as { entityDiff: { removed: string[] } }).entityDiff.removed;
      expect(removed).toEqual([...referenceCollectGlobalIds(left)]);
      expect(removed).toEqual(['000000000000000000000B', '000000000000000000000A']);
    } finally {
      left.backend.dispose();
      empty.backend.dispose();
    }
  });

  it('falls back to the full reader on unusual quotes so refused wide records are not accepted', async () => {
    const body = [
      `#1=IFCPROPERTYSET('000000000000000000000A',x'${','.repeat(257)}');`,
      `#2=IFCPROPERTYSET('000000000000000000000B',x'a,b',$,$,());`,
      `#3=IFCPROPERTYSET('000000000000000000000C',$,'ok',$,(#10));`,
    ].join('\n');
    const model = await loadIfcModelFromBytes(makeStep(body), 'unusual-quotes.ifc');
    try {
      const queries = ['000000000000000000000A', '000000000000000000000B', '000000000000000000000C'];
      assertDifferentialParity(model, queries);
      expect(findByGlobalId(model, '000000000000000000000A')).toBeNull();
      expect(findByGlobalId(model, '000000000000000000000C')).toBe(3);
    } finally {
      model.backend.dispose();
    }
  });

  it('retries records whose full read returned null once instead of hiding them forever', async () => {
    const body = [
      `#1=IFCPROPERTYSET(/* force full reader */ '000000000000000000000A',$,'P1',$,());`,
      `#2=IFCWALL('000000000000000000000A',$,'W2',$,$,$,$,$,.STANDARD.);`,
      `#3=IFCPROPERTYSET(/* force full reader */ '000000000000000000000Z',$,'P3',$,());`,
    ].join('\n');
    const model = await loadIfcModelFromBytes(makeStep(body), 'transient-null.ifc', 'm');
    const empty = makeModelFromStore(createSyntheticDataStore({ schemaVersion: 'IFC4', fileSize: 0, entities: [] }), 'empty');
    try {
      const origGetEntity = model.store.getEntity.bind(model.store);
      const failedOnce = new Set<number>();
      vi.spyOn(model.store, 'getEntity').mockImplementation((id: number) => {
        if ((id === 1 || id === 3) && !failedOnce.has(id)) {
          failedOnce.add(id);
          return null;
        }
        return origGetEntity(id);
      });

      // First lookup hits transient nulls on #1 and #3 (building the index while failing).
      expect(findByGlobalId(model, '000000000000000000000A')).toBe(2);
      // Next lookups (after transient nulls cleared) must see recovered #1 (before #2!) and #3.
      expect(findByGlobalId(model, '000000000000000000000Z')).toBe(3);
      expect(findByGlobalId(model, '000000000000000000000A')).toBe(1);
      expect(resolveGlobalIds(model, ['000000000000000000000Z', '000000000000000000000A'])).toEqual(
        new Map([
          ['000000000000000000000A', [1, 2]],
          ['000000000000000000000Z', [3]],
        ]),
      );
      const modelDiffTool = diffTools.find((t) => t.name === 'model_diff')!;
      const diffRes = await modelDiffTool.handler(
        { a: 'm', b: 'empty', by_entity: true, by_content: false },
        makeCtx([model, empty]),
      );
      expect((diffRes.structuredContent as { entityDiff: { removed: string[] } }).entityDiff.removed).toEqual([
        '000000000000000000000A',
        '000000000000000000000Z',
      ]);
    } finally {
      model.backend.dispose();
      empty.backend.dispose();
    }
  });

  it('matches the reference scan over seeded generated models combining repeated ids, unusual quotes, duplicates, deletes, creates, and transient nulls', async () => {
    const modelDiffTool = diffTools.find((t) => t.name === 'model_diff')!;
    const empty = makeModelFromStore(createSyntheticDataStore({ schemaVersion: 'IFC4', fileSize: 0, entities: [] }), 'empty');
    const makeRng = (seed: number) => () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const guids = [
      '000000000000000000000A',
      '000000000000000000000B',
      '000000000000000000000C',
      "O''Brien\\X2\\00FC\\X0\\",
      '',
    ];
    try {
      for (let seed = 1; seed <= 25; seed++) {
        const next = makeRng(seed * 9973);
        const lines: string[] = [];
        const usedIds: number[] = [];
        const count = 8 + Math.floor(next() * 10);
        for (let i = 0; i < count; i++) {
          const reuseId = usedIds.length > 0 && next() < 0.25;
          const id = reuseId ? usedIds[Math.floor(next() * usedIds.length)] : i + 1;
          usedIds.push(id);
          const g = guids[Math.floor(next() * guids.length)];
          const shape = next();
          if (shape < 0.16) {
            lines.push(`#${id}=IFCMATERIAL('${g || 'mat'}',$,$);`);
          } else if (shape < 0.36) {
            lines.push(`#${id}=IFCWALL(${g === '' ? '$' : `'${g}'`},$,'W${i}',$,$,$,$,$,.STANDARD.);`);
          } else if (shape < 0.54) {
            lines.push(`#${id}=IFCPROPERTYSET('${g}',$,'P${i}',$,());`);
          } else if (shape < 0.68) {
            lines.push(`#${id}=IFCPROPERTYSET(/* c */ '${g}',$,'C${i}',$,());`);
          } else if (shape < 0.8) {
            lines.push(`#${id}=IFCPROPERTYSET('${g}',x'${','.repeat(next() < 0.5 ? 3 : 257)}');`);
          } else if (shape < 0.9) {
            lines.push(`#${id}=IFCVENDORWIDGET('${g}',$,'V${i}');`);
          } else {
            lines.push(`#${id}=IFCCARTESIANPOINT((${i}.,0.,0.));`);
          }
        }
        const model = await loadIfcModelFromBytes(makeStep(lines.join('\n')), `gen-${seed}.ifc`, `g${seed}`);
        try {
          const queries = [...guids, "O'Brienü", 'mat', 'missing'];
          const origGetEntity = model.store.getEntity.bind(model.store);
          const transientId = usedIds[Math.floor(next() * usedIds.length)];
          let failedOnce = false;
          if (seed % 3 === 0) {
            vi.spyOn(model.store, 'getEntity').mockImplementation((id: number) => {
              if (id === transientId && !failedOnce) {
                failedOnce = true;
                return null;
              }
              return origGetEntity(id);
            });
            // Warm while transient null is active, then verify recovered parity below.
            findByGlobalId(model, queries[0]);
          }
          assertDifferentialParity(model, queries);

          model.backend.ensureEditor();
          const view = model.backend.getMutationView()!;
          for (let step = 0; step < 3; step++) {
            const op = next();
            if (op < 0.45) {
              view.deleteEntity(usedIds[Math.floor(next() * usedIds.length)]);
            } else if (op < 0.75) {
              model.backend.store.addEntity(model.id, {
                type: 'IfcWall',
                attributes: [`'${guids[Math.floor(next() * 3)]}'`, null, `'Created${step}'`],
              });
            } else {
              view.setEntityType(usedIds[Math.floor(next() * usedIds.length)], 'IfcSlab');
            }
            assertDifferentialParity(model, queries);
            const diffRes = await modelDiffTool.handler(
              { a: model.id, b: 'empty', by_entity: true, by_content: false },
              makeCtx([model, empty]),
            );
            const removed = (diffRes.structuredContent as { entityDiff: { removed: string[] } }).entityDiff.removed;
            expect(removed).toEqual([...referenceCollectGlobalIds(model)]);
          }
        } finally {
          model.backend.dispose();
        }
      }
    } finally {
      empty.backend.dispose();
    }
  }, 30_000);
});
