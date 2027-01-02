/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import type { GeometryDiagnostics } from '@ifc-lite/geometry';
import type { FederatedModel } from '../store/types.js';
import { buildLoadReport, buildLoadReportJSON, buildLoadReports } from './loadReport.js';

/** Base diagnostics with every counter at its "nothing happened" value —
 *  callers override only what the test cares about (issue #3927). */
function diag(overrides: Partial<GeometryDiagnostics> = {}): GeometryDiagnostics {
  return {
    schemaVersion: 3,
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
    ...overrides,
  };
}

/** Minimal FederatedModel — callers override only the fields under test. */
function model(overrides: Partial<FederatedModel> = {}): FederatedModel {
  return {
    id: 'm1',
    name: 'building.ifc',
    ifcDataStore: null,
    geometryResult: null,
    visible: true,
    collapsed: false,
    schemaVersion: 'IFC4',
    loadedAt: 1_700_000_000_000,
    fileSize: 12_345,
    idOffset: 0,
    maxExpressId: 0,
    ...overrides,
  };
}

describe('buildLoadReport', () => {
  it('reports diagnostics as UNAVAILABLE, not clean, when the model never captured them', () => {
    const r = buildLoadReport(model({ diagnostics: undefined }));
    assert.equal(r.diagnosticsAvailable, false);
    assert.equal(r.isClean, false, 'unavailable must not read as clean');
    assert.deepEqual(r.actions, []);
    assert.deepEqual(r.affectedEntities, []);
  });

  it('reports diagnostics as UNAVAILABLE when explicitly null (cache-hit load path)', () => {
    const r = buildLoadReport(model({ diagnostics: null }));
    assert.equal(r.diagnosticsAvailable, false);
    assert.equal(r.isClean, false);
  });

  it('reports a genuinely clean load as clean, not unavailable, when diagnostics are all-zero', () => {
    const r = buildLoadReport(model({ diagnostics: diag() }));
    assert.equal(r.diagnosticsAvailable, true);
    assert.equal(r.isClean, true);
    assert.deepEqual(r.actions, []);
    assert.deepEqual(r.affectedEntities, []);
  });

  it('surfaces a CSG-failure count as an actionable line naming the affected-entities section', () => {
    const r = buildLoadReport(
      model({ diagnostics: diag({ totalCsgFailures: 3, productsWithFailures: 2 }) }),
    );
    assert.equal(r.actions.length, 1);
    assert.match(r.actions[0], /3 CSG failure\(s\) across 2 product\(s\)/);
  });

  it('surfaces silent rect no-ops as their own actionable line', () => {
    const r = buildLoadReport(model({ diagnostics: diag({ silentNoOps: 5 }) }));
    assert.equal(r.actions.length, 1);
    assert.match(r.actions[0], /5 host\(s\) had a rectangular cut attempted/);
  });

  it('surfaces dropped representation items with their per-type breakdown', () => {
    const r = buildLoadReport(
      model({
        diagnostics: diag({
          totalUnsupportedItems: 7,
          unsupportedItemsByType: [{ reason: 'IfcWindow', count: 7 }],
        }),
      }),
    );
    assert.equal(r.actions.length, 1);
    assert.match(r.actions[0], /7 representation item\(s\) were dropped/);
    assert.match(r.actions[0], /7 IfcWindow/);
  });

  it('surfaces oversized-ref drops as their own actionable line', () => {
    const r = buildLoadReport(model({ diagnostics: diag({ oversizedRefDrops: 4 }) }));
    assert.equal(r.actions.length, 1);
    assert.match(r.actions[0], /4 content-hash reference\(s\) were skipped/);
  });

  it('reports every category at once when several are nonzero (categories do not suppress each other)', () => {
    const r = buildLoadReport(
      model({
        diagnostics: diag({
          totalCsgFailures: 1,
          productsWithFailures: 1,
          silentNoOps: 1,
          totalUnsupportedItems: 1,
          unsupportedItemsByType: [{ reason: 'IfcDoor', count: 1 }],
          oversizedRefDrops: 1,
        }),
      }),
    );
    assert.equal(r.actions.length, 4);
  });

  it('notes fast-mode small-cut skipping as an approximation-setting action, independent of diagnostics', () => {
    const r = buildLoadReport(model({ diagnostics: diag(), skipSmallCuts: true }));
    assert.equal(r.actions.length, 1);
    assert.match(r.actions[0], /fast geometry mode/);
    assert.equal(r.isClean, false, 'an approximation warning means the report is not quiet');
  });

  it('notes the lowest tessellation tier as an approximation-setting action', () => {
    const r = buildLoadReport(model({ diagnostics: diag(), tessellationTier: 'lowest' }));
    assert.equal(r.actions.length, 1);
    assert.match(r.actions[0], /lowest tessellation tier/);
  });

  it('promotes worstHosts to affected entities with a resolved globalId (productId + idOffset)', () => {
    const r = buildLoadReport(
      model({
        idOffset: 1000,
        diagnostics: diag({
          worstHosts: [{ productId: 42, ifcType: 'IfcWall', openings: 2, csgFailures: 1 }],
        }),
      }),
    );
    assert.equal(r.affectedEntities.length, 1);
    assert.equal(r.affectedEntities[0].productId, 42);
    assert.equal(r.affectedEntities[0].globalId, 1042);
    assert.equal(r.affectedEntities[0].ifcType, 'IfcWall');
  });

  it('marks a worst-host renderable only when a bbox was captured', () => {
    const r = buildLoadReport(
      model({
        diagnostics: diag({
          worstHosts: [
            { productId: 1, ifcType: 'IfcWall', openings: 1, csgFailures: 1, bbox: { min: [0, 0, 0], max: [1, 1, 1] } },
            { productId: 2, ifcType: 'IfcWall', openings: 1, csgFailures: 1 },
          ],
        }),
      }),
    );
    assert.equal(r.affectedEntities[0].renderable, true);
    assert.equal(r.affectedEntities[1].renderable, false);
  });

  it('never invents an affected entity from unsupportedItemsByType (no identity in the contract)', () => {
    const r = buildLoadReport(
      model({
        diagnostics: diag({
          totalUnsupportedItems: 9,
          unsupportedItemsByType: [{ reason: 'IfcWindow', count: 9 }],
        }),
      }),
    );
    assert.deepEqual(r.affectedEntities, []);
  });
});

