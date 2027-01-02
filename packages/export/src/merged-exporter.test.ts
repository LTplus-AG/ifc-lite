/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect, vi } from 'vitest';
import { MergedExporter, type MergeModelInput } from './merged-exporter.js';
import { asSourceBytes, type IfcDataStore, type IfcSourceBytes } from '@ifc-lite/parser';
import { MutablePropertyView as LiveMutablePropertyView } from '@ifc-lite/mutations';

type MockEntityRef = { expressId: number; type: string; byteOffset: number; byteLength: number; lineNumber: number };

/**
 * `IfcDataStore.entityIndex.byId` is the read-only `EntityByIdIndex` surface
 * (satisfied by both a plain `Map` and the memory-optimised
 * `CompactEntityIndex`), so it has no `set`. These fixtures build a real
 * `Map` and a few of them splice extra entities in after the store is
 * assembled, so the concrete `Map` type is kept on the fixture. Every
 * `MockDataStore` is still an `IfcDataStore`.
 */
type MockDataStore = Omit<IfcDataStore, 'entityIndex'> & {
  entityIndex: { byId: Map<number, MockEntityRef>; byType: Map<string, number[]> };
};
type MockMergeModelInput = Omit<MergeModelInput, 'dataStore'> & { dataStore: MockDataStore };

/**
 * Helper: build a minimal IfcDataStore from STEP entity lines.
 * Each entry is [expressId, type, stepText].
 *
 * `deferredIds` mirrors the parser's `deferPropertyAtomIndex` mode: those
 * entities live in the source buffer but are split out of `entityIndex.byId`
 * (and `byType`) into a separate `deferredEntityIndex`, exactly as the columnar
 * parser does for property atoms on huge files.
 */
function buildMockDataStore(
  entries: Array<[number, string, string]>,
  deferredIds?: Set<number>,
): MockDataStore {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const byId = new Map<number, MockEntityRef>();
  const deferred = new Map<number, MockEntityRef>();
  const byType = new Map<string, number[]>();
  let offset = 0;

  for (const [id, type, text] of entries) {
    const encoded = encoder.encode(text);
    const upper = type.toUpperCase();
    const ref: MockEntityRef = { expressId: id, type: upper, byteOffset: offset, byteLength: encoded.byteLength, lineNumber: 0 };
    if (deferredIds?.has(id)) {
      // Deferred atoms are NOT in byId or byType (matches real parser behaviour).
      deferred.set(id, ref);
    } else {
      byId.set(id, ref);
      if (!byType.has(upper)) byType.set(upper, []);
      byType.get(upper)!.push(id);
    }
    parts.push(encoded);
    offset += encoded.byteLength;
  }

  const source = new Uint8Array(offset);
  let pos = 0;
  for (const part of parts) {
    source.set(part, pos);
    pos += part.byteLength;
  }

  return {
    fileSize: offset,
    schemaVersion: 'IFC4',
    entityCount: entries.length,
    parseTime: 0,
    source: asSourceBytes(source),
    entityIndex: { byId, byType },
    ...(deferred.size > 0 ? { deferredEntityIndex: deferred } : {}),
  } as unknown as MockDataStore;
}

function buildModel(id: string, name: string, entries: Array<[number, string, string]>, deferredIds?: Set<number>): MockMergeModelInput {
  return { id, name, dataStore: buildMockDataStore(entries, deferredIds) };
}

/** Decode Uint8Array content to string for test assertions */
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/**
 * Build a valid 22-char IFC GlobalId from a short, charset-safe label.
 * The merge's GlobalId reconciliation only activates on real 22-char ids, so
 * mixed-unit / shared-GUID tests must use these (the short 'g1'/'g2' ids in the
 * legacy tests are intentionally ignored by that logic).
 */
const guid = (label: string): string => (label + '0'.repeat(22)).slice(0, 22);

/** Count `#N` references in the output that have no `#N=` definition. */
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

