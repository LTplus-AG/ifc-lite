/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GeometryDiagnostics, StallPhaseHandle } from '@ifc-lite/geometry';
import { buildModelLoadedGeometryProps, geometryProcessingStallPhase, reportOmittedTypeRecords, reportRefusedLengthUnit, reportSkippedHungElements, warnGeometryDiagnostics } from './modelLoadedGeometryProps.js';

function diag(over: Partial<GeometryDiagnostics> = {}): GeometryDiagnostics {
  return {
    schemaVersion: 1,
    totalCsgFailures: 0,
    productsWithFailures: 0,
    hostsWithOpenings: 0,
    classification: { rectangular: 0, diagonal: 0, nonRectangular: 0, total: 0 },
    failuresByReason: [],
    silentNoOps: 0,
    rectFast: {
      fired: 0,
      openingsCut: 0,
      deferHostNotBox: 0,
      deferNotThrough: 0,
      deferOffFace: 0,
      deferNearEdge: 0,
      deferNoOpenings: 0,
    },
    worstHosts: [],
    ...over,
  };
}

describe('buildModelLoadedGeometryProps (#2388 attribution)', () => {
  it('reports the CSG failure counts the streaming complete event carried', () => {
    const props = buildModelLoadedGeometryProps({
      diagnostics: diag({ totalCsgFailures: 7, productsWithFailures: 3, silentNoOps: 2 }),
      tessellationTier: 'low',
      skipSmallCuts: true,
      isResourceRetry: false,
    });
    assert.equal(props.total_csg_failures, 7);
    assert.equal(props.csg_products_with_failures, 3);
    assert.equal(props.csg_silent_no_ops, 2);
  });

  it('leaves the CSG counts UNSET when no producer emitted diagnostics', () => {
    // The whole point of #2388: a fabricated 0 would read as "CSG ruled out"
    // on a load where the counter simply never arrived. Absent must stay absent.
    for (const d of [undefined, null]) {
      const props = buildModelLoadedGeometryProps({
        diagnostics: d,
        tessellationTier: undefined,
        skipSmallCuts: true,
        isResourceRetry: false,
      });
      assert.equal(props.total_csg_failures, undefined);
      assert.equal(props.csg_products_with_failures, undefined);
      assert.equal(props.csg_silent_no_ops, undefined);
      // The top reason belongs in THIS case, not only in "omits the top reason
      // when nothing failed" below — that one passes real diagnostics with a
      // zero count, which is a different input. Absent diagnostics had exactly
      // one home for this row (`cacheHitTelemetry.test.tsx:271`) until the
      // #2393 self-review counted them; a `?? 'None'` at the builder would
      // have been caught in one place only.
      assert.equal(props.csg_top_failure_reason, undefined);
    }
  });

  it('records a real zero as zero (a clean load is not an absent load)', () => {
    const props = buildModelLoadedGeometryProps({
      diagnostics: diag(),
      tessellationTier: 'lowest',
      skipSmallCuts: false,
      isResourceRetry: false,
    });
    assert.equal(props.total_csg_failures, 0);
  });

  it('records the two fidelity inputs that change triangles without changing the mesh roster', () => {
    // `skipSmallCuts` drops sub-ratio boolean cutters (host rendered un-cut) and
    // a Lowest/Low tier does the same plus coarsens curves — neither increments
    // `totalCsgFailures`, so without these fields a load that differs ONLY by
    // them is indistinguishable from a byte-identical one.
    const fast = buildModelLoadedGeometryProps({
      diagnostics: diag(),
      tessellationTier: 'low',
      skipSmallCuts: true,
      isResourceRetry: false,
    });
    assert.equal(fast.tessellation_tier, 'low');
    assert.equal(fast.skip_small_cuts, true);

    const exact = buildModelLoadedGeometryProps({
      diagnostics: diag(),
      tessellationTier: undefined,
      skipSmallCuts: false,
      isResourceRetry: false,
    });
    // `undefined` from resolveLoadTessellationTier IS the engine default, and it
    // must be reported as such — not as an absent field indistinguishable from
    // an older build that never sent one.
    assert.equal(exact.tessellation_tier, 'medium');
    assert.equal(exact.skip_small_cuts, false);
  });

  it('reports the resource-limit retry separately from the tier it retries at', () => {
    // `resolveResourceRetryTier` always retries at `lowest`, and a FIRST
    // attempt reaches `lowest` on its own (>= AUTO_LOWEST_TIER_MB in fast mode,
    // or a pinned `?geomTier=lowest`). Two loads at the SAME tier must still be
    // told apart, so the flag has to move independently of `tessellation_tier`.
    const retry = buildModelLoadedGeometryProps({
      diagnostics: diag(),
      tessellationTier: 'lowest',
      skipSmallCuts: true,
      isResourceRetry: true,
    });
    const firstAttempt = buildModelLoadedGeometryProps({
      diagnostics: diag(),
      tessellationTier: 'lowest',
      skipSmallCuts: true,
      isResourceRetry: false,
    });
    assert.equal(retry.tessellation_tier, firstAttempt.tessellation_tier);
    assert.equal(retry.is_resource_retry, true);
    // `false`, not absent: "this was a normal first attempt" is the statement
    // that makes the retry rows filterable at all.
    assert.equal(firstAttempt.is_resource_retry, false);
    assert.ok('is_resource_retry' in firstAttempt);
  });

  it('reports the dominant failure reason so a nonzero count is actionable', () => {
    const props = buildModelLoadedGeometryProps({
      diagnostics: diag({
        totalCsgFailures: 5,
        failuresByReason: [
          { reason: 'OperandTooLarge', count: 4 },
          { reason: 'EmptyOperand', count: 1 },
        ],
      }),
      tessellationTier: undefined,
      skipSmallCuts: true,
      isResourceRetry: false,
    });
    assert.equal(props.csg_top_failure_reason, 'OperandTooLarge');
  });

  it('omits the top reason when nothing failed', () => {
    const props = buildModelLoadedGeometryProps({
      diagnostics: diag(),
      tessellationTier: undefined,
      skipSmallCuts: true,
      isResourceRetry: false,
    });
    assert.equal(props.csg_top_failure_reason, undefined);
  });
});