describe('omitted type records (#8341)', () => {
  it('carries a known count and stops a clean CSG report from reading as clean', () => {
    const r = buildLoadReport(model({ diagnostics: diag(), omittedTypeRecords: 2 }));
    assert.equal(r.omittedTypeRecords, 2);
    assert.equal(r.isClean, false);
  });

  it('keeps a 0 or unknown count out of the way: a clean load stays clean', () => {
    assert.equal(buildLoadReport(model({ diagnostics: diag(), omittedTypeRecords: 0 })).isClean, true);
    const unknown = buildLoadReport(model({ diagnostics: diag() }));
    assert.equal(unknown.omittedTypeRecords, undefined);
    assert.equal(unknown.isClean, true);
  });

  it('exports the count in the JSON report', () => {
    const json = buildLoadReportJSON([buildLoadReport(model({ omittedTypeRecords: 4 }))]);
    assert.equal((json.models as Array<Record<string, unknown>>)[0].omittedTypeRecords, 4);
  });
});

describe('mixed project units (#14566)', () => {
  const mixedProjectUnits = [{ kind: 'length' as const, units: ['m', 'mm'], drawn: 'm' }];

  it('stops a clean CSG report from reading as clean, and goes into the JSON report', () => {
    const r = buildLoadReport(model({ diagnostics: diag(), mixedProjectUnits }));
    assert.equal(r.isClean, false);
    const json = buildLoadReportJSON([r]);
    assert.deepEqual((json.models as Array<Record<string, unknown>>)[0].mixedProjectUnits, mixedProjectUnits);
  });

  it('keeps a load without any clean', () => {
    assert.equal(buildLoadReport(model({ diagnostics: diag(), mixedProjectUnits: [] })).isClean, true);
    assert.deepEqual(buildLoadReport(model({ diagnostics: diag() })).mixedProjectUnits, []);
  });
});

describe('buildLoadReports', () => {
  it('builds one report per model, in map order', () => {
    const models = new Map([
      ['a', model({ id: 'a', name: 'a.ifc' })],
      ['b', model({ id: 'b', name: 'b.ifc', diagnostics: diag({ totalCsgFailures: 1, productsWithFailures: 1 }) })],
    ]);
    const reports = buildLoadReports(models);
    assert.equal(reports.length, 2);
    assert.equal(reports[0].modelId, 'a');
    assert.equal(reports[1].modelId, 'b');
  });
});

describe('buildLoadReportJSON', () => {
  it('serializes every report field, including unavailable diagnostics as null (not omitted)', () => {
    const r = buildLoadReport(model({ diagnostics: undefined }));
    const json = buildLoadReportJSON([r]);
    const models = json.models as Array<Record<string, unknown>>;
    assert.equal(models.length, 1);
    assert.equal(models[0].diagnosticsAvailable, false);
    assert.equal(models[0].diagnostics, null);
    assert.ok(typeof json.generatedAt === 'string');
  });
});

// #9268: a budget-only load has missing geometry, even without CSG/unsupported drops.
it('issue 9268 budget-only report is actionable and identifies unrenderable products', () => {
  const refusal = { budget: 'walk Items members', limit: 4, reached: 5, sourceId: 170,
    productId: 100, productType: 'IfcWall', GlobalId: 'wall-guid' };
  const report = buildLoadReport(model({ idOffset: 1_000_000,
    diagnostics: diag({ totalBudgetRefusals: 20, budgetRefusals: [refusal, refusal] }) }));
  assert.equal(report.isClean, false);
  assert.equal(report.actions.length, 1);
  assert.match(report.actions[0], /20 work budget refusal.*missing or incomplete/);
  assert.deepEqual(report.affectedEntities, [{ productId: 100, globalId: 1_000_100,
    ifcType: 'IfcWall', csgFailures: 0, openings: 0, renderable: false,
    budgetRefusals: [{ budget: 'walk Items members', limit: 4, reached: 5, sourceId: 170 }] }]);
  const unknown = buildLoadReport(model({ diagnostics: diag({ totalBudgetRefusals: 1 }) }));
  assert.equal(unknown.isClean, false, 'count alone must never read as clean');
  assert.deepEqual(unknown.affectedEntities, []);
});