describe('MergedExporter', () => {
  it('exportBlobAsync produces byte-identical content to exportAsync', async () => {
    const model1 = buildModel('m1', 'Arch', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'Projekt mit Umlaut äöü',$,$,$,$,$,$);"],
      [2, 'IFCSITE', "#2=IFCSITE('g2',$,'Baustelle 現場',$,$,$,$,$,$,$);"],
      [3, 'IFCWALL', "#3=IFCWALL('g3',#1,'Wand 🧱',$,#2,$,$,$);"],
    ]);
    const model2 = buildModel('m2', 'Struct', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g4',$,'P2',$,$,$,$,$,$);"],
      [2, 'IFCBUILDING', "#2=IFCBUILDING('g5',$,'B',$,$,$,$,$,$,$);"],
      [3, 'IFCCOLUMN', "#3=IFCCOLUMN('g6',#1,'C',$,#2,$,$,$);"],
    ]);
    const options = { schema: 'IFC4' as const, projectStrategy: 'keep-first' as const };

    // The two paths differ only in how they assemble already-rendered bytes, so
    // their output must be byte-identical. The STEP header embeds a wall-clock
    // FILE_NAME timestamp (generateHeader -> new Date()), captured independently
    // by each call; without pinning the clock, the two sequential exports flake
    // whenever they straddle a second boundary. Freeze *only* Date (real timers
    // stay live so the exporter's event-loop yielding still runs).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    try {
      const bytesResult = await new MergedExporter([model1, model2]).exportAsync(options);
      const blobResult = await new MergedExporter([model1, model2]).exportBlobAsync(options);

      const blobBytes = new Uint8Array(await blobResult.content.arrayBuffer());
      expect(blobBytes).toEqual(bytesResult.content);
      expect(blobResult.content.size).toBe(bytesResult.content.byteLength);
      // Stats parity: the Blob path reports the same size and counts.
      expect(blobResult.stats.fileSize).toBe(bytesResult.stats.fileSize);
      expect(blobResult.stats.totalEntityCount).toBe(bytesResult.stats.totalEntityCount);
      expect(blobResult.stats.modelCount).toBe(bytesResult.stats.modelCount);
    } finally {
      vi.useRealTimers();
    }
  });

  it('should export a single model unchanged', () => {
    const model = buildModel('m1', 'Model1', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'Project',$,$,$,$,$,$);"],
      [2, 'IFCSITE', "#2=IFCSITE('g2',$,'Site',$,$,$,$,$,$,$);"],
      [3, 'IFCWALL', "#3=IFCWALL('g3',#1,'Wall',$,$,$,$,$);"],
    ]);

    const exporter = new MergedExporter([model]);
    const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first' });
    const content = decode(result.content);

    expect(content).toContain('DATA;');
    expect(content).toContain('END-ISO-10303-21;');
    expect(content).toContain("#1=IFCPROJECT('g1'");
    expect(content).toContain("#3=IFCWALL('g3'");
    expect(result.stats.modelCount).toBe(1);
    expect(result.stats.totalEntityCount).toBe(3);
  });

  it('should remap IDs for second model to avoid collisions', () => {
    const model1 = buildModel('m1', 'Arch', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
      [2, 'IFCSITE', "#2=IFCSITE('g2',$,'S',$,$,$,$,$,$,$);"],
      [3, 'IFCWALL', "#3=IFCWALL('g3',#1,'W',$,#2,$,$,$);"],
    ]);

    const model2 = buildModel('m2', 'Struct', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g4',$,'P2',$,$,$,$,$,$);"],
      [2, 'IFCBUILDING', "#2=IFCBUILDING('g5',$,'B',$,$,$,$,$,$,$);"],
      [3, 'IFCCOLUMN', "#3=IFCCOLUMN('g6',#1,'C',$,#2,$,$,$);"],
    ]);

    const exporter = new MergedExporter([model1, model2]);
    const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first' });

    // First model entities should have original IDs (offset 0)
    expect(decode(result.content)).toContain("#1=IFCPROJECT('g1'");
    expect(decode(result.content)).toContain("#3=IFCWALL('g3'");

    // Second model entities should have remapped IDs (offset = maxId of model1 = 3)
    // So #1→#4, #2→#5, #3→#6
    // But IfcProject from model2 should be SKIPPED (entity not emitted)
    expect(decode(result.content)).not.toContain("#4=IFCPROJECT");

    // Building and Column should be remapped: #2→#5, #3→#6
    expect(decode(result.content)).toContain('#5=IFCBUILDING');
    expect(decode(result.content)).toContain('#6=IFCCOLUMN');

    // Column originally referenced #1 (project). After merge, that reference
    // should be remapped to #1 (first model's project), NOT #4 (offset)
    expect(decode(result.content)).toMatch(/#6=IFCCOLUMN\('g6',#1/);

    expect(result.stats.modelCount).toBe(2);
  });

  it('should handle visibility filtering per model in merged export', () => {
    const model1 = buildModel('m1', 'Arch', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
      [2, 'IFCWALL', "#2=IFCWALL('g2',$,'W1',$,$,$,$,$);"],
      [3, 'IFCDOOR', "#3=IFCDOOR('g3',$,'D1',$,$,$,$,$);"],
    ]);

    const exporter = new MergedExporter([model1]);
    const result = exporter.export({
      schema: 'IFC4',
      projectStrategy: 'keep-first',
      visibleOnly: true,
      hiddenEntityIdsByModel: new Map([['m1', new Set([3])]]), // Hide door
    });

    expect(decode(result.content)).toContain("#1=IFCPROJECT"); // infrastructure always included
    expect(decode(result.content)).toContain("#2=IFCWALL");    // visible wall
    expect(decode(result.content)).not.toContain("#3=IFCDOOR"); // hidden door
  });

  // #2548: `MergedExporter`'s `visibleOnly` shares `getVisibleEntityIds` /
  // `collectReferencedEntityIds` with `StepExporter` — the same closure-walk
  // fix that stops a hidden PRODUCT's pset from riding along on the
  // relationship that named it applies here too, with no merged-export-
  // specific code required.
  it('does not ship a hidden door’s property set in a merged export', () => {
    const model1 = buildModel('m1', 'Arch', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
      [3, 'IFCDOOR', "#3=IFCDOOR('g3',$,'D1',$,$,$,$,$);"],
      [10, 'IFCPROPERTYSET', "#10=IFCPROPERTYSET('g10',$,'Pset_Custom',$,(#11));"],
      [11, 'IFCPROPERTYSINGLEVALUE', "#11=IFCPROPERTYSINGLEVALUE('Cost',$,IFCTEXT('CONFIDENTIAL'),$);"],
      [22, 'IFCRELDEFINESBYPROPERTIES', "#22=IFCRELDEFINESBYPROPERTIES('g22',$,$,$,(#3),#10);"],
    ]);

    const exporter = new MergedExporter([model1]);
    const result = exporter.export({
      schema: 'IFC4',
      projectStrategy: 'keep-first',
      visibleOnly: true,
      hiddenEntityIdsByModel: new Map([['m1', new Set([3])]]), // Hide door
    });

    const content = decode(result.content);
    expect(content).not.toContain('IFCDOOR');
    expect(content).not.toContain('CONFIDENTIAL');
    expect(content).not.toContain('IFCPROPERTYSET');
    // The pset being gone is necessary but not sufficient: `MergedExporter`
    // must also narrow the RELATIONSHIP's own output line (`#22`'s
    // RelatedObjects list named only the hidden door), or #22 survives
    // verbatim, naming a `#3` that no longer has a defining line — the
    // relationship's own `#N=` narrows away, but its `#N` OUTPUT still names
    // the pset via `#10` if that half is left unfiltered. Measured before
    // this assertion existed: dropping the pset from the closure alone (the
    // #2548 fix, with no #2398-shaped filtering applied to `MergedExporter`'s
    // own relationship line) trades a privacy leak for a dangling reference
    // with no error — structurally invalid IFC, silently emitted.
    expect(findDanglingRefs(content)).toEqual([]);
  });

  // The georef rescue (#3696, `georef-closure.ts`) has two call sites:
  // `step-collection.ts` (pinned by `step-exporter.test.ts`'s own
  // "retains IFCMAPCONVERSION..." test) and this file's
  // `buildVisibleOnlyClosure`, which had no equivalent pin. Same shape as
  // the hidden-door pset test above: `IfcMapConversion.SourceCRS` points AT
  // the `IFCGEOMETRICREPRESENTATIONCONTEXT` it converts and nothing points
  // the other way, so the ordinary forward closure a visibleOnly merged
  // export walks never reaches it on its own.
  it('retains IFCMAPCONVERSION and IFCPROJECTEDCRS in a visibleOnly merged export', () => {
    const model1 = buildModel('m1', 'Arch', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,(#4),$);"],
      [2, 'IFCWALL', "#2=IFCWALL('g2',$,'Wall',$,$,$,$,$);"],
      [3, 'IFCWALL', "#3=IFCWALL('g3',$,'HiddenWall',$,$,$,$,$);"],
      [4, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,$,$);"],
      [5, 'IFCMAPCONVERSION', '#5=IFCMAPCONVERSION(#4,#6,160000.,450000.,0.,$,$,$);'],
      [6, 'IFCPROJECTEDCRS', "#6=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);"],
    ]);

    const exporter = new MergedExporter([model1]);
    const result = exporter.export({
      schema: 'IFC4',
      projectStrategy: 'keep-first',
      visibleOnly: true,
      hiddenEntityIdsByModel: new Map([['m1', new Set([3])]]), // Hide wall #3
    });

    const content = decode(result.content);
    expect(content).toContain('IFCMAPCONVERSION');
    expect(content).toContain('IFCPROJECTEDCRS');
    expect(content).not.toContain('HiddenWall');
    expect(findDanglingRefs(content)).toEqual([]);
  });

  // Same shape as `step-exporter.test.ts`'s "does not leak a hidden
  // product's geometry through a layer assignment it shares with a visible
  // one" — `MergedExporter.computeIncludedEntityIds` has its OWN
  // `collectStyleEntities` call site (`style-closure.ts`), and `renderEntity`
  // has its OWN dangling-ref line filter, both independent of
  // `StepExporter`'s. A shared `IFCPRESENTATIONLAYERASSIGNMENT` naming a
  // visible and a hidden wall's shape representations must not resurrect the
  // hidden wall's geometry, nor ship a dangling `#N` on the assignment's own
  // line, through this path either.
  it('does not leak a hidden product’s geometry through a shared layer assignment in a merged export', () => {
    const model1 = buildModel('m1', 'Arch', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
      [2, 'IFCWALL', "#2=IFCWALL('g2',$,'VisibleWall',$,$,$,$,#10);"],
      [3, 'IFCWALL', "#3=IFCWALL('g3',$,'HiddenWall',$,$,$,$,#99);"],
      [10, 'IFCSHAPEREPRESENTATION', "#10=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#11));"],
      [11, 'IFCEXTRUDEDAREASOLID', '#11=IFCEXTRUDEDAREASOLID($,$,$,3.);'],
      [99, 'IFCSHAPEREPRESENTATION', "#99=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#98));"],
      [98, 'IFCEXTRUDEDAREASOLID', '#98=IFCEXTRUDEDAREASOLID($,$,$,3.);'],
      [20, 'IFCPRESENTATIONLAYERASSIGNMENT', "#20=IFCPRESENTATIONLAYERASSIGNMENT('Layer_Walls',$,(#10,#99),$);"],
    ]);

    const exporter = new MergedExporter([model1]);
    const result = exporter.export({
      schema: 'IFC4',
      projectStrategy: 'keep-first',
      visibleOnly: true,
      hiddenEntityIdsByModel: new Map([['m1', new Set([3])]]), // Hide wall #3
    });

    const content = decode(result.content);
    expect(content).not.toContain('HiddenWall');
    expect(content).toContain('IFCPRESENTATIONLAYERASSIGNMENT');
    expect(content).toContain('#10=IFCSHAPEREPRESENTATION');
    expect(content).toContain('#11=IFCEXTRUDEDAREASOLID');
    expect(content).not.toContain('#99=IFCSHAPEREPRESENTATION');
    expect(content).not.toContain('#98=IFCEXTRUDEDAREASOLID');
    const layerLine = content.split('\n').find((line) => line.includes('IFCPRESENTATIONLAYERASSIGNMENT'));
    expect(layerLine).not.toContain('#99');
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('should unify single site and remap spatial chain', () => {
    // Model1: Project#1 → Site#2 (via RelAgg#3)
    const model1 = buildModel('m1', 'Arch', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
      [2, 'IFCSITE', "#2=IFCSITE('g2',$,'S',$,$,$,$,$,$,$);"],
      [3, 'IFCRELAGGREGATES', "#3=IFCRELAGGREGATES('r1',$,$,$,#1,(#2));"],
    ]);

    // Model2: Project#1 → Site#2 → Building#3
    const model2 = buildModel('m2', 'Struct', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g3',$,'P2',$,$,$,$,$,$);"],
      [2, 'IFCSITE', "#2=IFCSITE('g4',$,'S2',$,$,$,$,$,$,$);"],
      [3, 'IFCBUILDING', "#3=IFCBUILDING('g5',$,'B',$,$,$,$,$,$,$);"],
      [4, 'IFCRELAGGREGATES', "#4=IFCRELAGGREGATES('r2',$,$,$,#1,(#2));"],
      [5, 'IFCRELAGGREGATES', "#5=IFCRELAGGREGATES('r3',$,$,$,#2,(#3));"],
    ]);

    const exporter = new MergedExporter([model1, model2]);
    const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first' });

    // Project and Site from model2 should be unified (single instance each)
    expect(decode(result.content)).not.toContain("IFCPROJECT('g3'");
    expect(decode(result.content)).not.toContain("IFCSITE('g4'");

    // Model2's RelAgg Project→Site: fully redundant (both project and site
    // remapped to model1's) — should be SKIPPED to avoid duplicate tree nodes
    expect(decode(result.content)).not.toContain("IFCRELAGGREGATES('r2'");

    // Model2's RelAgg Site→Building: NOT redundant (building is new, not remapped)
    // site→#2 (unified), building→#6 (offset). Entity #5+offset(3)=#8
    expect(decode(result.content)).toMatch(/#8=IFCRELAGGREGATES\('r3',\$,\$,\$,#2,\(#6\)\)/);

    // Model2's building is kept (no building in model1 to match)
    expect(decode(result.content)).toContain("#6=IFCBUILDING('g5'");
  });

  it('does not duplicate a matched storey when its RelAggregates is only partially redundant', () => {
    // Model1: Building#2 aggregates [Storey#3 'GF'] via RelAgg#4.
    const model1 = buildModel('m1', 'Arch', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
      [2, 'IFCBUILDING', "#2=IFCBUILDING('g2',$,'B',$,$,$,$,$,$,$);"],
      [3, 'IFCBUILDINGSTOREY', "#3=IFCBUILDINGSTOREY('g3',$,'GF',$,$,$,$,$,.ELEMENT.,0.);"],
      [4, 'IFCRELAGGREGATES', "#4=IFCRELAGGREGATES('r1',$,$,$,#2,(#3));"],
    ]);

    // Model2: same-named Building#2 (unified) aggregates [Storey#3 'GF' (matches
    // model1's), Storey#4 'Roof' (no match)] via RelAgg#5. The building and the
    // 'GF' storey both unify with model1's; 'Roof' does not, so the rel is only
    // PARTIALLY redundant: kept for 'Roof', with the already-parented 'GF' stripped.
    const model2 = buildModel('m2', 'Struct', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g4',$,'P2',$,$,$,$,$,$);"],
      [2, 'IFCBUILDING', "#2=IFCBUILDING('g5',$,'B',$,$,$,$,$,$,$);"],
      [3, 'IFCBUILDINGSTOREY', "#3=IFCBUILDINGSTOREY('g6',$,'GF',$,$,$,$,$,.ELEMENT.,0.);"],
      [4, 'IFCBUILDINGSTOREY', "#4=IFCBUILDINGSTOREY('g7',$,'Roof',$,$,$,$,$,.ELEMENT.,3000.);"],
      [5, 'IFCRELAGGREGATES', "#5=IFCRELAGGREGATES('r2',$,$,$,#2,(#3,#4));"],
    ]);

    const exporter = new MergedExporter([model1, model2]);
    const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first' });
    const content = decode(result.content);

    // The 'GF' storey (model1's #3) must be a RelatedObject of the Building
    // exactly once — model1's own RelAgg#4 already lists it. Model2's kept
    // RelAgg#5 must not re-list the SAME already-unified storey again; only its
    // genuinely new 'Roof' storey should survive in it.
    // Regex literals below deliberately avoid any `(`/`)` character — even
    // escaped ones inside a character class — because scripts/lib/vitest-timeout-audit.mjs's
    // lexical paren-depth tracker treats a `/regex/` literal's contents as
    // ordinary source text, not an opaque token; a literal paren inside one
    // desyncs its depth count for every call site after it in the file.
    const buildingAggLines = content
      .split('\n')
      .filter(line => /^#\d+=IFCRELAGGREGATES/.test(line) && line.includes(',#2,('));
    const storey3Mentions = buildingAggLines.filter(line =>
      line.includes('(#3)') || line.includes('(#3,') || line.includes(',#3)'));
    expect(storey3Mentions.length).toBe(1);

    // Model2's Roof storey survives: #4 offset by model1's maxId(4) → #8.
    expect(content).toContain("IFCBUILDINGSTOREY('g7'");
    // Model2's kept RelAgg#5 (id #9, offset 4) now lists only the new Roof
    // storey (#8) — the unified GF storey (#2/local #3) has been stripped.
    expect(content).toContain("#9=IFCRELAGGREGATES('r2',$,$,$,#2,(#8))");

    // No reference was left dangling by the RelatedObjects rewrite.
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('keeps a unified member when the primary model does not declare its aggregation edge', () => {
    // The endpoint entities can match without the primary containing the
    // corresponding relationship. In that case Model2's relationship is the
    // only surviving parentage statement and must not be stripped or skipped.
    const model1 = buildModel('m1', 'Arch', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
      [2, 'IFCBUILDING', "#2=IFCBUILDING('g2',$,'B',$,$,$,$,$,$,$);"],
      [3, 'IFCBUILDINGSTOREY', "#3=IFCBUILDINGSTOREY('g3',$,'GF',$,$,$,$,$,.ELEMENT.,0.);"],
    ]);
    const model2 = buildModel('m2', 'Struct', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g4',$,'P2',$,$,$,$,$,$);"],
      [2, 'IFCBUILDING', "#2=IFCBUILDING('g5',$,'B',$,$,$,$,$,$,$);"],
      [3, 'IFCBUILDINGSTOREY', "#3=IFCBUILDINGSTOREY('g6',$,'GF',$,$,$,$,$,.ELEMENT.,0.);"],
      [4, 'IFCBUILDINGSTOREY', "#4=IFCBUILDINGSTOREY('g7',$,'Roof',$,$,$,$,$,.ELEMENT.,3000.);"],
      [5, 'IFCRELAGGREGATES', "#5=IFCRELAGGREGATES('r2',$,$,$,#2,(#3,#4));"],
    ]);

    const content = decode(new MergedExporter([model1, model2]).export({ schema: 'IFC4', projectStrategy: 'keep-first' }).content);

    // Model2's relation is retained in full: #3 has no primary-model B → GF
    // edge to replace it, while #4 remains the new Roof storey.
    expect(content).toContain("#8=IFCRELAGGREGATES('r2',$,$,$,#2,(#3,#7))");
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('should unify storeys with matching names', () => {
    // Model1: maxId=4, offset=0
    const model1 = buildModel('m1', 'Arch', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
      [2, 'IFCBUILDINGSTOREY', "#2=IFCBUILDINGSTOREY('g2',$,'Ground Floor',$,$,$,$,$,.ELEMENT.,0.);"],
      [3, 'IFCBUILDINGSTOREY', "#3=IFCBUILDINGSTOREY('g3',$,'First Floor',$,$,$,$,$,.ELEMENT.,3000.);"],
      [4, 'IFCWALL', "#4=IFCWALL('g4',$,'W1',$,#2,$,$,$);"],
    ]);

    // Model2: offset=4
    const model2 = buildModel('m2', 'Struct', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g5',$,'P2',$,$,$,$,$,$);"],
      [2, 'IFCBUILDINGSTOREY', "#2=IFCBUILDINGSTOREY('g6',$,'Ground Floor',$,$,$,$,$,.ELEMENT.,0.);"],
      [3, 'IFCBUILDINGSTOREY', "#3=IFCBUILDINGSTOREY('g7',$,'First Floor',$,$,$,$,$,.ELEMENT.,3000.);"],
      [4, 'IFCCOLUMN', "#4=IFCCOLUMN('g8',$,'C1',$,#2,$,$,$);"],
      [5, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', "#5=IFCRELCONTAINEDINSPATIALSTRUCTURE('r1',$,$,$,(#4),#2);"],
    ]);

    const exporter = new MergedExporter([model1, model2]);
    const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first' });

    // Both storeys should be unified (same names)
    expect(decode(result.content)).not.toContain("IFCBUILDINGSTOREY('g6'");
    expect(decode(result.content)).not.toContain("IFCBUILDINGSTOREY('g7'");

    // Column from model2: #4→#8 (offset), references #2(storey)→#2 (unified)
    expect(decode(result.content)).toMatch(/#8=IFCCOLUMN\('g8',\$,'C1',\$,#2/);

    // RelContained: (#4→#8), #2→#2 (unified storey)
    expect(decode(result.content)).toMatch(/#9=IFCRELCONTAINEDINSPATIALSTRUCTURE\('r1',\$,\$,\$,\(#8\),#2\)/);
  });

  it('should unify storeys by elevation when names differ', () => {
    const model1 = buildModel('m1', 'Arch', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
      [2, 'IFCBUILDINGSTOREY', "#2=IFCBUILDINGSTOREY('g2',$,'EG',$,$,$,$,$,.ELEMENT.,0.);"],
      [3, 'IFCBUILDINGSTOREY', "#3=IFCBUILDINGSTOREY('g3',$,'OG1',$,$,$,$,$,.ELEMENT.,3000.);"],
    ]);

    const model2 = buildModel('m2', 'Struct', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g4',$,'P2',$,$,$,$,$,$);"],
      [2, 'IFCBUILDINGSTOREY', "#2=IFCBUILDINGSTOREY('g5',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);"],
      [3, 'IFCBUILDINGSTOREY', "#3=IFCBUILDINGSTOREY('g6',$,'Level 1',$,$,$,$,$,.ELEMENT.,3000.);"],
    ]);

    const exporter = new MergedExporter([model1, model2]);
    const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first' });

    // Names differ but elevations match → storeys should be unified
    expect(decode(result.content)).not.toContain("IFCBUILDINGSTOREY('g5'");
    expect(decode(result.content)).not.toContain("IFCBUILDINGSTOREY('g6'");

    // First model's storeys are preserved
    expect(decode(result.content)).toContain("IFCBUILDINGSTOREY('g2'");
    expect(decode(result.content)).toContain("IFCBUILDINGSTOREY('g3'");
  });

  it('should keep unmatched storeys as separate entities', () => {
    // Model1: maxId=2, offset=0
    const model1 = buildModel('m1', 'Arch', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
      [2, 'IFCBUILDINGSTOREY', "#2=IFCBUILDINGSTOREY('g2',$,'Ground Floor',$,$,$,$,$,.ELEMENT.,0.);"],
    ]);

    // Model2: offset=2
    const model2 = buildModel('m2', 'Struct', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g3',$,'P2',$,$,$,$,$,$);"],
      [2, 'IFCBUILDINGSTOREY', "#2=IFCBUILDINGSTOREY('g4',$,'Ground Floor',$,$,$,$,$,.ELEMENT.,0.);"],
      [3, 'IFCBUILDINGSTOREY', "#3=IFCBUILDINGSTOREY('g5',$,'Roof',$,$,$,$,$,.ELEMENT.,9000.);"],
    ]);

    const exporter = new MergedExporter([model1, model2]);
    const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first' });

    // Ground Floor should be unified
    expect(decode(result.content)).not.toContain("IFCBUILDINGSTOREY('g4'");

    // Roof has no match in model1 → kept as new entity (#3+2=#5)
    expect(decode(result.content)).toContain("#5=IFCBUILDINGSTOREY('g5'");
  });

  it('should throw if no models provided', () => {
    expect(() => new MergedExporter([])).toThrow('at least one model');
  });

  describe('configurable spatial merge matching (mergeSites/mergeBuildings/mergeStoreys)', () => {
    it('mergeSites "single" unifies by count alone, ignoring differing names', () => {
      const model1 = buildModel('m1', 'Arch', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
        [2, 'IFCSITE', "#2=IFCSITE('g2',$,'Site A',$,$,$,$,$,$,$);"],
      ]);
      const model2 = buildModel('m2', 'Struct', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g3',$,'P2',$,$,$,$,$,$);"],
        [2, 'IFCSITE', "#2=IFCSITE('g4',$,'Site B',$,$,$,$,$,$,$);"],
      ]);

      const exporter = new MergedExporter([model1, model2]);
      const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first', mergeSites: 'single' });
      const content = decode(result.content);

      expect(content).not.toContain("IFCSITE('g4'");
      expect(content.match(/=IFCSITE\(/g)?.length).toBe(1);
    });

    it('mergeSites "by-name" keeps differing-name lone sites separate (no single fallback)', () => {
      const model1 = buildModel('m1', 'Arch', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
        [2, 'IFCSITE', "#2=IFCSITE('g2',$,'Site A',$,$,$,$,$,$,$);"],
      ]);
      const model2 = buildModel('m2', 'Struct', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g3',$,'P2',$,$,$,$,$,$);"],
        [2, 'IFCSITE', "#2=IFCSITE('g4',$,'Site B',$,$,$,$,$,$,$);"],
      ]);

      const exporter = new MergedExporter([model1, model2]);
      const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first', mergeSites: 'by-name' });
      const content = decode(result.content);

      // Differing names, no single-instance fallback → both kept
      expect(content).toContain("IFCSITE('g2'");
      expect(content).toContain("IFCSITE('g4'");
      expect(content.match(/=IFCSITE\(/g)?.length).toBe(2);
    });

    it('mergeBuildings "single" unifies by count alone, ignoring differing names', () => {
      const model1 = buildModel('m1', 'Arch', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
        [2, 'IFCBUILDING', "#2=IFCBUILDING('g2',$,'Building A',$,$,$,$,$,$,$);"],
      ]);
      const model2 = buildModel('m2', 'Struct', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g3',$,'P2',$,$,$,$,$,$);"],
        [2, 'IFCBUILDING', "#2=IFCBUILDING('g4',$,'Building B',$,$,$,$,$,$,$);"],
      ]);

      const exporter = new MergedExporter([model1, model2]);
      const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first', mergeBuildings: 'single' });
      const content = decode(result.content);

      expect(content).not.toContain("IFCBUILDING('g4'");
      expect(content.match(/=IFCBUILDING\(/g)?.length).toBe(1);
    });

    it('mergeBuildings "by-name" keeps differing-name lone buildings separate (no single fallback)', () => {
      const model1 = buildModel('m1', 'Arch', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
        [2, 'IFCBUILDING', "#2=IFCBUILDING('g2',$,'Building A',$,$,$,$,$,$,$);"],
      ]);
      const model2 = buildModel('m2', 'Struct', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g3',$,'P2',$,$,$,$,$,$);"],
        [2, 'IFCBUILDING', "#2=IFCBUILDING('g4',$,'Building B',$,$,$,$,$,$,$);"],
      ]);

      const exporter = new MergedExporter([model1, model2]);
      const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first', mergeBuildings: 'by-name' });
      const content = decode(result.content);

      expect(content).toContain("IFCBUILDING('g2'");
      expect(content).toContain("IFCBUILDING('g4'");
      expect(content.match(/=IFCBUILDING\(/g)?.length).toBe(2);
    });

    it('mergeStoreys "by-name" does not fall back to elevation', () => {
      const model1 = buildModel('m1', 'Arch', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
        [2, 'IFCBUILDINGSTOREY', "#2=IFCBUILDINGSTOREY('g2',$,'EG',$,$,$,$,$,.ELEMENT.,0.);"],
      ]);
      const model2 = buildModel('m2', 'Struct', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g3',$,'P2',$,$,$,$,$,$);"],
        // Same elevation, different name — would unify under the elevation fallback.
        [2, 'IFCBUILDINGSTOREY', "#2=IFCBUILDINGSTOREY('g4',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);"],
      ]);

      const exporter = new MergedExporter([model1, model2]);
      const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first', mergeStoreys: 'by-name' });
      const content = decode(result.content);

      // Strict by-name: no elevation fallback → kept separate
      expect(content).toContain("IFCBUILDINGSTOREY('g4'");
    });

    it('mergeStoreys "by-elevation" ignores matching names when elevation differs', () => {
      const model1 = buildModel('m1', 'Arch', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
        [2, 'IFCBUILDINGSTOREY', "#2=IFCBUILDINGSTOREY('g2',$,'Ground Floor',$,$,$,$,$,.ELEMENT.,0.);"],
      ]);
      const model2 = buildModel('m2', 'Struct', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g3',$,'P2',$,$,$,$,$,$);"],
        // Same name, very different elevation — would unify under the name match.
        [2, 'IFCBUILDINGSTOREY', "#2=IFCBUILDINGSTOREY('g4',$,'Ground Floor',$,$,$,$,$,.ELEMENT.,9000.);"],
      ]);

      const exporter = new MergedExporter([model1, model2]);
      const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first', mergeStoreys: 'by-elevation' });
      const content = decode(result.content);

      // Strict by-elevation: name is ignored, elevation is out of tolerance → kept separate
      expect(content).toContain("IFCBUILDINGSTOREY('g4'");
    });

    it('mergeStoreys "by-name-then-elevation" explicitly matches by name, then by elevation', () => {
      // Same fixtures as the two strict-mode tests above, but combined under
      // the explicit combined mode: 'Level 1'-style name match unifies the
      // first pair, and the elevation fallback unifies a differently-named pair.
      const model1 = buildModel('m1', 'Arch', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
        [2, 'IFCBUILDINGSTOREY', "#2=IFCBUILDINGSTOREY('g2',$,'Ground Floor',$,$,$,$,$,.ELEMENT.,0.);"],
        [3, 'IFCBUILDINGSTOREY', "#3=IFCBUILDINGSTOREY('g3',$,'EG',$,$,$,$,$,.ELEMENT.,3000.);"],
      ]);
      const model2 = buildModel('m2', 'Struct', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g4',$,'P2',$,$,$,$,$,$);"],
        [2, 'IFCBUILDINGSTOREY', "#2=IFCBUILDINGSTOREY('g5',$,'Ground Floor',$,$,$,$,$,.ELEMENT.,0.);"], // name match
        [3, 'IFCBUILDINGSTOREY', "#3=IFCBUILDINGSTOREY('g6',$,'Ground',$,$,$,$,$,.ELEMENT.,3000.);"], // elevation-fallback match
      ]);

      const exporter = new MergedExporter([model1, model2]);
      const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first', mergeStoreys: 'by-name-then-elevation' });
      const content = decode(result.content);

      expect(content).not.toContain("IFCBUILDINGSTOREY('g5'");
      expect(content).not.toContain("IFCBUILDINGSTOREY('g6'");
      expect(content.match(/=IFCBUILDINGSTOREY\(/g)?.length).toBe(2);
    });

    it('omitted mergeSites keeps the pre-existing combined heuristic', () => {
      // Storey/building default-heuristic coverage lives in the top-level
      // 'should unify storeys with matching names' / 'by elevation' tests
      // above, which already call export() with no mergeStoreys override.
      const model1 = buildModel('m1', 'Arch', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
        [2, 'IFCSITE', "#2=IFCSITE('g2',$,'Site A',$,$,$,$,$,$,$);"],
      ]);
      const model2 = buildModel('m2', 'Struct', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g3',$,'P2',$,$,$,$,$,$);"],
        [2, 'IFCSITE', "#2=IFCSITE('g4',$,'Site B',$,$,$,$,$,$,$);"],
      ]);

      const exporter = new MergedExporter([model1, model2]);
      const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first' });
      const content = decode(result.content);

      expect(content).not.toContain("IFCSITE('g4'");
      expect(content.match(/=IFCSITE\(/g)?.length).toBe(1);
    });

    it('does not drop a secondary model\'s second site when both name-match the same first-model target', () => {
      // Regression guard: without matchedFirstSites, both of model2's
      // identically-named sites would resolve to model1's single site,
      // silently dropping the second site's spatial sub-tree.
      const model1 = buildModel('m1', 'Arch', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
        [2, 'IFCSITE', "#2=IFCSITE('g2',$,'Site',$,$,$,$,$,$,$);"],
      ]);
      const model2 = buildModel('m2', 'Struct', [
        [1, 'IFCPROJECT', "#1=IFCPROJECT('g3',$,'P2',$,$,$,$,$,$);"],
        [2, 'IFCSITE', "#2=IFCSITE('g4',$,'Site',$,$,$,$,$,$,$);"],
        [3, 'IFCSITE', "#3=IFCSITE('g5',$,'Site',$,$,$,$,$,$,$);"],
      ]);

      const exporter = new MergedExporter([model1, model2]);
      const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first', mergeSites: 'by-name' });
      const content = decode(result.content);

      // First 'Site' claims model1's target and is dropped; the second is
      // kept as its own root instead of also being silently swallowed.
      expect(content).not.toContain("IFCSITE('g4'");
      expect(content).toContain("IFCSITE('g5'");
      expect(content.match(/=IFCSITE\(/g)?.length).toBe(2);
    });
  });

  // Regression: github.com/LTplus-AG/ifc-lite/issues/1110
  // When the parser defers property atoms out of byId (deferPropertyAtomIndex
  // on huge files), the merge must still emit them — otherwise the kept
  // IfcPropertySet/IfcElementQuantity containers reference dropped entities and
  // the output is full of dangling #-refs that strict viewers reject.
  it('should emit deferred property atoms (no dangling refs)', () => {
    // #5 (single value) and #6 (quantity) live in deferredEntityIndex, but are
    // referenced by the pset #3 and element-quantity #4 which stay in byId.
    const entries: Array<[number, string, string]> = [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
      [2, 'IFCWALL', "#2=IFCWALL('g2',$,'W',$,$,$,$,$);"],
      [3, 'IFCPROPERTYSET', "#3=IFCPROPERTYSET('g3',$,'Pset_Wall',$,(#5));"],
      [4, 'IFCELEMENTQUANTITY', "#4=IFCELEMENTQUANTITY('g4',$,'Qto',$,$,(#6));"],
      [5, 'IFCPROPERTYSINGLEVALUE', "#5=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);"],
      [6, 'IFCQUANTITYLENGTH', "#6=IFCQUANTITYLENGTH('Length',$,$,2500.,$);"],
      [7, 'IFCRELDEFINESBYPROPERTIES', "#7=IFCRELDEFINESBYPROPERTIES('g7',$,$,$,(#2),#3);"],
    ];
    const deferred = new Set([5, 6]);

    const model1 = buildModel('m1', 'Arch', entries, deferred);
    const model2 = buildModel('m2', 'Struct', entries, deferred);

    const exporter = new MergedExporter([model1, model2]);
    const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first' });
    const content = decode(result.content);

    // The deferred atoms must be present in the output for both models.
    expect(content).toContain("IFCPROPERTYSINGLEVALUE('IsExternal'");
    expect(content).toContain("IFCQUANTITYLENGTH('Length'");
    // Two models → the single-value atom is emitted twice (once per model).
    expect(content.match(/IFCPROPERTYSINGLEVALUE\('IsExternal'/g)?.length).toBe(2);

    // No dangling references anywhere in the merged file.
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('should emit deferred property atoms via exportAsync too', async () => {
    const entries: Array<[number, string, string]> = [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
      [2, 'IFCWALL', "#2=IFCWALL('g2',$,'W',$,$,$,$,$);"],
      [3, 'IFCPROPERTYSET', "#3=IFCPROPERTYSET('g3',$,'Pset_Wall',$,(#4));"],
      [4, 'IFCPROPERTYSINGLEVALUE', "#4=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);"],
      [5, 'IFCRELDEFINESBYPROPERTIES', "#5=IFCRELDEFINESBYPROPERTIES('g5',$,$,$,(#2),#3);"],
    ];
    const deferred = new Set([4]);

    const exporter = new MergedExporter([
      buildModel('m1', 'Arch', entries, deferred),
      buildModel('m2', 'Struct', entries, deferred),
    ]);
    const result = await exporter.exportAsync({ schema: 'IFC4', projectStrategy: 'keep-first' });
    const content = decode(result.content);

    expect(content.match(/IFCPROPERTYSINGLEVALUE\('IsExternal'/g)?.length).toBe(2);
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('should not collide remapped ids with a deferred atom at the max express id', () => {
    // Model1's highest id (10) is a DEFERRED atom — the second model's offset
    // must clear it, or model2's entities overwrite model1's deferred atom.
    const model1 = buildModel('m1', 'Arch', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g1',$,'P',$,$,$,$,$,$);"],
      [2, 'IFCWALL', "#2=IFCWALL('g2',$,'W',$,$,$,$,$);"],
      [3, 'IFCPROPERTYSET', "#3=IFCPROPERTYSET('g3',$,'Pset',$,(#10));"],
      [10, 'IFCPROPERTYSINGLEVALUE', "#10=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);"],
    ], new Set([10]));
    const model2 = buildModel('m2', 'Struct', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g4',$,'P2',$,$,$,$,$,$);"],
      [2, 'IFCCOLUMN', "#2=IFCCOLUMN('g5',$,'C',$,$,$,$,$);"],
    ]);

    const exporter = new MergedExporter([model1, model2]);
    const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first' });
    const content = decode(result.content);

    // Model1's deferred atom keeps id #10; model2's column must land beyond it.
    expect(content).toContain("#10=IFCPROPERTYSINGLEVALUE('A'");
    expect(content).toContain("#12=IFCCOLUMN('g5'"); // offset = maxId(10) → #2 → #12
    expect(findDanglingRefs(content)).toEqual([]);
  });

  it('should produce valid STEP structure', () => {
    const model = buildModel('m1', 'Test', [
      [1, 'IFCPROJECT', "#1=IFCPROJECT('g',$,'P',$,$,$,$,$,$);"],
    ]);

    const exporter = new MergedExporter([model]);
    const result = exporter.export({ schema: 'IFC4', projectStrategy: 'keep-first' });

    // Valid STEP file structure
    expect(decode(result.content)).toContain('ISO-10303-21;');
    expect(decode(result.content)).toContain('HEADER;');
    expect(decode(result.content)).toContain('DATA;');
    expect(decode(result.content)).toContain('ENDSEC;');
    expect(decode(result.content)).toContain('END-ISO-10303-21;');
  });

  // Regression: github.com/LTplus-AG/ifc-lite/issues/1332
  // A model whose length unit differs from the first model's must NOT be folded
  // into the first project's unit (which silently rescales its coordinates).
  // Instead it is federated: it keeps its own IfcProject, IfcUnitAssignment and
  // representation context, and its raw coordinates are copied verbatim.
  describe('unit-aware federation (#1332)', () => {
    // model1 = feet (lengthUnitScale 0.3048); model2 = metres (1.0). maxId(m1)=9.
    const electrical = (): MergeModelInput => {
      const m = buildModel('elec', 'Electrical', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('elecProj')}',$,'Elec',$,$,$,$,(#3),#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#9));'],
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#8,$);"],
        [4, 'IFCSITE', `#4=IFCSITE('${guid('elecSite')}',$,'Site',$,$,$,$,$,$,$);`],
        [5, 'IFCWALL', `#5=IFCWALL('${guid('elecWall')}',$,'W',$,$,#6,$,$);`],
        [6, 'IFCCARTESIANPOINT', '#6=IFCCARTESIANPOINT((100.,200.,300.));'],
        [7, 'IFCRELAGGREGATES', `#7=IFCRELAGGREGATES('${guid('elecAgg')}',$,$,$,#1,(#4));`],
        [8, 'IFCCARTESIANPOINT', '#8=IFCCARTESIANPOINT((0.,0.,0.));'],
        [9, 'IFCSIUNIT', '#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.FOOT.);'],
      ]);
      m.lengthUnitScale = 0.3048;
      return m;
    };
    const architecture = (): MergeModelInput => {
      const m = buildModel('arch', 'Architecture', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('archProj')}',$,'Arch',$,$,$,$,(#3),#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#9));'],
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#8,$);"],
        [4, 'IFCSITE', `#4=IFCSITE('${guid('archSite')}',$,'Site',$,$,$,$,$,$,$);`],
        [5, 'IFCCOLUMN', `#5=IFCCOLUMN('${guid('archCol')}',$,'C',$,$,#6,$,$);`],
        [6, 'IFCCARTESIANPOINT', '#6=IFCCARTESIANPOINT((1.5,2.5,3.5));'],
        [7, 'IFCRELAGGREGATES', `#7=IFCRELAGGREGATES('${guid('archAgg')}',$,$,$,#1,(#4));`],
        [8, 'IFCCARTESIANPOINT', '#8=IFCCARTESIANPOINT((0.,0.,0.));'],
        [9, 'IFCSIUNIT', '#9=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      ]);
      m.lengthUnitScale = 1.0;
      return m;
    };

    it('keeps the divergent-unit model as its own project + units (no remap, no dedup)', () => {
      const result = new MergedExporter([electrical(), architecture()]).export({ schema: 'IFC4' });
      const content = decode(result.content);

      // First (feet) model unchanged.
      expect(content).toContain(`#1=IFCPROJECT('${guid('elecProj')}'`);

      // Second (metre) model federated: its project is KEPT (offset 9 → #10),
      // NOT skipped and NOT remapped onto the first project.
      expect(content).toContain(`#10=IFCPROJECT('${guid('archProj')}'`);
      // Its own unit assignment and context survive (not deduplicated).
      expect(content).toContain('#11=IFCUNITASSIGNMENT');
      expect(content).toContain('#12=IFCGEOMETRICREPRESENTATIONCONTEXT');
      // Output is a federation: exactly two IfcProject roots.
      expect(content.match(/=IFCPROJECT\(/g)?.length).toBe(2);

      // The metre aggregate points at the metre project (#10) and site (#13) —
      // proof it was NOT reparented onto the feet project (#1).
      expect(content).toMatch(
        new RegExp(`#16=IFCRELAGGREGATES\\('${guid('archAgg')}',\\$,\\$,\\$,#10,\\(#13\\)\\)`),
      );

      // Coordinates copied verbatim — not rescaled into the foot unit.
      expect(content).toContain('(1.5,2.5,3.5)');
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it('re-stamps shared GlobalIds across a unit boundary (no duplicate GUID errors)', () => {
      // Both disciplines reuse the same Site GlobalId (the Duplex case).
      const elec = buildModel('elec', 'Electrical', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('m1Proj')}',$,'Elec',$,$,$,$,$,#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#4));'],
        [3, 'IFCSITE', `#3=IFCSITE('${guid('sharedSite')}',$,'Site',$,$,$,$,$,$,$);`],
        [4, 'IFCSIUNIT', '#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.FOOT.);'],
      ]);
      elec.lengthUnitScale = 0.3048;
      const arch = buildModel('arch', 'Architecture', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('m2Proj')}',$,'Arch',$,$,$,$,$,#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#4));'],
        [3, 'IFCSITE', `#3=IFCSITE('${guid('sharedSite')}',$,'Site',$,$,$,$,$,$,$);`],
        [4, 'IFCSIUNIT', '#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      ]);
      arch.lengthUnitScale = 1.0;

      const content = decode(new MergedExporter([elec, arch]).export({ schema: 'IFC4' }).content);

      // The shared GlobalId must appear exactly once (kept on the first site).
      expect(content.match(new RegExp(guid('sharedSite'), 'g'))?.length).toBe(1);
      // Both sites are still present (federated, not unified) — the second got a
      // fresh GlobalId so the file has no duplicate-GUID error.
      expect(content.match(/=IFCSITE\(/g)?.length).toBe(2);
      expect(content.match(/=IFCPROJECT\(/g)?.length).toBe(2);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it('unifies (not duplicates) shared GlobalIds when models share a unit', () => {
      // Same unit (both metres) + a shared wall GlobalId → genuinely the same
      // entity, so it is unified to one instance and references are remapped.
      const m1 = buildModel('m1', 'Arch', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('m1Proj')}',$,'Arch',$,$,$,$,$,$);`],
        [2, 'IFCWALL', `#2=IFCWALL('${guid('sharedWall')}',$,'W',$,$,$,$,$);`],
      ]);
      const m2 = buildModel('m2', 'Struct', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('m2Proj')}',$,'Struct',$,$,$,$,$,$);`],
        [2, 'IFCWALL', `#2=IFCWALL('${guid('sharedWall')}',$,'W',$,$,$,$,$);`],
        [3, 'IFCRELDEFINESBYPROPERTIES', `#3=IFCRELDEFINESBYPROPERTIES('${guid('m2Rel')}',$,$,$,(#2),#4);`],
        [4, 'IFCPROPERTYSET', `#4=IFCPROPERTYSET('${guid('m2Pset')}',$,'Pset',$,$);`],
      ]);

      const content = decode(new MergedExporter([m1, m2]).export({ schema: 'IFC4' }).content);

      // The shared wall is emitted once; the project is unified (single root).
      expect(content.match(new RegExp(guid('sharedWall'), 'g'))?.length).toBe(1);
      expect(content.match(/=IFCPROJECT\(/g)?.length).toBe(1);
      // m2's relationship is reparented onto the unified wall (#2), not m2's
      // skipped copy (which would have been #4 after the offset of 2).
      expect(content).toMatch(
        new RegExp(`IFCRELDEFINESBYPROPERTIES\\('${guid('m2Rel')}',\\$,\\$,\\$,\\(#2\\),#6\\)`),
      );
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it("'assume-shared' forces unification even when units differ", () => {
      const elec = buildModel('elec', 'Electrical', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('m1Proj')}',$,'Elec',$,$,$,$,$,$);`],
        [2, 'IFCSITE', `#2=IFCSITE('${guid('sharedSite')}',$,'Site',$,$,$,$,$,$,$);`],
      ]);
      elec.lengthUnitScale = 0.3048;
      const arch = buildModel('arch', 'Architecture', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('m2Proj')}',$,'Arch',$,$,$,$,$,$);`],
        [2, 'IFCSITE', `#2=IFCSITE('${guid('sharedSite')}',$,'Site',$,$,$,$,$,$,$);`],
      ]);
      arch.lengthUnitScale = 1.0;

      const content = decode(
        new MergedExporter([elec, arch]).export({ schema: 'IFC4', unitReconciliation: 'assume-shared' }).content,
      );

      // Forced single project + unified site despite the unit mismatch.
      expect(content.match(/=IFCPROJECT\(/g)?.length).toBe(1);
      expect(content.match(/=IFCSITE\(/g)?.length).toBe(1);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it('federates via exportAsync as well', async () => {
      const result = await new MergedExporter([electrical(), architecture()]).exportAsync({ schema: 'IFC4' });
      const content = decode(result.content);
      expect(content.match(/=IFCPROJECT\(/g)?.length).toBe(2);
      expect(content).toContain('(1.5,2.5,3.5)');
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it('surfaces a conformance warning when federation triggers (and none otherwise)', () => {
      const federated = new MergedExporter([electrical(), architecture()]).export({ schema: 'IFC4' });
      expect(federated.stats.federatedModelCount).toBe(1);
      expect(federated.stats.warnings.length).toBe(1);
      expect(federated.stats.warnings[0]).toMatch(/IfcSingleProjectInstance/);

      // Two same-unit models: no federation, no warning.
      const a = buildModel('a', 'A', [[1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('aProj')}',$,'A',$,$,$,$,$,$);`]]);
      const b = buildModel('b', 'B', [[1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('bProj')}',$,'B',$,$,$,$,$,$);`]]);
      const clean = new MergedExporter([a, b]).export({ schema: 'IFC4' });
      expect(clean.stats.federatedModelCount).toBe(0);
      expect(clean.stats.warnings).toEqual([]);
    });

    // Regression (review of #1332): objectified relationships must NOT be
    // dropped on a GlobalId match — same GlobalId does not imply same membership,
    // so dropping one orphans its elements from the spatial tree.
    it('keeps (re-stamps) a relationship with a shared GlobalId instead of dropping its members', () => {
      const a = buildModel('a', 'Arch', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('projA')}',$,'A',$,$,$,$,$,$);`],
        [2, 'IFCBUILDINGSTOREY', `#2=IFCBUILDINGSTOREY('${guid('sharedStorey')}',$,'L1',$,$,$,$,$,.ELEMENT.,0.);`],
        [3, 'IFCWALL', `#3=IFCWALL('${guid('wallA')}',$,'WA',$,$,$,$,$);`],
        [4, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', `#4=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('sharedRel')}',$,$,$,(#3),#2);`],
      ]);
      const b = buildModel('b', 'Struct', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('projB')}',$,'B',$,$,$,$,$,$);`],
        [2, 'IFCBUILDINGSTOREY', `#2=IFCBUILDINGSTOREY('${guid('sharedStorey')}',$,'L1',$,$,$,$,$,.ELEMENT.,0.);`],
        [3, 'IFCCOLUMN', `#3=IFCCOLUMN('${guid('colB')}',$,'CB',$,$,$,$,$);`],
        [4, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', `#4=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('sharedRel')}',$,$,$,(#3),#2);`],
      ]);

      const content = decode(new MergedExporter([a, b]).export({ schema: 'IFC4' }).content);

      // Storey is unified (one instance), but BOTH containment relationships survive.
      expect(content.match(/=IFCBUILDINGSTOREY\(/g)?.length).toBe(1);
      expect(content.match(/=IFCRELCONTAINEDINSPATIALSTRUCTURE\(/g)?.length).toBe(2);
      // B's column is kept (#3 + offset 4 = #7) and contained in the unified storey #2.
      expect(content).toContain(`#7=IFCCOLUMN('${guid('colB')}'`);
      expect(content).toMatch(/IFCRELCONTAINEDINSPATIALSTRUCTURE\([^)]*,\(#7\),#2\)/);
      // The shared relationship GlobalId survives once; B's copy was re-stamped.
      expect(content.match(new RegExp(guid('sharedRel'), 'g'))?.length).toBe(1);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    // Regression (review of #1332): a non-rooted resource entity whose Name is
    // coincidentally a 22-char GlobalId-charset string must NOT be treated as a
    // GlobalId, or its value would be unified away / its Name overwritten.
    it('does not mistake a 22-char property Name for a GlobalId', () => {
      const propName = guid('ThermalRes'); // 22 chars, valid GlobalId charset
      const a = buildModel('a', 'Arch', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('projA')}',$,'A',$,$,$,$,$,$);`],
        [2, 'IFCWALL', `#2=IFCWALL('${guid('wallA')}',$,'WA',$,$,$,$,$);`],
        [3, 'IFCPROPERTYSET', `#3=IFCPROPERTYSET('${guid('psetA')}',$,'Pset_X',$,(#4));`],
        [4, 'IFCPROPERTYSINGLEVALUE', `#4=IFCPROPERTYSINGLEVALUE('${propName}',$,IFCTEXT('aVal'),$);`],
        [5, 'IFCRELDEFINESBYPROPERTIES', `#5=IFCRELDEFINESBYPROPERTIES('${guid('relA')}',$,$,$,(#2),#3);`],
      ]);
      const b = buildModel('b', 'Struct', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('projB')}',$,'B',$,$,$,$,$,$);`],
        [2, 'IFCWALL', `#2=IFCWALL('${guid('wallB')}',$,'WB',$,$,$,$,$);`],
        [3, 'IFCPROPERTYSET', `#3=IFCPROPERTYSET('${guid('psetB')}',$,'Pset_X',$,(#4));`],
        [4, 'IFCPROPERTYSINGLEVALUE', `#4=IFCPROPERTYSINGLEVALUE('${propName}',$,IFCTEXT('bVal'),$);`],
        [5, 'IFCRELDEFINESBYPROPERTIES', `#5=IFCRELDEFINESBYPROPERTIES('${guid('relB')}',$,$,$,(#2),#3);`],
      ]);

      const content = decode(new MergedExporter([a, b]).export({ schema: 'IFC4' }).content);

      // Both property atoms survive with their own distinct values and Name intact.
      expect(content.match(/=IFCPROPERTYSINGLEVALUE\(/g)?.length).toBe(2);
      expect(content).toContain("IFCTEXT('aVal')");
      expect(content).toContain("IFCTEXT('bVal')");
      expect(content.match(new RegExp(propName, 'g'))?.length).toBe(2);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    // Regression: NON_ROOTED_STRING_TYPES is a hand-maintained denylist of
    // non-rooted types whose first attribute is a string. IfcMaterialProfileWithOffsets
    // (IfcMaterialDefinition subtype — NOT an IfcRoot) leads with an optional
    // `Name: IfcLabel` and was missing from the list, so a 22-char Name was
    // misread as a GlobalId. A GENUINE GlobalId collision between two rooted
    // IfcWall entities lives in the SAME fixture and must still be reconciled
    // (kept once) — the fix must not break that feature while closing the hole.
    it('does not mistake a 22-char material Name for a GlobalId, while still reconciling a real rooted collision', () => {
      const matName = guid('MatProfName'); // 22 chars, valid GlobalId charset, NOT a GlobalId
      const wallShared = guid('wallShared'); // genuine GlobalId shared by two ROOTED entities
      const a = buildModel('a', 'Arch', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('projA')}',$,'A',$,$,$,$,$,$);`],
        [2, 'IFCWALL', `#2=IFCWALL('${wallShared}',$,'WA',$,$,$,$,$);`],
        [3, 'IFCMATERIALPROFILEWITHOFFSETS', `#3=IFCMATERIALPROFILEWITHOFFSETS('${matName}',$,$,#1,$,$,(10.));`],
        [4, 'IFCCOLUMN', `#4=IFCCOLUMN('${guid('colA')}',$,'CA',$,$,$,$,$);`],
      ]);
      const b = buildModel('b', 'Struct', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('projB')}',$,'B',$,$,$,$,$,$);`],
        // The same wall: a repeat whose content differs is kept apart (#12648).
        [2, 'IFCWALL', `#2=IFCWALL('${wallShared}',$,'WA',$,$,$,$,$);`],
        [3, 'IFCMATERIALPROFILEWITHOFFSETS', `#3=IFCMATERIALPROFILEWITHOFFSETS('${matName}',$,$,#1,$,$,(20.,30.));`],
      ]);

      const content = decode(new MergedExporter([a, b]).export({ schema: 'IFC4' }).content);

      // Both material entities survive as distinct instances (their
      // OffsetValues differ) — the Name is coincidence, not identity.
      expect(content.match(/=IFCMATERIALPROFILEWITHOFFSETS\(/g)?.length).toBe(2);
      expect(content).toContain('(10.)');
      expect(content).toContain('(20.,30.)');
      expect(content.match(new RegExp(matName, 'g'))?.length).toBe(2);

      // The genuine rooted collision (two real IfcWall GlobalIds, same unit)
      // is still reconciled: unified to a single instance, distinct from the
      // material's surviving count (2) above so neither assertion can pass by
      // coincidence.
      expect(content.match(/=IFCWALL\(/g)?.length).toBe(1); // unified to one instance
      expect(content.match(new RegExp(wallShared, 'g'))?.length).toBe(1);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    // Regression (review of #1332): in a 3+ model merge, a unit-compatible model
    // must not be unified onto an entity emitted by a FEDERATED (different-unit)
    // model just because the GlobalId matches — that would reintroduce the
    // mis-scale transitively.
    it('does not unify a compatible model onto a federated entity sharing a GlobalId', () => {
      const sharedWall = guid('sharedWall');
      const a = buildModel('a', 'PrimaryMetre', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('projA')}',$,'A',$,$,$,$,$,$);`],
        [2, 'IFCWALL', `#2=IFCWALL('${guid('wallA')}',$,'WA',$,$,#3,$,$);`],
        [3, 'IFCCARTESIANPOINT', '#3=IFCCARTESIANPOINT((9.,9.,9.));'],
      ]);
      a.lengthUnitScale = 1.0; // primary = metres
      const b = buildModel('b', 'Feet', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('projB')}',$,'B',$,$,$,$,$,$);`],
        [2, 'IFCWALL', `#2=IFCWALL('${sharedWall}',$,'BW-feet',$,$,#3,$,$);`],
        [3, 'IFCCARTESIANPOINT', '#3=IFCCARTESIANPOINT((100.,100.,100.));'],
      ]);
      b.lengthUnitScale = 0.3048; // federated (feet)
      const c = buildModel('c', 'Metre', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('projC')}',$,'C',$,$,$,$,$,$);`],
        [2, 'IFCWALL', `#2=IFCWALL('${sharedWall}',$,'CW-metres',$,$,#3,$,$);`],
        [3, 'IFCCARTESIANPOINT', '#3=IFCCARTESIANPOINT((2.,2.,2.));'],
      ]);
      c.lengthUnitScale = 1.0; // compatible with primary

      const content = decode(new MergedExporter([a, b, c]).export({ schema: 'IFC4' }).content);

      // C's metre wall must NOT be dropped/reparented onto B's feet wall.
      expect(content).toContain("'CW-metres'");
      expect(content).toContain('(2.,2.,2.)'); // C's coordinate is preserved, not orphaned to feet space
      expect(content.match(/=IFCWALL\(/g)?.length).toBe(3); // all three walls survive
      // The shared GlobalId is kept once (on B, first emitter); C's was re-stamped.
      expect(content.match(new RegExp(sharedWall, 'g'))?.length).toBe(1);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    // Regression (CodeRabbit on PR): schema conversion can replace an
    // unsupported rooted type with an IFCPROXY carrying a freshly-minted
    // GlobalId. The emitted (not source) GlobalId must be registered, or a later
    // model with the original GlobalId would be unified onto that proxy.
    it('registers the emitted GlobalId after IFCPROXY conversion (no false unify)', () => {
      const sharedGuid = guid('sharedAlign');
      // IfcAlignmentHorizontal has no IFC2X3 representation → replaced by an
      // IFCPROXY carrying a freshly-minted GlobalId (schema-converter.ts).
      const m1 = buildModel('m1', 'A', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('p1')}',$,'A',$,$,$,$,$,$);`],
        [2, 'IFCALIGNMENTHORIZONTAL', `#2=IFCALIGNMENTHORIZONTAL('${sharedGuid}',$,'AL',$,$,$);`],
      ]);
      const m2 = buildModel('m2', 'B', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('p2')}',$,'B',$,$,$,$,$,$);`],
        [2, 'IFCALIGNMENTHORIZONTAL', `#2=IFCALIGNMENTHORIZONTAL('${sharedGuid}',$,'AL',$,$,$);`],
      ]);

      const content = decode(new MergedExporter([m1, m2]).export({ schema: 'IFC2X3' }).content);

      // Both alignments survive as proxies; m2 was not dropped onto m1's proxy.
      expect(content.match(/=IFCPROXY\(/g)?.length).toBe(2);
      // The original GlobalId was replaced by the minted proxy ids on both.
      expect(content).not.toContain(sharedGuid);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    // Regression (CodeRabbit on PR): the rooted-entity denylist must cover other
    // non-rooted resource entities that lead with a string, e.g. IfcTextLiteral.
    it('does not mistake a 22-char IfcTextLiteral Literal for a GlobalId', () => {
      const literal = guid('SomeLiteralText'); // 22-char, GlobalId charset
      const m1 = buildModel('m1', 'A', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('p1')}',$,'A',$,$,$,$,$,$);`],
        [2, 'IFCTEXTLITERAL', `#2=IFCTEXTLITERAL('${literal}',#3,.LEFT.);`],
        [3, 'IFCAXIS2PLACEMENT2D', '#3=IFCAXIS2PLACEMENT2D(#4,$);'],
        [4, 'IFCCARTESIANPOINT', '#4=IFCCARTESIANPOINT((0.,0.));'],
      ]);
      const m2 = buildModel('m2', 'B', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('p2')}',$,'B',$,$,$,$,$,$);`],
        [2, 'IFCTEXTLITERAL', `#2=IFCTEXTLITERAL('${literal}',#3,.LEFT.);`],
        [3, 'IFCAXIS2PLACEMENT2D', '#3=IFCAXIS2PLACEMENT2D(#4,$);'],
        [4, 'IFCCARTESIANPOINT', '#4=IFCCARTESIANPOINT((0.,0.));'],
      ]);

      const content = decode(new MergedExporter([m1, m2]).export({ schema: 'IFC4' }).content);

      // Both text literals survive (not unified away); the literal is untouched.
      expect(content.match(/=IFCTEXTLITERAL\(/g)?.length).toBe(2);
      expect(content.match(new RegExp(literal, 'g'))?.length).toBe(2);
      expect(findDanglingRefs(content)).toEqual([]);
    });
  });

  // Regression: github.com/LTplus-AG/ifc-lite/issues/1475
  // `unitReconciliation: 'normalize'` rescales every length-valued datum of a
  // differing-unit model into the primary model's unit, so the output is ONE
  // IfcProject with ONE IfcUnitAssignment (correctly scaled) — not a federation.
  describe('unit normalization (#1475)', () => {
    // Primary = metres. Both models declare square-/cubic-metre area/volume units
    // (the Revit convention: millimetre lengths but metre-derived area/volume).
    const metreModel = (extra: Array<[number, string, string]> = [], extraUnitIds: number[] = []): MockMergeModelInput => {
      const m = buildModel('primary', 'Primary-metre', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('primProj')}',$,'Primary',$,$,$,$,(#3),#2);`],
        [2, 'IFCUNITASSIGNMENT', `#2=IFCUNITASSIGNMENT((#8,#9,#10${extraUnitIds.map(id => `,#${id}`).join('')}));`],
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#7,$);"],
        [4, 'IFCSITE', `#4=IFCSITE('${guid('primSite')}',$,'Site',$,$,$,$,$,$,$);`],
        [5, 'IFCWALL', `#5=IFCWALL('${guid('primWall')}',$,'PW',$,$,#6,$,$);`],
        [6, 'IFCCARTESIANPOINT', '#6=IFCCARTESIANPOINT((1.5,0.,0.));'],
        [7, 'IFCCARTESIANPOINT', '#7=IFCCARTESIANPOINT((0.,0.,0.));'],
        [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        [9, 'IFCSIUNIT', '#9=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);'],
        [10, 'IFCSIUNIT', '#10=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);'],
        [11, 'IFCRELAGGREGATES', `#11=IFCRELAGGREGATES('${guid('primAgg')}',$,$,$,#1,(#4));`],
        ...extra,
      ]);
      m.lengthUnitScale = 1.0;
      return m;
    };

    // Secondary = millimetres. A column at x=3000 mm, a storey at 3000 mm, a
    // 2500 mm extrusion depth, a 300 mm circle radius, a length quantity in mm and
    // an AREA quantity already in m² (Revit) that must NOT be length-rescaled.
    const mmModel = (extra: Array<[number, string, string]> = [], extraUnitIds: number[] = []): MockMergeModelInput => {
      const m = buildModel('mm', 'Secondary-mm', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('mmProj')}',$,'Secondary',$,$,$,$,(#3),#2);`],
        [2, 'IFCUNITASSIGNMENT', `#2=IFCUNITASSIGNMENT((#8,#9,#10${extraUnitIds.map(id => `,#${id}`).join('')}));`],
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#7,$);"],
        [4, 'IFCSITE', `#4=IFCSITE('${guid('mmSite')}',$,'Site',$,$,$,$,$,$,$);`],
        [5, 'IFCCOLUMN', `#5=IFCCOLUMN('${guid('mmCol')}',$,'MC',$,$,#6,$,$);`],
        [6, 'IFCCARTESIANPOINT', '#6=IFCCARTESIANPOINT((3000.,0.,0.));'],
        [7, 'IFCCARTESIANPOINT', '#7=IFCCARTESIANPOINT((0.,0.,0.));'],
        [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'],
        [9, 'IFCSIUNIT', '#9=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);'],
        [10, 'IFCSIUNIT', '#10=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);'],
        [11, 'IFCBUILDINGSTOREY', `#11=IFCBUILDINGSTOREY('${guid('mmStorey')}',$,'L1',$,$,$,$,$,.ELEMENT.,3000.);`],
        [12, 'IFCEXTRUDEDAREASOLID', '#12=IFCEXTRUDEDAREASOLID(#13,#7,#14,2500.);'],
        [13, 'IFCCIRCLEPROFILEDEF', '#13=IFCCIRCLEPROFILEDEF(.AREA.,$,$,300.);'],
        [14, 'IFCDIRECTION', '#14=IFCDIRECTION((0.,0.,1.));'],
        [15, 'IFCQUANTITYLENGTH', "#15=IFCQUANTITYLENGTH('Height',$,$,3000.,$);"],
        [16, 'IFCQUANTITYAREA', "#16=IFCQUANTITYAREA('Area',$,$,12.5,$);"],
        [17, 'IFCRELAGGREGATES', `#17=IFCRELAGGREGATES('${guid('mmAgg')}',$,$,$,#1,(#4));`],
        ...extra,
      ]);
      m.lengthUnitScale = 0.001;
      return m;
    };

    it('rescales coordinates and unifies into one single-unit project', () => {
      const result = new MergedExporter([metreModel(), mmModel()])
        .export({ schema: 'IFC4', unitReconciliation: 'normalize' });
      const content = decode(result.content);

      // mm coordinate 3000 → 3 metres; the primary metre coord is untouched.
      expect(content).toContain('(3.,0.,0.)');
      expect(content).not.toContain('(3000.,0.,0.)');
      expect(content).toContain('(1.5,0.,0.)');

      // Exactly one IfcProject and one IfcUnitAssignment — a clean single-unit file.
      expect(content.match(/=IFCPROJECT\(/g)?.length).toBe(1);
      expect(content.match(/=IFCUNITASSIGNMENT\(/g)?.length).toBe(1);
      expect(content.match(/=IFCSITE\(/g)?.length).toBe(1);

      expect(result.stats.federatedModelCount).toBe(0);
      expect(result.stats.normalizedModelCount).toBe(1);
      expect(result.stats.warnings).toEqual([]);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it('rescales scalar lengths (elevation, depth, radius) and length quantities', () => {
      const content = decode(new MergedExporter([metreModel(), mmModel()])
        .export({ schema: 'IFC4', unitReconciliation: 'normalize' }).content);

      // Storey elevation 3000 mm → 3 m.
      expect(content).toMatch(/,\.ELEMENT\.,3\.\)/);
      // Extrusion depth 2500 mm → 2.5 m; circle radius 300 mm → 0.3 m.
      expect(content).toMatch(/IFCEXTRUDEDAREASOLID\(#\d+,#\d+,#\d+,2\.5\)/);
      expect(content).toContain('IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.3)');
      // Length quantity 3000 mm → 3 m.
      expect(content).toContain("IFCQUANTITYLENGTH('Height',$,$,3.,$)");
      // Direction is never rescaled.
      expect(content).toContain('IFCDIRECTION((0.,0.,1.))');
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it.each([
      ['IFCMASSPERLENGTHMEASURE', '0.002', 2],
      ['IFCMOMENTOFINERTIAMEASURE', '2.E12', 2],
      ['IFCSECTIONMODULUSMEASURE', '3.E9', 3],
      ['IFCWARPINGCONSTANTMEASURE', '4.E18', 4],
    ])('normalizes %s from millimetres to metres (#11329)', (measure, value, expected) => {
      const result = new MergedExporter([metreModel(), mmModel([
        [18, 'IFCPROPERTYSINGLEVALUE', `#18=IFCPROPERTYSINGLEVALUE('Section datum',$,${measure}(${value}),$);`],
      ])]).export({ schema: 'IFC4', unitReconciliation: 'normalize' });
      const literal = new RegExp(`=IFCPROPERTYSINGLEVALUE\\('Section datum',\\$,${measure}\\(([^)]+)\\),\\$\\);`)
        .exec(decode(result.content))?.[1];
      expect(result.stats.normalizedModelCount).toBe(1);
      expect(Number(literal)).toBe(expected);
    });

    it('retains STEP comments between a normalized profile measure and its value (#11329)', () => {
      const result = new MergedExporter([metreModel(), mmModel([
        [18, 'IFCPROPERTYSINGLEVALUE', "#18=IFCPROPERTYSINGLEVALUE('Section datum',$,IFCMOMENTOFINERTIAMEASURE /* design basis */ (2.E12),$);"],
      ])]).export({ schema: 'IFC4', unitReconciliation: 'normalize' });
      expect(decode(result.content)).toContain('IFCMOMENTOFINERTIAMEASURE /* design basis */ (2.)');
    });

    it.each([
      ['explicit defining unit', true, false],
      ['explicit defined unit', false, true],
      ['both units inherited', false, false],
    ])('normalizes profile measures in a table with %s in both exports (#11329)', async (_, definingExplicit, definedExplicit) => {
      const table = (defining: string, defined: string, unitRef: string) =>
        "IFCPROPERTYTABLEVALUE('Section table',$, "
        + `(IFCMASSPERLENGTHMEASURE /* defining */ ( /* g/cm */ ${defining} /* first */ )),`
        + ` (IFCMASSPERLENGTHMEASURE(/* g/cm */ ${defined} )), 'IFCMASSPERLENGTHMEASURE(99.)',`
        + ` /* defining unit */ ${definingExplicit ? unitRef : '$'}, /* defined unit */ ${definedExplicit ? unitRef : '$'},.NOTDEFINED.);`;
      const secondary = mmModel([
        [18, 'IFCPROPERTYTABLEVALUE', '#18=' + table('50.', '30.', '#23')],
        [19, 'IFCSIUNIT', '#19=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);'],
        [20, 'IFCSIUNIT', '#20=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);'],
        [21, 'IFCDERIVEDUNITELEMENT', '#21=IFCDERIVEDUNITELEMENT(#19,1);'],
        [22, 'IFCDERIVEDUNITELEMENT', '#22=IFCDERIVEDUNITELEMENT(#20,-1);'],
        [23, 'IFCDERIVEDUNIT', '#23=IFCDERIVEDUNIT((#21,#22),.MASSPERLENGTHUNIT.,$);'],
      ], [23]);
      const exporter = new MergedExporter([metreModel(), secondary]);
      const options = { schema: 'IFC4', unitReconciliation: 'normalize' } as const;
      for (const result of [exporter.export(options), await exporter.exportAsync(options)]) {
        const output = decode(result.content);
        expect(result.stats.normalizedModelCount).toBe(1);
        const unitRef = /(#\d+)=IFCDERIVEDUNIT\(\(#\d+,#\d+\),\.MASSPERLENGTHUNIT\.,\$\);/.exec(output)?.[1];
        expect(unitRef).toBeDefined();
        expect(output).toContain(table(definingExplicit ? '50.' : '5.', definedExplicit ? '30.' : '3.', unitRef!));
        expect(findDanglingRefs(output)).toEqual([]);
      }
    });

    it.each([
      ['#8', '2500.'],
      ['$', '2.5'],
    ])('keeps enumerated selections in the domain unit %s in both exports (#11333)', async (unit, expected) => {
      const secondary = mmModel([
        [18, 'IFCPROPERTYENUMERATEDVALUE', "#18=IFCPROPERTYENUMERATEDVALUE('Selected',$,(IFCLENGTHMEASURE(2500.)),/* domain */ #19);"],
        [19, 'IFCPROPERTYENUMERATION', `#19=IFCPROPERTYENUMERATION('Domain',(IFCLENGTHMEASURE(2500.)),/* unit */ ${unit});`],
        [20, 'IFCPROPERTYENUMERATEDVALUE', "#20=IFCPROPERTYENUMERATEDVALUE('Independent',$,(IFCLENGTHMEASURE(2500.)),$);"],
      ]);
      const exporter = new MergedExporter([metreModel(), secondary]);
      const options = { schema: 'IFC4', unitReconciliation: 'normalize' } as const;
      for (const result of [exporter.export(options), await exporter.exportAsync(options)]) {
        const output = decode(result.content);
        const domainId = /(#\d+)=IFCPROPERTYENUMERATION\('Domain'/.exec(output)?.[1];
        expect(domainId).toBeDefined();
        expect(output).toContain(`IFCPROPERTYENUMERATION('Domain',(IFCLENGTHMEASURE(${expected})),`);
        expect(output).toContain(`IFCPROPERTYENUMERATEDVALUE('Selected',$,(IFCLENGTHMEASURE(${expected})),/* domain */ ${domainId});`);
        expect(output).toContain("IFCPROPERTYENUMERATEDVALUE('Independent',$,(IFCLENGTHMEASURE(2.5)),$);");
        expect(findDanglingRefs(output)).toEqual([]);
      }
    });

    it.each(['IFC4', 'IFC4X3', 'IFC2X3'] as const)('normalizes table row cells by the owning %s table column (#11333)', async schema => {
      const hasColumns = schema !== 'IFC2X3';
      const secondary = mmModel([
        [18, 'IFCTABLEROW', '#18=IFCTABLEROW((IFCMASSPERLENGTHMEASURE /* first */ (50.), IFCMASSPERLENGTHMEASURE(50.)),.F.);'],
        [19, 'IFCSIUNIT', '#19=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);'],
        [20, 'IFCSIUNIT', '#20=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);'],
        [21, 'IFCDERIVEDUNITELEMENT', '#21=IFCDERIVEDUNITELEMENT(#19,1);'],
        [22, 'IFCDERIVEDUNITELEMENT', '#22=IFCDERIVEDUNITELEMENT(#20,-1);'],
        [23, 'IFCDERIVEDUNIT', '#23=IFCDERIVEDUNIT((#21,#22),.MASSPERLENGTHUNIT.,$);'],
        [24, 'IFCTABLE', hasColumns ? "#24=IFCTABLE('Loads',(/* row */ #18),(#26,/* default */ #25));" : "#24=IFCTABLE('Loads',(#18));"],
        ...(hasColumns ? [
          [25, 'IFCTABLECOLUMN', '#25=IFCTABLECOLUMN($,$,$,$,$);'],
          [26, 'IFCTABLECOLUMN', '#26=IFCTABLECOLUMN($,$,$,/* g/cm */ #23,$);'],
        ] as Array<[number, string, string]> : []),
        [27, 'IFCSIUNIT', '#27=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);'],
      ], [27]);
      const primary = metreModel([[27, 'IFCSIUNIT', '#27=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);']], [27]);
      for (const model of [primary, secondary]) (model.dataStore as { schemaVersion: string }).schemaVersion = schema;
      const exporter = new MergedExporter([primary, secondary]);
      const options = { schema, unitReconciliation: 'normalize' } as const;
      for (const result of [exporter.export(options), await exporter.exportAsync(options)]) {
        const output = decode(result.content);
        expect(output).toContain(`IFCTABLEROW((IFCMASSPERLENGTHMEASURE /* first */ (${hasColumns ? '50.' : '50000.'}), IFCMASSPERLENGTHMEASURE(50000.)),.F.);`);
        expect(findDanglingRefs(output)).toEqual([]);
      }
    });

    it.each([
      ['IFC4', 'explicit first'], ['IFC4', 'inheriting first'],
      ['IFC4X3', 'explicit first'], ['IFC4X3', 'inheriting first'],
    ] as const)('resolves units for a shared table row in %s with %s (#11333)', async (schema, order) => {
      const records: Array<[number, string, string]> = [
        [18, 'IFCTABLEROW', '#18=IFCTABLEROW((IFCMASSPERLENGTHMEASURE(50.)),.F.);'],
        [19, 'IFCSIUNIT', '#19=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);'],
        [20, 'IFCSIUNIT', '#20=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);'],
        [21, 'IFCDERIVEDUNITELEMENT', '#21=IFCDERIVEDUNITELEMENT(#19,1);'],
        [22, 'IFCDERIVEDUNITELEMENT', '#22=IFCDERIVEDUNITELEMENT(#20,-1);'],
        [23, 'IFCDERIVEDUNIT', '#23=IFCDERIVEDUNIT((#21,#22),.MASSPERLENGTHUNIT.,$);'],
      ];
      for (const [i, explicit] of (order === 'explicit first' ? [true, false] : [false, true]).entries()) {
        const sensor = 30 + i * 10, table = sensor + 1, column = sensor + 2, prop = sensor + 3, pset = sensor + 4;
        const label = explicit ? 'Explicit' : 'Inheriting';
        records.push(
          [sensor, 'IFCSENSOR', `#${sensor}=IFCSENSOR('${guid(label)}',$,'${label} sensor',$,$,$,$,$,$);`],
          [table, 'IFCTABLE', `#${table}=IFCTABLE('${label} table',(#18),(#${column}));`],
          [column, 'IFCTABLECOLUMN', `#${column}=IFCTABLECOLUMN($,$,$,${explicit ? '#23' : '$'},$);`],
          [prop, 'IFCPROPERTYREFERENCEVALUE', `#${prop}=IFCPROPERTYREFERENCEVALUE('Readings',$,$,#${table});`],
          [pset, 'IFCPROPERTYSET', `#${pset}=IFCPROPERTYSET('${guid(label+'ps')}',$,'Readings',$,(#${prop}));`],
          [sensor+5, 'IFCRELDEFINESBYPROPERTIES', `#${sensor+5}=IFCRELDEFINESBYPROPERTIES('${guid(label+'rel')}',$,$,$,(#${sensor}),#${pset});`],
        );
      }
      const makeExporter = () => {
        const models = [metreModel(), mmModel(records)];
        for (const model of models) (model.dataStore as { schemaVersion: string }).schemaVersion = schema;
        return new MergedExporter(models);
      };
      const exporter = makeExporter();
      const options = { schema, unitReconciliation: 'normalize' } as const;
      const explicitSensor = order === 'explicit first' ? 30 : 40;
      for (const hidden of [30, 40]) {
        const selection = { ...options, visibleOnly: true, hiddenEntityIdsByModel: new Map([['mm', new Set([hidden])]]) };
        for (const result of [exporter.export(selection), await exporter.exportAsync(selection)]) {
          const output = decode(result.content);
          const explicit = hidden !== explicitSensor;
          expect(output).toContain(`'${explicit ? 'Explicit' : 'Inheriting'} table'`);
          expect(output).not.toContain(`'${explicit ? 'Inheriting' : 'Explicit'} table'`);
          expect(output).toContain(`IFCTABLEROW((IFCMASSPERLENGTHMEASURE(${explicit ? '50.' : '50000.'})),.F.)`);
          expect(findDanglingRefs(output)).toEqual([]);
        }
      }
      for (const visibleOnly of [false, true]) {
        expect(() => exporter.export({ ...options, visibleOnly })).toThrow(/shared table row #18.*column 1/);
        await expect(exporter.exportAsync({ ...options, visibleOnly })).rejects.toThrow(/shared table row #18.*column 1/);
      }
      // A conflicting unit policy is harmless if the shared cell needs no numeric change.
      records[0] = [18, 'IFCTABLEROW', '#18=IFCTABLEROW((IFCMASSPERLENGTHMEASURE(0.00)),.F.);'];
      const zero = makeExporter();
      for (const result of [zero.export(options), await zero.exportAsync(options)]) {
        expect(decode(result.content)).toContain('IFCTABLEROW((IFCMASSPERLENGTHMEASURE(0.00)),.F.)');
      }
    });

    it.each(['IFC4', 'IFC4X3', 'IFC2X3'] as const)('normalizes regular and irregular samples by their owning %s time series (#11333)', async schema => {
      const date = schema === 'IFC2X3' ? '#40' : "'2020-01-01T12:00:00'";
      const values = (n: number) => `(IFCMASSPERLENGTHMEASURE(${n}.))`;
      const series = (name: string, unit: string) => `'${name}',$,${date},${date},.DISCRETE.,.MEASURED.,$,${unit}`;
      const secondary = mmModel([
        [18, 'IFCTIMESERIESVALUE', `#18=IFCTIMESERIESVALUE(${values(50)});`],
        [19, 'IFCSIUNIT', '#19=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);'],
        [20, 'IFCSIUNIT', '#20=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);'],
        [21, 'IFCDERIVEDUNITELEMENT', '#21=IFCDERIVEDUNITELEMENT(#19,1);'],
        [22, 'IFCDERIVEDUNITELEMENT', '#22=IFCDERIVEDUNITELEMENT(#20,-1);'],
        [23, 'IFCDERIVEDUNIT', '#23=IFCDERIVEDUNIT((#21,#22),.MASSPERLENGTHUNIT.,$);'],
        [24, 'IFCREGULARTIMESERIES', `#24=IFCREGULARTIMESERIES(${series('Explicit regular', '#23')},1.,(/* sample */ #18));`],
        [25, 'IFCTIMESERIESVALUE', `#25=IFCTIMESERIESVALUE(${values(51)});`],
        [26, 'IFCREGULARTIMESERIES', `#26=IFCREGULARTIMESERIES(${series('Default regular', '$')},1.,(#25));`],
        [27, 'IFCIRREGULARTIMESERIESVALUE', `#27=IFCIRREGULARTIMESERIESVALUE(${date},${values(52)});`],
        [28, 'IFCIRREGULARTIMESERIES', `#28=IFCIRREGULARTIMESERIES(${series('Explicit irregular', '/* g/cm */ #23')},(#27));`],
        [29, 'IFCIRREGULARTIMESERIESVALUE', `#29=IFCIRREGULARTIMESERIESVALUE(${date},${values(53)});`],
        [30, 'IFCIRREGULARTIMESERIES', `#30=IFCIRREGULARTIMESERIES(${series('Default irregular', '$')},(#29));`],
        ...(schema === 'IFC2X3' ? [[40, 'IFCCALENDARDATE', '#40=IFCCALENDARDATE(1,1,2020);'] as [number,string,string]] : []),
      ]);
      const primary = metreModel();
      for (const model of [primary, secondary]) (model.dataStore as { schemaVersion: string }).schemaVersion = schema;
      const exporter = new MergedExporter([primary, secondary]);
      const options = { schema, unitReconciliation: 'normalize' } as const;
      for (const result of [exporter.export(options), await exporter.exportAsync(options)]) {
        const output = decode(result.content);
        const unit = output.match(/(#\d+)=IFCDERIVEDUNIT\([^;]*\.MASSPERLENGTHUNIT\./)?.[1];
        expect(unit).toBeDefined();
        for (const [name, n] of [['Explicit regular', 50], ['Default regular', 51000], ['Explicit irregular', 52], ['Default irregular', 53000]] as const) {
          const sample = output.split('\n').find(line => line.includes(values(n)))?.match(/(#\d+)=/)?.[1];
          expect(sample).toBeDefined();
          const owner = output.split('\n').find(line => line.includes(`'${name}'`));
          expect(owner).toContain(`${sample}));`);
          const expectedUnit = name.startsWith('Explicit') ? unit : '$';
          expect(owner).toContain(`${expectedUnit},${name.endsWith('irregular') ? '(' : '1.,('}`);
        }
        expect(findDanglingRefs(output)).toEqual([]);
      }
    });

    it('rejects a shared time series sample when only one owner needs its value scaled (#11333)', async () => {
      const attrs = "'Sample',$,'2020-01-01T12:00:00','2020-01-01T12:00:00',.DISCRETE.,.MEASURED.,$";
      const secondary = mmModel([
        [18, 'IFCTIMESERIESVALUE', '#18=IFCTIMESERIESVALUE((IFCLENGTHMEASURE(50.)));'],
        [19, 'IFCREGULARTIMESERIES', `#19=IFCREGULARTIMESERIES(${attrs},#8,1.,(#18));`],
        [20, 'IFCREGULARTIMESERIES', `#20=IFCREGULARTIMESERIES(${attrs},$,1.,(#18));`],
      ]);
      const exporter = new MergedExporter([metreModel(), secondary]);
      const options = { schema: 'IFC4', unitReconciliation: 'normalize' } as const;
      expect(() => exporter.export(options)).toThrow(/shared time series sample #18/);
      await expect(exporter.exportAsync(options)).rejects.toThrow(/shared time series sample #18/);
    });

    it.each(['regular', 'irregular'] as const)('uses only retained owners for a shared %s time series sample (#11333)', async kind => {
      const regular = kind === 'regular';
      const seriesType = regular ? 'IFCREGULARTIMESERIES' : 'IFCIRREGULARTIMESERIES';
      const valueType = regular ? 'IFCTIMESERIESVALUE' : 'IFCIRREGULARTIMESERIESVALUE';
      const date = "'2020-01-01T12:00:00'";
      const records: Array<[number, string, string]> = [
        [18, valueType, `#18=${valueType}(${regular ? '' : date + ','}(IFCLENGTHMEASURE(50.)));`],
      ];
      for (const [product, label, unit] of [[20, 'Explicit', '#8'], [30, 'Inheriting', '$']] as const) {
        const owner = product + 1, prop = product + 2, pset = product + 3, rel = product + 4;
        records.push(
          [product, 'IFCSENSOR', `#${product}=IFCSENSOR('${guid(label)}',$,'${label} sensor',$,$,$,$,$,$);`],
          [owner, seriesType, `#${owner}=${seriesType}('${label} series',$,${date},${date},.DISCRETE.,.MEASURED.,$,${unit},${regular ? '1.,' : ''}(#18));`],
          [prop, 'IFCPROPERTYREFERENCEVALUE', `#${prop}=IFCPROPERTYREFERENCEVALUE('Series',$,$,#${owner});`],
          [pset, 'IFCPROPERTYSET', `#${pset}=IFCPROPERTYSET('${guid(label+'ps')}',$,'Readings',$,(#${prop}));`],
          [rel, 'IFCRELDEFINESBYPROPERTIES', `#${rel}=IFCRELDEFINESBYPROPERTIES('${guid(label+'rel')}',$,$,$,(#${product}),#${pset});`],
        );
      }
      const exporter = new MergedExporter([metreModel(), mmModel(records)]);
      const options = { schema: 'IFC4', unitReconciliation: 'normalize', visibleOnly: true } as const;
      for (const [hidden, kept, omitted, value] of [[20, 'Inheriting', 'Explicit', '0.05'], [30, 'Explicit', 'Inheriting', '50.']] as const) {
        const selection = { ...options, hiddenEntityIdsByModel: new Map([['mm', new Set([hidden])]]) };
        for (const result of [exporter.export(selection), await exporter.exportAsync(selection)]) {
          const output = decode(result.content);
          expect(output).toContain(`'${kept} series'`);
          expect(output).not.toContain(`'${omitted} series'`);
          expect(output).toContain(`IFCLENGTHMEASURE(${value})`);
          expect(findDanglingRefs(output)).toEqual([]);
        }
      }
      expect(() => exporter.export(options)).toThrow(/shared time series sample #18/);
      await expect(exporter.exportAsync(options)).rejects.toThrow(/shared time series sample #18/);
    });

    it('scales an undeclared mass per length by the mass unit too (#11329)', () => {
      // 50 g/mm is 50 kg/m: the length ratio alone would give 50000.
      const secondary = mmModel([
        [18, 'IFCPROPERTYSINGLEVALUE', "#18=IFCPROPERTYSINGLEVALUE('Section datum',$,IFCMASSPERLENGTHMEASURE(50.),$);"],
        [19, 'IFCSIUNIT', '#19=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);'],
      ], [19]);
      const output = decode(new MergedExporter([metreModel(), secondary]).export({ schema: 'IFC4', unitReconciliation: 'normalize' }).content);
      expect(output).toContain("'Section datum',$,IFCMASSPERLENGTHMEASURE(50.),$);");
    });

    it.each([
      ['no profile value', null],
      ['a value with an explicit unit', '#18=IFCPROPERTYSINGLEVALUE(\'Section datum\',$,IFCMASSPERLENGTHMEASURE(50.),#23);'],
      ['a value that inherits the unit', '#18=IFCPROPERTYSINGLEVALUE(\'Section datum\',$,IFCMASSPERLENGTHMEASURE(50.),$);'],
    ])('keeps a separate project when a declared profile unit cannot be resolved: %s (#12720)', async (_case, property) => {
      const secondary = mmModel([
        ...(property ? [[18, 'IFCPROPERTYSINGLEVALUE', property] as [number, string, string]] : []),
        [19, 'IFCCONTEXTDEPENDENTUNIT', "#19=IFCCONTEXTDEPENDENTUNIT(#24,.MASSUNIT.,'lump');"],
        [20, 'IFCSIUNIT', '#20=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        [21, 'IFCDERIVEDUNITELEMENT', '#21=IFCDERIVEDUNITELEMENT(#19,1);'],
        [22, 'IFCDERIVEDUNITELEMENT', '#22=IFCDERIVEDUNITELEMENT(#20,-1);'],
        [23, 'IFCDERIVEDUNIT', '#23=IFCDERIVEDUNIT((#21,#22),.MASSPERLENGTHUNIT.,$);'],
        [24, 'IFCDIMENSIONALEXPONENTS', '#24=IFCDIMENSIONALEXPONENTS(0,1,0,0,0,0,0);'],
      ], [23]);
      const exporter = new MergedExporter([metreModel(), secondary]);
      const options = { schema: 'IFC4', unitReconciliation: 'normalize' } as const;
      for (const result of [exporter.export(options), await exporter.exportAsync(options)]) {
        const output = decode(result.content);
        expect(result.stats.normalizedModelCount).toBe(0);
        expect(output.match(/=IFCPROJECT\(/g)).toHaveLength(2);
        const derivedUnitId = output.match(/#(\d+)=IFCDERIVEDUNIT\([^;]*\.MASSPERLENGTHUNIT\./)?.[1];
        expect(derivedUnitId).toBeDefined();
        if (property) {
          expect(output).toContain(property.slice(property.indexOf('=') + 1).replace('#23', `#${derivedUnitId}`));
        }
        expect(findDanglingRefs(output)).toEqual([]);
      }
    });

    it.each([
      ['MASSPERLENGTH', -1, '50.', 50],
      ['MOMENTOFINERTIA', 4, '2.E-5', 2e-5],
      ['SECTIONMODULUS', 3, '3.E-4', 3e-4],
      ['WARPINGCONSTANT', 6, '4.E-8', 4e-8],
    ])('uses the declared %s unit in a millimetre project (#11329)', (kind, exponent, input, expected) => {
      const elements = kind === 'MASSPERLENGTH' ? '#21,#22' : '#22';
      const secondary = mmModel([
        [18, 'IFCPROPERTYSINGLEVALUE', `#18=IFCPROPERTYSINGLEVALUE('Section datum',$,IFC${kind}MEASURE(${input}),$);`],
        [19, 'IFCSIUNIT', '#19=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);'],
        [20, 'IFCSIUNIT', '#20=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        [21, 'IFCDERIVEDUNITELEMENT', '#21=IFCDERIVEDUNITELEMENT(#19,1);'],
        [22, 'IFCDERIVEDUNITELEMENT', `#22=IFCDERIVEDUNITELEMENT(#20,${exponent});`],
        [23, 'IFCDERIVEDUNIT', `#23=IFCDERIVEDUNIT((${elements}),.${kind}UNIT.,$);`],
      ], [23]);
      const result = new MergedExporter([metreModel(), secondary])
        .export({ schema: 'IFC4', unitReconciliation: 'normalize' });
      const literal = /'Section datum',\$,IFC[A-Z]+MEASURE\(([^)]+)\)/.exec(decode(result.content))?.[1];
      expect(Number(literal)).toBe(expected);
    });

    it.each([
      ['kg/m to kg/m', '.KILO.', '$', '.KILO.', '$', '50.', true],
      ['g/cm to kg/m', '$', '.CENTI.', '.KILO.', '$', '5.', true],
      // The implicit kg/m fallback would give 5: only resolving the primary's g/cm gives 50.
      ['g/cm to g/cm without a primary derived-unit type entry', '$', '.CENTI.', '$', '.CENTI.', '50.', false],
    ])('normalizes declared mass per length from %s (#11329)', (_case, massPrefix, metrePrefix, primaryMass, primaryMetre, expected, indexed) => {
      const massPerLengthUnits = (mass: string, length: string): Array<[number, string, string]> => [
        [19, 'IFCSIUNIT', `#19=IFCSIUNIT(*,.MASSUNIT.,${mass},.GRAM.);`],
        [20, 'IFCSIUNIT', `#20=IFCSIUNIT(*,.LENGTHUNIT.,${length},.METRE.);`],
        [21, 'IFCDERIVEDUNITELEMENT', '#21=IFCDERIVEDUNITELEMENT(#19,1);'],
        [22, 'IFCDERIVEDUNITELEMENT', '#22=IFCDERIVEDUNITELEMENT(#20,-1);'],
        [23, 'IFCDERIVEDUNIT', '#23=IFCDERIVEDUNIT((#21,#22),.MASSPERLENGTHUNIT.,$);'],
      ];
      const primary = metreModel(massPerLengthUnits(primaryMass, primaryMetre), [23]);
      if (!indexed) primary.dataStore.entityIndex.byType.delete('IFCDERIVEDUNIT');
      const secondary = mmModel([
        [18, 'IFCPROPERTYSINGLEVALUE', "#18=IFCPROPERTYSINGLEVALUE('Section weight',$,IFCMASSPERLENGTHMEASURE(50.),$);"],
        ...massPerLengthUnits(massPrefix, metrePrefix),
      ], [23]);
      const result = new MergedExporter([primary, secondary]).export({ schema: 'IFC4', unitReconciliation: 'normalize' });
      expect(decode(result.content)).toContain(`'Section weight',$,IFCMASSPERLENGTHMEASURE(${expected}),$`);
    });

    it('normalizes into the primary project’s declared derived unit (#11329)', () => {
      const primary = metreModel([
        [18, 'IFCSIUNIT', '#18=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);'],
        [19, 'IFCDERIVEDUNITELEMENT', '#19=IFCDERIVEDUNITELEMENT(#18,3);'],
        [20, 'IFCDERIVEDUNIT', '#20=IFCDERIVEDUNIT((#19),.SECTIONMODULUSUNIT.,$);'],
      ], [20]);
      const secondary = mmModel([
        [18, 'IFCPROPERTYSINGLEVALUE', "#18=IFCPROPERTYSINGLEVALUE('Section datum',$,IFCSECTIONMODULUSMEASURE(2000.),$);"],
      ]);
      const result = new MergedExporter([primary, secondary])
        .export({ schema: 'IFC4', unitReconciliation: 'normalize' });
      expect(decode(result.content)).toContain("'Section datum',$,IFCSECTIONMODULUSMEASURE(2.)");
    });

    it('does NOT length-rescale area quantities already in square metres (Revit)', () => {
      const content = decode(new MergedExporter([metreModel(), mmModel()])
        .export({ schema: 'IFC4', unitReconciliation: 'normalize' }).content);
      // Area is declared in m² in both models → the area factor is 1, so 12.5 stays.
      expect(content).toContain("IFCQUANTITYAREA('Area',$,$,12.5,$)");
    });

    it('converts a conversion-based square-foot area quantity into square metres', () => {
      // Secondary declares AREAUNIT as an IfcConversionBasedUnit (square foot,
      // 0.09290304 m²) via IfcMeasureWithUnit → the area factor is read from it.
      const imperial = buildModel('imp', 'Imperial', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('impProj')}',$,'Imp',$,$,$,$,$,#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#3,#5));'],
        [3, 'IFCCONVERSIONBASEDUNIT', "#3=IFCCONVERSIONBASEDUNIT(#12,.LENGTHUNIT.,'FOOT',#11);"],
        [4, 'IFCSIUNIT', '#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);'],
        [5, 'IFCCONVERSIONBASEDUNIT', "#5=IFCCONVERSIONBASEDUNIT(#9,.AREAUNIT.,'SQUARE FOOT',#6);"],
        [6, 'IFCMEASUREWITHUNIT', '#6=IFCMEASUREWITHUNIT(IFCAREAMEASURE(0.09290304),#4);'],
        [7, 'IFCELEMENTQUANTITY', `#7=IFCELEMENTQUANTITY('${guid('impQto')}',$,'Q',$,$,(#8));`],
        [8, 'IFCQUANTITYAREA', "#8=IFCQUANTITYAREA('Area',$,$,10.,$);"],
        [9, 'IFCDIMENSIONALEXPONENTS', '#9=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);'],
        [10, 'IFCSIUNIT', '#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        [11, 'IFCMEASUREWITHUNIT', '#11=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#10);'],
        [12, 'IFCDIMENSIONALEXPONENTS', '#12=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);'],
      ]);
      imperial.lengthUnitScale = 0.3048;

      const content = decode(new MergedExporter([metreModel(), imperial])
        .export({ schema: 'IFC4', unitReconciliation: 'normalize' }).content);
      // 10 ft² × 0.09290304 = 0.9290304 m².
      expect(content).toContain("IFCQUANTITYAREA('Area',$,$,0.9290304,$)");
      // The conversion factor itself (a unit definition) is untouched.
      expect(content).toContain('IFCAREAMEASURE(0.09290304)');
      expect(findDanglingRefs(content)).toEqual([]);
    });

    // Regression: a prefixed SI area/volume unit must scale the prefix by the
    // unit's dimension (area = prefix², volume = prefix³), matching both
    // `rust/core/src/project_units/symbols.rs`'s `prefix_power` and
    // `packages/parser/src/project-units.ts`'s `siUnitSymbolAndScale` — the two
    // implementations this repo already cross-checks by parity test. A CENTI
    // SQUARE_METRE unit is (10⁻²)² = 1e-4 m² per unit, not 1e-2.
    it('scales a prefixed SI area unit by the prefix squared, not linearly', () => {
      const secondary = buildModel('centi', 'Centi', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('centiProj')}',$,'Centi',$,$,$,$,$,#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#3,#4));'],
        [3, 'IFCSIUNIT', '#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'],
        [4, 'IFCSIUNIT', '#4=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);'],
        [5, 'IFCELEMENTQUANTITY', `#5=IFCELEMENTQUANTITY('${guid('centiQto')}',$,'Q',$,$,(#6));`],
        [6, 'IFCQUANTITYAREA', "#6=IFCQUANTITYAREA('Area',$,$,10.,$);"],
      ]);
      secondary.lengthUnitScale = 0.001;

      const content = decode(new MergedExporter([metreModel(), secondary])
        .export({ schema: 'IFC4', unitReconciliation: 'normalize' }).content);
      // 10 centi-square-metre × (10⁻²)² m²/unit = 0.001 m².
      expect(content).toContain("IFCQUANTITYAREA('Area',$,$,0.001,$)");
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it('rescales in the other direction (metre model into a feet primary)', () => {
      const feet = buildModel('feet', 'Feet', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('ftProj')}',$,'Feet',$,$,$,$,$,#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#3));'],
        [3, 'IFCCONVERSIONBASEDUNIT', "#3=IFCCONVERSIONBASEDUNIT(#8,.LENGTHUNIT.,'FOOT',#7);"],
        [4, 'IFCWALL', `#4=IFCWALL('${guid('ftWall')}',$,'FW',$,$,#5,$,$);`],
        [5, 'IFCCARTESIANPOINT', '#5=IFCCARTESIANPOINT((5.,0.,0.));'],
        [6, 'IFCSIUNIT', '#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        [7, 'IFCMEASUREWITHUNIT', '#7=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#6);'],
        [8, 'IFCDIMENSIONALEXPONENTS', '#8=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);'],
      ]);
      feet.lengthUnitScale = 0.3048;
      const metre = buildModel('m', 'Metre', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('mProj')}',$,'Metre',$,$,$,$,$,#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#3));'],
        [3, 'IFCSIUNIT', '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        [4, 'IFCCOLUMN', `#4=IFCCOLUMN('${guid('mCol')}',$,'MC',$,$,#5,$,$);`],
        [5, 'IFCCARTESIANPOINT', '#5=IFCCARTESIANPOINT((3.048,0.,0.));'],
      ]);
      metre.lengthUnitScale = 1.0;

      const content = decode(new MergedExporter([feet, metre])
        .export({ schema: 'IFC4', unitReconciliation: 'normalize' }).content);
      // 3.048 m ÷ 0.3048 m/ft = 10 ft.
      expect(content).toContain('(10.,0.,0.)');
      expect(content.match(/=IFCPROJECT\(/g)?.length).toBe(1);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it('normalizes via exportAsync as well', async () => {
      const result = await new MergedExporter([metreModel(), mmModel()])
        .exportAsync({ schema: 'IFC4', unitReconciliation: 'normalize' });
      const content = decode(result.content);
      expect(content).toContain('(3.,0.,0.)');
      expect(content.match(/=IFCPROJECT\(/g)?.length).toBe(1);
      expect(result.stats.normalizedModelCount).toBe(1);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it('leaves an already-shared-unit model untouched under normalize', () => {
      const result = new MergedExporter([metreModel(), metreModel()])
        .export({ schema: 'IFC4', unitReconciliation: 'normalize' });
      const content = decode(result.content);
      // Same unit → nothing rescaled, still unified to one project.
      expect(result.stats.normalizedModelCount).toBe(0);
      expect(content.match(/=IFCPROJECT\(/g)?.length).toBe(1);
      expect(content).toContain('(1.5,0.,0.)');
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it('warns that IFC4X3-specific length attributes may be unscaled', () => {
      const mm = mmModel();
      (mm.dataStore as { schemaVersion: string }).schemaVersion = 'IFC4X3';
      const result = new MergedExporter([metreModel(), mm])
        .export({ schema: 'IFC4X3', unitReconciliation: 'normalize' });
      expect(result.stats.normalizedModelCount).toBe(1);
      expect(result.stats.warnings.some(w => w.includes('IFC4X3'))).toBe(true);
    });

    it('warns when a normalized model carries georeferencing', () => {
      const mm = mmModel();
      const store = mm.dataStore;
      // Splice a minimal IfcMapConversion into the mock store so the caveat fires.
      const map = "#18=IFCMAPCONVERSION(#3,#19,10.,20.,0.,$,$,$);";
      const crs = "#19=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);";
      const extra = new TextEncoder().encode(map + crs);
      const original = store.source.slice(0, store.source.byteLength);
      const merged = new Uint8Array(original.length + extra.length);
      merged.set(original); merged.set(extra, original.length);
      let off = original.length;
      for (const [id, type, text] of [[18, 'IFCMAPCONVERSION', map], [19, 'IFCPROJECTEDCRS', crs]] as Array<[number, string, string]>) {
        const len = new TextEncoder().encode(text).length;
        store.entityIndex.byId.set(id, { expressId: id, type, byteOffset: off, byteLength: len, lineNumber: 0 });
        if (!store.entityIndex.byType.has(type)) store.entityIndex.byType.set(type, []);
        store.entityIndex.byType.get(type)!.push(id);
        off += len;
      }
      (store as { source: IfcSourceBytes }).source = asSourceBytes(merged);

      const result = new MergedExporter([metreModel(), mm])
        .export({ schema: 'IFC4', unitReconciliation: 'normalize' });
      expect(result.stats.warnings.some(w => w.includes('georeferencing'))).toBe(true);
    });

    it("contrast: 'auto' federates the mm model (two projects), 'normalize' unifies it", () => {
      const auto = decode(new MergedExporter([metreModel(), mmModel()]).export({ schema: 'IFC4' }).content);
      expect(auto.match(/=IFCPROJECT\(/g)?.length).toBe(2); // federated
      expect(auto).toContain('(3000.,0.,0.)'); // raw mm coords preserved

      const norm = decode(new MergedExporter([metreModel(), mmModel()])
        .export({ schema: 'IFC4', unitReconciliation: 'normalize' }).content);
      expect(norm.match(/=IFCPROJECT\(/g)?.length).toBe(1); // unified
      expect(norm).not.toContain('(3000.,0.,0.)'); // rescaled
    });
  });

  // Federated export must round-trip pending edits (issue #1406): the merged
  // path historically read raw source bytes and dropped every mutation, so only
  // single-model export reflected edits. exportAsync now bakes each model's
  // mutation view before merging.
  describe('mutations (round-trip of edits)', () => {
    const wallA = guid('wallA');
    const wallB = guid('wallB');

    function editedModelA(): MergeModelInput {
      const base = buildModel('m1', 'A', [
        [1, 'IFCWALL', `#1=IFCWALL('${wallA}',$,'Original Wall A',$,$,$,$,$,$);`],
      ]);
      const view = new LiveMutablePropertyView(null, 'm1');
      view.setAttribute(1, 'Name', 'Edited Wall A');
      return { ...base, mutationView: view };
    }

    const modelB: () => MergeModelInput = () => buildModel('m2', 'B', [
      [1, 'IFCWALL', `#1=IFCWALL('${wallB}',$,'Wall B',$,$,$,$,$,$);`],
    ]);

    it('applies a model’s attribute edit in merged (federated) export', async () => {
      const result = await new MergedExporter([editedModelA(), modelB()]).exportAsync({ schema: 'IFC4' });
      const content = decode(result.content);

      expect(content).toContain("'Edited Wall A'");
      expect(content).not.toContain("'Original Wall A'");
      // The unedited second model is unaffected and still present.
      expect(content).toContain("'Wall B'");
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it('sync export() throws rather than silently dropping pending edits', () => {
      expect(() => new MergedExporter([editedModelA(), modelB()]).export({ schema: 'IFC4' }))
        .toThrow(/exportAsync/);
    });

    it('a model whose view has no pending edits is not baked (no-op)', async () => {
      const emptyView = new LiveMutablePropertyView(null, 'm2');
      const a = buildModel('m1', 'A', [
        [1, 'IFCWALL', `#1=IFCWALL('${wallA}',$,'Wall A',$,$,$,$,$,$);`],
      ]);
      const b: MergeModelInput = { ...modelB(), mutationView: emptyView };
      const result = await new MergedExporter([a, b]).exportAsync({ schema: 'IFC4' });
      const content = decode(result.content);
      expect(content).toContain("'Wall A'");
      expect(content).toContain("'Wall B'");
      expect(findDanglingRefs(content)).toEqual([]);
    });
  });

  // Cross-schema merge legality: merging an IFC4 model into an IFC2X3-targeted
  // export must not silently paste IFC4-only entity types under an IFC2X3
  // header. Before the `schema-untranslatable.ts` fix, `IfcTriangulatedFaceSet`
  // (a tessellated-geometry representation item IFC2X3 never defined) survived
  // `renderEntity`'s per-entity schema conversion unchanged — the merged file
  // declared `FILE_SCHEMA(('IFC2X3'))` while its body contained a type from a
  // schema that never had one.
  describe('cross-schema merge legality', () => {
    it('refuses rather than silently emitting an IFC4-only representation item under an IFC2X3 header', () => {
      const wall = guid('crosswall');
      const ifc4Model = buildModel('m1', 'A', [
        [1, 'IFCWALL', `#1=IFCWALL('${wall}',$,'Wall',$,$,$,#2,$,$);`],
        [2, 'IFCPRODUCTDEFINITIONSHAPE', '#2=IFCPRODUCTDEFINITIONSHAPE($,$,(#3));'],
        [3, 'IFCSHAPEREPRESENTATION', "#3=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#4));"],
        [4, 'IFCTRIANGULATEDFACESET', '#4=IFCTRIANGULATEDFACESET(#5,$,.F.,((1,2,3)),$);'],
        [5, 'IFCCARTESIANPOINTLIST3D', '#5=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));'],
      ]);

      expect(() => new MergedExporter([ifc4Model]).export({ schema: 'IFC2X3' }))
        .toThrow(/IFCTRIANGULATEDFACESET/);
    });

    it('control: the same model exports cleanly when the target schema stays IFC4', () => {
      const wall = guid('crosswall2');
      const ifc4Model = buildModel('m1', 'A', [
        [1, 'IFCWALL', `#1=IFCWALL('${wall}',$,'Wall',$,$,$,#2,$,$);`],
        [2, 'IFCPRODUCTDEFINITIONSHAPE', '#2=IFCPRODUCTDEFINITIONSHAPE($,$,(#3));'],
        [3, 'IFCSHAPEREPRESENTATION', "#3=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#4));"],
        [4, 'IFCTRIANGULATEDFACESET', '#4=IFCTRIANGULATEDFACESET(#5,$,.F.,((1,2,3)),$);'],
        [5, 'IFCCARTESIANPOINTLIST3D', '#5=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));'],
      ]);

      const content = decode(new MergedExporter([ifc4Model]).export({ schema: 'IFC4' }).content);
      expect(content).toContain('IFCTRIANGULATEDFACESET');
      expect(content).toContain("FILE_SCHEMA(('IFC4'))");
      expect(findDanglingRefs(content)).toEqual([]);
    });
  });

  // Merge invariant lens pass 3, item 1: `IfcShapeRepresentation.ContextOfItems`
  // must point at a SURVIVING sub-context of the right kind ('Body'/'Axis'), not
  // at the wrong kind. `MergedExporter` deduplicates each unit-compatible
  // model's IFCGEOMETRICREPRESENTATIONSUBCONTEXT entities against the primary
  // model's by taking the two models' subcontext lists positionally
  // (`thisIds[0]` unified onto `firstIds[0]`), with no check that the two
  // subcontexts are the same kind (ContextIdentifier). Real exporters do not
  // guarantee subcontext emission order, so a second model whose subcontexts
  // happen to be ordered differently than the first model's gets its 'Body'
  // subcontext silently unified onto the first model's 'Axis' subcontext (or
  // vice versa) — every representation in that subcontext is now tagged with
  // the wrong kind, which many viewers filter out entirely (geometry
  // vanishes), a wrong result no dangling-ref check catches.
  describe('sub-context kind matching', () => {
    // Model1's subcontexts are ordered [Axis, Body] (#4, #5); Model2's are
    // ordered [Body, Axis] (#4, #5) — the same two kinds, reversed order, a
    // realistic case (exporters differ in subcontext emission order).
    const model1 = () => buildModel('m1', 'Arch', [
      [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('subctxProjA')}',$,'A',$,$,$,$,(#3),#2);`],
      [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
      [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#9,$);"],
      [4, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#4=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis',$,*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
      [5, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#5=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body',$,*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
      [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [9, 'IFCCARTESIANPOINT', '#9=IFCCARTESIANPOINT((0.,0.,0.));'],
    ]);

    const model2 = () => buildModel('m2', 'Struct', [
      [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('subctxProjB')}',$,'B',$,$,$,$,(#3),#2);`],
      [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
      [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#9,$);"],
      [4, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#4=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body',$,*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
      [5, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#5=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis',$,*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
      [6, 'IFCWALL', `#6=IFCWALL('${guid('subctxWallB')}',$,'W',$,$,$,#7,$);`],
      [7, 'IFCPRODUCTDEFINITIONSHAPE', '#7=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));'],
      // ContextOfItems (attr 0) = #4, this model's OWN 'Body' subcontext.
      [10, 'IFCSHAPEREPRESENTATION', "#10=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',$);"],
      [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [9, 'IFCCARTESIANPOINT', '#9=IFCCARTESIANPOINT((0.,0.,0.));'],
    ]);

    it("keeps a unified IfcShapeRepresentation's ContextOfItems on a same-kind subcontext, never a differently-ordered one", () => {
      const content = decode(new MergedExporter([model1(), model2()])
        .export({ schema: 'IFC4' }).content);

      expect(findDanglingRefs(content)).toEqual([]);

      // Find #10's (model2's IFCSHAPEREPRESENTATION) final ContextOfItems ref.
      const shapeRepMatch = content.match(/#(\d+)=IFCSHAPEREPRESENTATION\(#(\d+),'Body'/);
      expect(shapeRepMatch).not.toBeNull();
      const contextRef = shapeRepMatch![2];

      // The referenced context's own defining line must be the 'Body' kind —
      // never 'Axis' (model1's #4), which is what a positional (index-0)
      // match would have wrongly unified it onto.
      const contextDefRegex = new RegExp(`#${contextRef}=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\\('([^']*)'`);
      const contextDefMatch = content.match(contextDefRegex);
      expect(contextDefMatch).not.toBeNull();
      expect(contextDefMatch![1]).toBe('Body');
    });

    // Control: the pre-existing behaviour this fix must not regress — two
    // models whose subcontexts share the SAME order still dedup down to one
    // surviving subcontext per kind (kind matching, not merely "no longer
    // positional", still performs the intended unification).
    it('still dedups same-kind subcontexts when both models order them identically', () => {
      const sameOrderModel2 = () => buildModel('m2', 'Struct', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('subctxProjC')}',$,'C',$,$,$,$,(#3),#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#9,$);"],
        [4, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#4=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis',$,*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
        [5, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#5=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body',$,*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
        [6, 'IFCWALL', `#6=IFCWALL('${guid('subctxWallC')}',$,'W',$,$,$,#7,$);`],
        [7, 'IFCPRODUCTDEFINITIONSHAPE', '#7=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));'],
        [10, 'IFCSHAPEREPRESENTATION', "#10=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',$);"],
        [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        [9, 'IFCCARTESIANPOINT', '#9=IFCCARTESIANPOINT((0.,0.,0.));'],
      ]);

      const content = decode(new MergedExporter([model1(), sameOrderModel2()])
        .export({ schema: 'IFC4' }).content);

      expect(findDanglingRefs(content)).toEqual([]);
      // Only ONE 'Axis' and ONE 'Body' subcontext should survive.
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\('Axis'/g)?.length).toBe(1);
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\('Body'/g)?.length).toBe(1);

      const shapeRepMatch = content.match(/#(\d+)=IFCSHAPEREPRESENTATION\(#(\d+),'Body'/);
      expect(shapeRepMatch).not.toBeNull();
      const contextDefMatch = content.match(
        new RegExp(`#${shapeRepMatch![2]}=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\\('([^']*)'`),
      );
      expect(contextDefMatch).not.toBeNull();
      expect(contextDefMatch![1]).toBe('Body');
    });

    // A second-model subcontext kind with NO counterpart in the primary model
    // (e.g. 'FootPrint', which the primary never declares) must survive as
    // its OWN subcontext, offset-only — never silently unified onto whatever
    // happened to sit at that array index under the old positional pairing.
    it("keeps a no-counterpart subcontext kind ('FootPrint') as its own entity, with its reference intact", () => {
      const footprintModel2 = () => buildModel('m2', 'Struct', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('subctxProjD')}',$,'D',$,$,$,$,(#3),#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#9,$);"],
        [4, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#4=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body',$,*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
        [5, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#5=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis',$,*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
        // 'FootPrint' — a kind the primary model (Axis/Body only) never declares.
        [11, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#11=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('FootPrint',$,*,*,*,*,#3,$,.PLAN_VIEW.,$);"],
        [6, 'IFCWALL', `#6=IFCWALL('${guid('subctxWallD')}',$,'W',$,$,$,#7,$);`],
        [7, 'IFCPRODUCTDEFINITIONSHAPE', '#7=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));'],
        // ContextOfItems (attr 0) = #11, this model's own 'FootPrint' subcontext.
        [10, 'IFCSHAPEREPRESENTATION', "#10=IFCSHAPEREPRESENTATION(#11,'FootPrint','GeometricCurveSet',$);"],
        [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        [9, 'IFCCARTESIANPOINT', '#9=IFCCARTESIANPOINT((0.,0.,0.));'],
      ]);

      const content = decode(new MergedExporter([model1(), footprintModel2()])
        .export({ schema: 'IFC4' }).content);

      expect(findDanglingRefs(content)).toEqual([]);

      // The 'FootPrint' subcontext survives in the output (not dropped).
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\('FootPrint'/g)?.length).toBe(1);

      // The representation naming it still resolves to that surviving 'FootPrint' subcontext.
      const shapeRepMatch = content.match(/#(\d+)=IFCSHAPEREPRESENTATION\(#(\d+),'FootPrint'/);
      expect(shapeRepMatch).not.toBeNull();
      const contextDefMatch2 = content.match(
        new RegExp(`#${shapeRepMatch![2]}=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\\('([^']*)'`),
      );
      expect(contextDefMatch2).not.toBeNull();
      expect(contextDefMatch2![1]).toBe('FootPrint');
    });

    it('keeps same-named subcontexts with different TargetView values separate', () => {
      const planViewModel1 = () => buildModel('m1', 'Arch', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('subctxTargetViewProjA')}',$,'A',$,$,$,$,(#3),#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#9,$);"],
        [4, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#4=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body',$,*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
        [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        [9, 'IFCCARTESIANPOINT', '#9=IFCCARTESIANPOINT((0.,0.,0.));'],
      ]);
      const planViewModel2 = () => buildModel('m2', 'Struct', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('subctxTargetViewProjB')}',$,'B',$,$,$,$,(#3),#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#9,$);"],
        [4, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#4=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body',$,*,*,*,*,#3,$,.PLAN_VIEW.,$);"],
        [6, 'IFCWALL', `#6=IFCWALL('${guid('subctxTargetViewWall')}',$,'W',$,$,$,#7,$);`],
        [7, 'IFCPRODUCTDEFINITIONSHAPE', '#7=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));'],
        [10, 'IFCSHAPEREPRESENTATION', "#10=IFCSHAPEREPRESENTATION(#4,'Body','GeometricCurveSet',$);"],
        [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        [9, 'IFCCARTESIANPOINT', '#9=IFCCARTESIANPOINT((0.,0.,0.));'],
      ]);

      const content = decode(new MergedExporter([planViewModel1(), planViewModel2()])
        .export({ schema: 'IFC4' }).content);

      expect(findDanglingRefs(content)).toEqual([]);
      const shapeRepMatch = content.match(/#(\d+)=IFCSHAPEREPRESENTATION\(#(\d+),'Body','GeometricCurveSet'/);
      expect(shapeRepMatch).not.toBeNull();
      const contextDefMatch = content.match(
        new RegExp(`#${shapeRepMatch![2]}=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\\('Body',\\$,\\*,\\*,\\*,\\*,#\\d+,\\$,(\\.[A-Z_]+\\.)`),
      );
      expect(contextDefMatch).not.toBeNull();
      expect(contextDefMatch![1]).toBe('.PLAN_VIEW.');
    });
  });

  // Lens invariant 2 (units & coordinates): a differing WorldCoordinateSystem
  // is the wrong-place class the unit checks don't cover. Two same-unit models
  // whose IfcGeometricRepresentationContext declares a different WCS origin
  // must NOT have the second model's context silently unified into the
  // first's — the WCS is the root anchor of the whole placement tree, so
  // dropping it re-interprets every one of the second model's untouched
  // coordinates against the wrong origin.
  describe('context WorldCoordinateSystem alignment', () => {
    const originModel = (): MergeModelInput => buildModel('origin', 'Origin', [
      [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('wcsProjA')}',$,'A',$,$,$,$,(#3),#2);`],
      [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
      [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);"],
      [4, 'IFCAXIS2PLACEMENT3D', '#4=IFCAXIS2PLACEMENT3D(#5,#6,#7);'],
      [5, 'IFCCARTESIANPOINT', '#5=IFCCARTESIANPOINT((0.,0.,0.));'],
      [6, 'IFCDIRECTION', '#6=IFCDIRECTION((0.,0.,1.));'],
      [7, 'IFCDIRECTION', '#7=IFCDIRECTION((1.,0.,0.));'],
      [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [9, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#9=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
      [10, 'IFCSITE', `#10=IFCSITE('${guid('wcsSiteA')}',$,'SiteA',$,$,$,$,$,$,$);`],
      [11, 'IFCRELAGGREGATES', `#11=IFCRELAGGREGATES('${guid('wcsAggA')}',$,$,$,#1,(#10));`],
    ]);

    // Same length unit as originModel, but its WCS origin is offset by 500 m —
    // e.g. a discipline model authored around its own project base point.
    const offsetModel = (origin = 500, refDirection = '(1.,0.,0.)', twoDimensional = false): MergeModelInput => buildModel('offset', 'Offset', [
      [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('wcsProjB')}',$,'B',$,$,$,$,(#3),#2);`],
      [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
      [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', `#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',${twoDimensional ? 2 : 3},1.E-5,#4,$);`],
      [4, twoDimensional ? 'IFCAXIS2PLACEMENT2D' : 'IFCAXIS2PLACEMENT3D', twoDimensional ? '#4=IFCAXIS2PLACEMENT2D(#5,#7);' : '#4=IFCAXIS2PLACEMENT3D(#5,#6,#7);'],
      [5, 'IFCCARTESIANPOINT', `#5=IFCCARTESIANPOINT((${origin}.,0.,0.));`],
      [6, 'IFCDIRECTION', '#6=IFCDIRECTION((0.,0.,1.));'],
      [7, 'IFCDIRECTION', `#7=IFCDIRECTION(${refDirection});`],
      [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
      [9, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#9=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
      [10, 'IFCSITE', `#10=IFCSITE('${guid('wcsSiteB')}',$,'SiteB',$,$,$,$,$,$,$);`],
      [11, 'IFCRELAGGREGATES', `#11=IFCRELAGGREGATES('${guid('wcsAggB')}',$,$,$,#1,(#10));`],
      [12, 'IFCWALL', `#12=IFCWALL('${guid('wcsWallB')}',$,'W',$,$,$,$,$);`],
    ]);

    it('keeps the second model\'s own context when its WCS origin differs from the primary\'s', () => {
      const content = decode(new MergedExporter([originModel(), offsetModel()])
        .export({ schema: 'IFC4' }).content);

      // Exactly one context would mean the offset model's own frame was
      // silently discarded and pasted raw into the origin model's frame.
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONCONTEXT\(/g)?.length).toBe(2);
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\(/g)?.length).toBe(2);
      // Counting alone cannot see a cross-wired parent: each retained
      // subcontext must still reference its OWN parent context — the offset
      // model's 'Body' stays under the retained offset context, not the
      // primary's.
      const subParents = [...content.matchAll(/=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\('Body','Model',\*,\*,\*,\*,#(\d+)/g)].map((m) => m[1]);
      const contextIds = [...content.matchAll(/#(\d+)=IFCGEOMETRICREPRESENTATIONCONTEXT\(/g)].map((m) => m[1]);
      expect(subParents).toHaveLength(2);
      expect(new Set(subParents)).toEqual(new Set(contextIds));
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it('keeps parent contexts and subcontexts when orientations differ at the same origin', () => {
      const content = decode(new MergedExporter([originModel(), offsetModel(0, '(0.,1.,0.)')])
        .export({ schema: 'IFC4' }).content);

      // Origin equality alone is insufficient: WCS orientation is part of the
      // frame. Both child subcontexts must stay with their respective parents.
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONCONTEXT\(/g)?.length).toBe(2);
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\(/g)?.length).toBe(2);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it('keeps 2D contexts when their RefDirection differs at the same origin', () => {
      const content = decode(new MergedExporter([originModel(), offsetModel(0, '(0.,1.)', true)])
        .export({ schema: 'IFC4' }).content);

      // IFCAXIS2PLACEMENT2D stores RefDirection at attribute 1 (not 2).
      // Losing that distinction would collapse a rotated drawing frame.
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONCONTEXT\(/g)?.length).toBe(2);
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\(/g)?.length).toBe(2);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it('still unifies a matching (identical-origin) context, unchanged', () => {
      // Control: two models sharing the SAME WCS origin — the pre-existing
      // "one shared context" behaviour must not regress.
      const content = decode(new MergedExporter([originModel(), offsetModel(0)])
        .export({ schema: 'IFC4' }).content);
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONCONTEXT\(/g)?.length).toBe(1);
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\(/g)?.length).toBe(1);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    // Only a model's FIRST context is unified; a later sibling context is
    // always retained. A subcontext parented to that retained sibling must
    // stay with it — unifying the child while retaining the parent would
    // re-anchor its shape representations onto the primary's frame.
    it('keeps a subcontext whose parent is a retained sibling context, even when the first context unifies', () => {
      const siblingModel = (): MergeModelInput => buildModel('sibling', 'Sibling', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('wcsProjSib')}',$,'S',$,$,$,$,(#3,#12),#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
        // First context: identical frame to the primary — unifies.
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);"],
        [4, 'IFCAXIS2PLACEMENT3D', '#4=IFCAXIS2PLACEMENT3D(#5,#6,#7);'],
        [5, 'IFCCARTESIANPOINT', '#5=IFCCARTESIANPOINT((0.,0.,0.));'],
        [6, 'IFCDIRECTION', '#6=IFCDIRECTION((0.,0.,1.));'],
        [7, 'IFCDIRECTION', '#7=IFCDIRECTION((1.,0.,0.));'],
        [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        // Sibling context: 500 m offset frame — always retained.
        [12, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#12=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',3,1.E-5,#13,$);"],
        [13, 'IFCAXIS2PLACEMENT3D', '#13=IFCAXIS2PLACEMENT3D(#14,#6,#7);'],
        [14, 'IFCCARTESIANPOINT', '#14=IFCCARTESIANPOINT((500.,0.,0.));'],
        // The subcontext's kind matches the primary's 'Body', but its parent
        // is the RETAINED sibling context #12 — it must not unify.
        [9, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#9=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#12,$,.MODEL_VIEW.,$);"],
        [10, 'IFCWALL', `#10=IFCWALL('${guid('wcsWallSib')}',$,'W',$,$,$,#15,$);`],
        [15, 'IFCPRODUCTDEFINITIONSHAPE', '#15=IFCPRODUCTDEFINITIONSHAPE($,$,(#16));'],
        [16, 'IFCSHAPEREPRESENTATION', "#16=IFCSHAPEREPRESENTATION(#9,'Body','SweptSolid',$);"],
      ]);

      const content = decode(new MergedExporter([originModel(), siblingModel()])
        .export({ schema: 'IFC4' }).content);

      // Primary context unified (1 shared) + the retained sibling = 2.
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONCONTEXT\(/g)?.length).toBe(2);
      // The sibling's child subcontext is retained alongside the primary's.
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\(/g)?.length).toBe(2);
      // And it still references its retained parent, not the shared context.
      const planContext = content.match(/#(\d+)=IFCGEOMETRICREPRESENTATIONCONTEXT\(\$,'Plan'/);
      expect(planContext).not.toBeNull();
      const siblingChild = content.match(
        new RegExp(`=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\\('Body','Model',\\*,\\*,\\*,\\*,#${planContext![1]}`),
      );
      expect(siblingChild).not.toBeNull();
      expect(findDanglingRefs(content)).toEqual([]);
    });

    // Under assume-shared the caller asserts raw coordinates already share the
    // primary's unit, and they are copied verbatim — so WCS frames compare by
    // RAW value in the primary's scale, not by each model's declared unit.
    it('assume-shared: differing raw WCS origins stay separate even when declared-unit scaling makes them collide', () => {
      // Primary (offsetModel) declares metres, origin (500,0,0). The second declares
      // MILLImetres with raw origin (500000,0,0): scaled by its own declared
      // unit both are "500 m", but assume-shared copies 500000 verbatim into
      // a metre file — a genuinely different frame that must be retained.
      const mmModel = (): MergeModelInput => buildModel('mm', 'MM', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('wcsProjMm')}',$,'B',$,$,$,$,(#3),#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);"],
        [4, 'IFCAXIS2PLACEMENT3D', '#4=IFCAXIS2PLACEMENT3D(#5,#6,#7);'],
        [5, 'IFCCARTESIANPOINT', '#5=IFCCARTESIANPOINT((500000.,0.,0.));'],
        [6, 'IFCDIRECTION', '#6=IFCDIRECTION((0.,0.,1.));'],
        [7, 'IFCDIRECTION', '#7=IFCDIRECTION((1.,0.,0.));'],
        [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'],
        [9, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#9=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
      ]);

      const primary = offsetModel(500);
      primary.lengthUnitScale = 1.0; // metres
      const mm = mmModel();
      mm.lengthUnitScale = 0.001; // millimetres — the unit assume-shared overrides
      const content = decode(new MergedExporter([primary, mm])
        .export({ schema: 'IFC4', unitReconciliation: 'assume-shared' }).content);

      expect(content.match(/=IFCGEOMETRICREPRESENTATIONCONTEXT\(/g)?.length).toBe(2);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    it('assume-shared: identical raw WCS origins unify despite differing declared units', () => {
      // Same raw origin (500,0,0) both sides; the second model's declared
      // MILLI prefix is exactly what assume-shared tells the merge to ignore.
      const mmModel = (): MergeModelInput => buildModel('mm2', 'MM2', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('wcsProjMm2')}',$,'B',$,$,$,$,(#3),#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);"],
        [4, 'IFCAXIS2PLACEMENT3D', '#4=IFCAXIS2PLACEMENT3D(#5,#6,#7);'],
        [5, 'IFCCARTESIANPOINT', '#5=IFCCARTESIANPOINT((500.,0.,0.));'],
        [6, 'IFCDIRECTION', '#6=IFCDIRECTION((0.,0.,1.));'],
        [7, 'IFCDIRECTION', '#7=IFCDIRECTION((1.,0.,0.));'],
        [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'],
        [9, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#9=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
      ]);

      const primary = offsetModel(500);
      primary.lengthUnitScale = 1.0; // metres
      const mm = mmModel();
      mm.lengthUnitScale = 0.001; // millimetres — the unit assume-shared overrides
      const content = decode(new MergedExporter([primary, mm])
        .export({ schema: 'IFC4', unitReconciliation: 'assume-shared' }).content);

      expect(content.match(/=IFCGEOMETRICREPRESENTATIONCONTEXT\(/g)?.length).toBe(1);
      expect(findDanglingRefs(content)).toEqual([]);
    });
  });

  // planInfrastructureUnify (merged-context.ts) is two gates layered on the
  // same call: WCS-frame compatibility (gates the whole context/subcontext
  // pair) and, once that gate is open, subcontext KIND matching (which of the
  // primary's subcontexts a given one may unify onto). A rebase that combines
  // this file's WCS fix with the kind-matching fix landed on `main`
  // (#3552) once already threaded both through one shared function; these
  // pin each gate firing on its OWN condition, independent of the other, so a
  // future merge collapsing them back into one undifferentiated check would
  // fail here first.
  describe('planInfrastructureUnify: WCS gating and kind matching are independent', () => {
    // WCS mismatch, kinds otherwise identical ('Body'/'Body') and in the SAME
    // order both sides — the one case kind-matching alone would happily unify.
    // The WCS gate must still hold both subcontexts back.
    it('a WCS mismatch withholds a subcontext even when its kind matches exactly', () => {
      const base = (): MergeModelInput => buildModel('wcsKindA', 'A', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('wcsKindProjA')}',$,'A',$,$,$,$,(#3),#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);"],
        [4, 'IFCAXIS2PLACEMENT3D', '#4=IFCAXIS2PLACEMENT3D(#5,#6,#7);'],
        [5, 'IFCCARTESIANPOINT', '#5=IFCCARTESIANPOINT((0.,0.,0.));'],
        [6, 'IFCDIRECTION', '#6=IFCDIRECTION((0.,0.,1.));'],
        [7, 'IFCDIRECTION', '#7=IFCDIRECTION((1.,0.,0.));'],
        [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        [9, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#9=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
      ]);
      const offset = (): MergeModelInput => buildModel('wcsKindB', 'B', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('wcsKindProjB')}',$,'B',$,$,$,$,(#3),#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);"],
        [4, 'IFCAXIS2PLACEMENT3D', '#4=IFCAXIS2PLACEMENT3D(#5,#6,#7);'],
        // Same kind ('Body'/MODEL_VIEW) as the base model — a 500 m origin
        // offset is the ONLY difference.
        [5, 'IFCCARTESIANPOINT', '#5=IFCCARTESIANPOINT((500.,0.,0.));'],
        [6, 'IFCDIRECTION', '#6=IFCDIRECTION((0.,0.,1.));'],
        [7, 'IFCDIRECTION', '#7=IFCDIRECTION((1.,0.,0.));'],
        [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        [9, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#9=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
      ]);

      const content = decode(new MergedExporter([base(), offset()]).export({ schema: 'IFC4' }).content);
      // Both models' contexts AND both models' 'Body' subcontexts survive —
      // kind matching never got a chance to run because the WCS gate closed first.
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONCONTEXT\(/g)?.length).toBe(2);
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\('Body'/g)?.length).toBe(2);
      expect(findDanglingRefs(content)).toEqual([]);
    });

    // WCS matches exactly (same origin, same orientation) — the gate is open —
    // but the two models declare their subcontexts in reversed kind order.
    // Kind matching, not raw position, must still decide the pairing.
    it('a matching WCS still routes subcontext pairing through kind matching, not position', () => {
      const arch = () => buildModel('kindWcsArch', 'Arch', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('kindWcsProjA')}',$,'A',$,$,$,$,(#3),#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#9,$);"],
        [4, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#4=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis',$,*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
        [5, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#5=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body',$,*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
        [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        [9, 'IFCCARTESIANPOINT', '#9=IFCCARTESIANPOINT((0.,0.,0.));'],
      ]);
      const struct = () => buildModel('kindWcsStruct', 'Struct', [
        [1, 'IFCPROJECT', `#1=IFCPROJECT('${guid('kindWcsProjB')}',$,'B',$,$,$,$,(#3),#2);`],
        [2, 'IFCUNITASSIGNMENT', '#2=IFCUNITASSIGNMENT((#8));'],
        [3, 'IFCGEOMETRICREPRESENTATIONCONTEXT', "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#9,$);"],
        // Reversed order relative to `arch`, but the SAME WCS origin/orientation.
        [4, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#4=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body',$,*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
        [5, 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', "#5=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis',$,*,*,*,*,#3,$,.MODEL_VIEW.,$);"],
        [6, 'IFCWALL', `#6=IFCWALL('${guid('kindWcsWallB')}',$,'W',$,$,$,#7,$);`],
        [7, 'IFCPRODUCTDEFINITIONSHAPE', '#7=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));'],
        [10, 'IFCSHAPEREPRESENTATION', "#10=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',$);"],
        [8, 'IFCSIUNIT', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'],
        [9, 'IFCCARTESIANPOINT', '#9=IFCCARTESIANPOINT((0.,0.,0.));'],
      ]);

      const content = decode(new MergedExporter([arch(), struct()]).export({ schema: 'IFC4' }).content);
      expect(findDanglingRefs(content)).toEqual([]);
      // One shared context (WCS matched) but the wall's representation must
      // still resolve to a 'Body'-kind subcontext, never the primary's 'Axis'
      // one a positional (index-0) pairing would have produced.
      expect(content.match(/=IFCGEOMETRICREPRESENTATIONCONTEXT\(/g)?.length).toBe(1);
      const shapeRepMatch = content.match(/#(\d+)=IFCSHAPEREPRESENTATION\(#(\d+),'Body'/);
      expect(shapeRepMatch).not.toBeNull();
      const contextDefMatch = content.match(
        new RegExp(`#${shapeRepMatch![2]}=IFCGEOMETRICREPRESENTATIONSUBCONTEXT\\('([^']*)'`),
      );
      expect(contextDefMatch).not.toBeNull();
      expect(contextDefMatch![1]).toBe('Body');
    });
  });
});