describe('skipped hung elements (#4884)', () => {
  const skipped = {
    expressIds: [812, 9041, 9042],
    byType: [
      { ifcType: 'IFCBEAM', count: 2 },
      { ifcType: 'IFCWALL', count: 1 },
    ],
  };

  it('reports how many elements were skipped and of which IFC types, never their ids', () => {
    const props = buildModelLoadedGeometryProps({
      diagnostics: diag(),
      skippedHungElements: skipped,
      tessellationTier: undefined,
      skipSmallCuts: false,
      isResourceRetry: false,
    });
    assert.equal(props.hung_elements_skipped, 3);
    assert.equal(props.hung_element_types, 'IFCBEAM:2,IFCWALL:1');
    assert.ok(!JSON.stringify(props).includes('812'), 'express ids must stay out of telemetry');
  });

  it('leaves the skip fields absent on a load that skipped nothing', () => {
    const props = buildModelLoadedGeometryProps({
      diagnostics: diag(),
      tessellationTier: undefined,
      skipSmallCuts: false,
      isResourceRetry: false,
    });
    assert.equal(props.hung_elements_skipped, undefined);
    assert.equal(props.hung_element_types, undefined);
  });

  it('tells the user the model loaded without those elements', () => {
    const notices: string[] = [];
    const warn = console.warn;
    console.warn = () => {};
    try {
      reportSkippedHungElements('tower.ifc', skipped, (message) => notices.push(message));
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(notices, [
      '"tower.ifc" loaded without 3 elements whose geometry could not be computed (IFCBEAM, IFCWALL).',
    ]);
  });
});

describe('reportRefusedLengthUnit (#7678)', () => {
  it('tells the user the 3D view is empty and that the data is still available', () => {
    const notices: string[] = [];
    const warn = console.warn;
    console.warn = () => {};
    try {
      reportRefusedLengthUnit('tower.ifc', (message) => notices.push(message));
    } finally {
      console.warn = warn;
    }
    assert.equal(notices.length, 1);
    assert.match(notices[0], /"tower\.ifc" has an unusable length unit/);
    assert.match(notices[0], /cannot be read/i); // #15025: the event carries no reason.
    assert.match(notices[0], /properties and hierarchy are still available/);
  });
});

describe('reportOmittedTypeRecords (#8341)', () => {
  function notices(count: number | undefined): string[] {
    const out: string[] = [];
    reportOmittedTypeRecords('haus.ifc', count, (message) => out.push(message));
    return out;
  }

  it('tells the user how many type definitions could not be read and that their type geometry is missing', () => {
    assert.deepEqual(notices(3), ['"haus.ifc": 3 type definitions could not be read, so their type geometry was left out.']);
    assert.deepEqual(notices(1), ['"haus.ifc": 1 type definition could not be read, so its type geometry was left out.']);
  });

  it('says nothing for 0 or for an unknown count (older wasm, cache, server)', () => {
    assert.deepEqual(notices(0), []);
    assert.deepEqual(notices(undefined), []);
  });
});

describe('geometryProcessingStallPhase (#4902)', () => {
  it('reads the phase a live handle reports', () => {
    const handle: StallPhaseHandle = { getStallPhase: () => 'shard-scan' };
    assert.equal(geometryProcessingStallPhase(handle), 'shard-scan');
  });

  it('is absent when the pool has not wired a reader in yet', () => {
    assert.equal(geometryProcessingStallPhase({}), undefined);
  });

  it('is absent when no handle was passed at all', () => {
    assert.equal(geometryProcessingStallPhase(undefined), undefined);
  });
});

// The WIRING of these builders and notices is driven through real loads: the wasm path in
// useIfcLoader.wasmTelemetry.test.tsx, the server path in useIfcLoader.processedModel.test.tsx, a cache
// hit in useIfcLoader.cacheHitTelemetry.test.tsx, and the cache writes a partial load must not make in
// ingest/streamedModelFinalize.refusedRecords.test.ts.

// #9268: normal diagnostics carry budget details without tracing.
it('#9268 warns with budget demand and product/source identity', () => {
  const calls: unknown[][] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => { calls.push(args); };
  try {
    warnGeometryDiagnostics('model.ifc', diag({ budgetRefusals: [{
      budget: 'walk mapped attempts', limit: 65536, reached: 65537,
      productId: 25, productType: 'IfcFlowTerminal', GlobalId: 'test', sourceId: 22,
    }] }));
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], '[useIfc] model.ifc: work budget refusal: walk mapped attempts limit=65536 reached=65537 product=#25 IfcFlowTerminal GlobalId=test source=#22');
  } finally { console.warn = original; }
});