it('issue 15111 identifies the opening work limit on the affected slab', () => {
  const detail = { budget: 'incidence work per element', limit: 8_388_608, reached: 8_388_609, sourceId: 22 };
  const report = buildLoadReport(model({ diagnostics: diag({
    schemaVersion: 7, totalCsgFailures: 1, productsWithFailures: 1,
    worstHosts: [{ productId: 22, ifcType: 'IfcSlab', openings: 144, csgFailures: 1 }],
    totalBudgetRefusals: 1,
    budgetRefusals: [{ ...detail, productId: 22, productType: 'IfcSlab', GlobalId: 'slab' }],
  }) }));
  assert.equal(report.affectedEntities.length, 1);
  const [slab] = report.affectedEntities;
  assert.equal(slab.csgFailures, 1);
  assert.deepEqual(slab.budgetRefusals, [detail]);
  assert.ok(report.actions.some(action => /work budget refusal.*openings/.test(action)));
});

// #9268 review: a host that failed CSG and was also refused by a budget keeps both facts.
it('issue 9268 keeps a budget refusal on the CSG row of the same product', () => {
  const refusal = (sourceId: number) => ({ budget: 'logical mapped attempts', limit: 3, reached: 4, sourceId,
    productId: 42, productType: 'IfcWall', GlobalId: null });
  const report = buildLoadReport(model({ diagnostics: diag({
    worstHosts: [{ productId: 42, ifcType: 'IfcWall', openings: 2, csgFailures: 1, firstFailureLabel: 'KernelError' }],
    // A repeat collapses; source #8 is a distinct refusal from #80.
    totalBudgetRefusals: 3, budgetRefusals: [refusal(80), refusal(80), refusal(8)] }) }));
  assert.equal(report.affectedEntities.length, 1, 'one row per product');
  const [row] = report.affectedEntities;
  assert.equal(row.csgFailures, 1);
  assert.equal(row.firstFailureLabel, 'KernelError', 'the CSG fact keeps its own field');
  assert.deepEqual(row.budgetRefusals, [
    { budget: 'logical mapped attempts', limit: 3, reached: 4, sourceId: 80 },
    { budget: 'logical mapped attempts', limit: 3, reached: 4, sourceId: 8 },
  ]);
});

// #16102: a solid drawn as far as its line goes is drawn, so it is no work-budget refusal.
describe('elements drawn shorter than authored', () => {
  const shorter = (productId: number | null, sourceId: number) => ({
    budget: 'length in mm of a sectioned solid on its line', limit: 5000, reached: 5020, sourceId,
    productId, productType: productId === null ? null : 'IfcBeam', GlobalId: null });
  const work = { budget: 'walk Items members', limit: 4, reached: 5, sourceId: 9,
    productId: 3, productType: 'IfcWall', GlobalId: null };

  it('counts each element once, apart from the work budgets', () => {
    const r = buildLoadReport(model({ diagnostics: diag({ totalBudgetRefusals: 4,
      budgetRefusals: [shorter(null, 7), work, shorter(5, 7), shorter(5, 8)] }) }));
    assert.deepEqual(r.drawnShorter, { elements: 2, unlisted: 0 });
    assert.equal(r.actions.length, 1);
    assert.match(r.actions[0], /^1 work budget refusal/);
    assert.equal(r.isClean, false);
  });

  it('is an issue of its own, without a work-budget line', () => {
    const r = buildLoadReport(model({ diagnostics: diag({ totalBudgetRefusals: 1, budgetRefusals: [shorter(5, 7)] }) }));
    assert.deepEqual(r.actions, []);
    assert.equal(r.isClean, false);
    assert.equal(r.affectedEntities[0].ifcType, 'IfcBeam');
    assert.deepEqual((buildLoadReportJSON([r]).models as Array<Record<string, unknown>>)[0].drawnShorter,
      { elements: 1, unlisted: 0 });
  });

  it('claims an unlisted entry as a work refusal only where it cannot be another', () => {
    const sixteen = Array.from({ length: 16 }, (_, i) => shorter(i + 1, 7));
    const full = buildLoadReport(model({ diagnostics: diag({ totalBudgetRefusals: 21, budgetRefusals: [...sixteen, work] }) }));
    assert.deepEqual(full.drawnShorter, { elements: 16, unlisted: 4 });
    assert.match(full.actions[0], /^1 work budget refusal/);
    const known = buildLoadReport(model({ diagnostics: diag({ totalBudgetRefusals: 21, budgetRefusals: [shorter(1, 7), work] }) }));
    assert.deepEqual(known.drawnShorter, { elements: 1, unlisted: 0 });
    assert.match(known.actions[0], /^20 work budget refusal/);
  });
});