it('#9268 caps budget warning details and uses unknown for missing identity', () => {
  const calls: unknown[][] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => { calls.push(args); };
  try {
    const refusal = { budget: 'logical mapped attempts', limit: 3, reached: 4,
      sourceId: 8, productId: null, productType: null, GlobalId: null };
    warnGeometryDiagnostics('model.ifc', diag({ totalBudgetRefusals: 40,
      budgetRefusals: Array.from({ length: 20 }, () => refusal) }));
    assert.equal(calls.length, 17);
    assert.match(String(calls[0][0]), /product=#unknown unknown GlobalId=unavailable/);
    assert.match(String(calls[16][0]), /and 24 more not listed \(work budget refusals or solids drawn to the end of their line\)/);
  } finally { console.warn = original; }
});

it('#16102 a solid drawn to the end of its line is not called a work budget refusal', () => {
  const calls: unknown[][] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => { calls.push(args); };
  try {
    warnGeometryDiagnostics('model.ifc', diag({ budgetRefusals: [{
      budget: 'length in mm of a sectioned solid on its line', limit: 5000, reached: 5020,
      productId: 25, productType: 'IfcBeam', GlobalId: 'test', sourceId: 22,
    }] }));
    assert.deepEqual(calls, [['[useIfc] model.ifc: drawn to the end of its line: length in mm of a sectioned solid on its line ' +
      'limit=5000 reached=5020 product=#25 IfcBeam GlobalId=test source=#22']]);
  } finally { console.warn = original; }
});
