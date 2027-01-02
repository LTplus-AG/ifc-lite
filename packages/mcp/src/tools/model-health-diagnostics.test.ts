/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Diagnostics summary ordering, clean-vs-unavailable distinction, and
 * `model_audit` geometry coverage reporting (#16210 Repair 2).
 */

import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GeometryProcessor, type GeometryDiagnostics } from '@ifc-lite/geometry';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fullScope } from '../auth/scope.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from '../context.js';
import { ToolErrorCode } from '../errors.js';
import { loadIfcModel } from '../loader.js';
import type { CallToolResult } from '../protocol/index.js';
import { buildDefaultToolRegistry } from './index.js';

const wasmPath = new URL('../../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url);

function cutProxyIfc(operatorToken: string): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('cut-proxy.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'Proj',$,$,$,$,(#20),#30);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#25,$);
#25=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#23=IFCDIRECTION((0.,0.,1.));
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40=IFCLOCALPLACEMENT($,#25);
#9=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,3.);
#10=IFCAXIS2PLACEMENT3D(#22,$,$);
#12=IFCEXTRUDEDAREASOLID(#9,#10,#23,2.5);
#13=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.5);
#14=IFCCARTESIANPOINT((0.,0.,-0.5));
#15=IFCAXIS2PLACEMENT3D(#14,$,$);
#16=IFCEXTRUDEDAREASOLID(#13,#15,#23,3.5);
#17=IFCBOOLEANRESULT(${operatorToken},#12,#16);
#18=IFCSHAPEREPRESENTATION(#20,'Body','CSG',(#17));
#19=IFCPRODUCTDEFINITIONSHAPE($,$,(#18));
#21=IFCBUILDINGELEMENTPROXY('0Proxy0000000000000021',$,'CutProxy',$,$,#40,#19,$,$);
ENDSEC;
END-ISO-10303-21;
`;
}

function sampleFailureDiagnostics(): GeometryDiagnostics {
  return {
    schemaVersion: 7,
    totalCsgFailures: 1,
    productsWithFailures: 1,
    hostsWithOpenings: 0,
    classification: { rectangular: 0, diagonal: 0, nonRectangular: 0, total: 0 },
    failuresByReason: [{ reason: 'UnknownBooleanOperator', count: 1 }],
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
  };
}

let root: string;
let ctx: ToolContext;

function textOf(result: CallToolResult): string {
  return result.content.map((c) => ('text' in c ? c.text : '')).join('\n');
}

async function runTool(name: string, input: Record<string, unknown>) {
  const tool = buildDefaultToolRegistry().get(name);
  if (!tool) throw new Error(`Missing tool ${name}`);
  return tool.handler(input, ctx);
}

beforeAll(async () => {
  if (!existsSync(wasmPath)) return;
  const runtime = await import('@ifc-lite/wasm');
  runtime.initSync({ module: readFileSync(wasmPath) });
});

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'mcp-health-diag-')));
  ctx = {
    registry: new InMemoryModelRegistry(),
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [root] },
  };
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const model of ctx.registry.list()) model.backend.dispose();
  await rm(root, { recursive: true, force: true });
});

describe('model_diagnose_geometry summary and status contract', () => {
  it('puts totalCsgFailures and failure reasons ahead of filtered worstHosts counts', async () => {
    const filePath = join(root, 'broken-cut.ifc');
    await writeFile(filePath, cutProxyIfc("'DIFFERENCE'"), 'utf-8');
    ctx.registry.add(await loadIfcModel(filePath, { modelId: 'cut' }));

    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'ensureExtras').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'getApi').mockReturnValue({} as unknown as ReturnType<GeometryProcessor['getApi']>);
    vi.spyOn(GeometryProcessor.prototype, 'diagnoseGeometry').mockReturnValue(sampleFailureDiagnostics());

    const unfiltered = await runTool('model_diagnose_geometry', {});
    const unfilteredText = textOf(unfiltered);
    const failurePos = unfilteredText.indexOf('1 CSG failure');
    const reasonPos = unfilteredText.indexOf('UnknownBooleanOperator: 1');
    const hostPos = unfilteredText.indexOf('worst-host');
    expect(failurePos).toBeGreaterThan(-1);
    expect(reasonPos).toBeGreaterThan(failurePos);
    expect(hostPos).toBeGreaterThan(reasonPos);
    expect(unfiltered.structuredContent).toMatchObject({
      status: 'issues_found',
      totalCsgFailures: 1,
      productsWithFailures: 1,
      failuresByReason: [{ reason: 'UnknownBooleanOperator', count: 1 }],
      worstHostMatches: 0,
      filtered: false,
      reportOmitted: false,
      diagnostics: { totalCsgFailures: 1, worstHosts: [] },
    });

    const filtered = await runTool('model_diagnose_geometry', { type: 'IfcWall' });
    const filteredText = textOf(filtered);
    expect(filteredText.indexOf('1 CSG failure')).toBeGreaterThan(-1);
    expect(filteredText.indexOf('UnknownBooleanOperator: 1')).toBeLessThan(filteredText.indexOf('Filtered worst-host list: 0'));
    expect(filtered.structuredContent).toMatchObject({
      status: 'issues_found',
      totalCsgFailures: 1,
      worstHostMatches: 0,
      filtered: true,
    });
  });

  it('distinguishes a completed empty pass from unavailable or failed diagnostics', async () => {
    const filePath = join(root, 'clean-cut.ifc');
    await writeFile(filePath, cutProxyIfc('.DIFFERENCE.'), 'utf-8');
    ctx.registry.add(await loadIfcModel(filePath, { modelId: 'clean' }));

    // 1. Engine uninitialized -> UNSUPPORTED_OPERATION, never a clean bill of health.
    const initSpy = vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    const extrasSpy = vi.spyOn(GeometryProcessor.prototype, 'ensureExtras').mockResolvedValue(undefined);
    const apiSpy = vi.spyOn(GeometryProcessor.prototype, 'getApi').mockReturnValue(null);
    await expect(runTool('model_diagnose_geometry', {})).rejects.toMatchObject({
      code: ToolErrorCode.UNSUPPORTED_OPERATION,
      message: expect.stringMatching(/unavailable/i),
    });

    // 2. Engine init failure -> UNSUPPORTED_OPERATION.
    initSpy.mockRejectedValueOnce(new Error('wasm missing'));
    await expect(runTool('model_diagnose_geometry', {})).rejects.toMatchObject({
      code: ToolErrorCode.UNSUPPORTED_OPERATION,
      message: expect.stringMatching(/unavailable.*wasm missing/i),
    });

    // 3. Runtime error inside diagnoseGeometry -> INTERNAL_ERROR.
    apiSpy.mockReturnValue({} as unknown as ReturnType<GeometryProcessor['getApi']>);
    const diagSpy = vi.spyOn(GeometryProcessor.prototype, 'diagnoseGeometry').mockImplementationOnce(() => {
      throw new Error('kernel trap');
    });
    await expect(runTool('model_diagnose_geometry', {})).rejects.toMatchObject({
      code: ToolErrorCode.INTERNAL_ERROR,
      message: expect.stringMatching(/failed.*kernel trap/i),
    });

    // 4. Verified initialized run returning undefined -> completed_no_diagnostics (not UNSUPPORTED_OPERATION).
    diagSpy.mockReturnValue(undefined);
    const completed = await runTool('model_diagnose_geometry', {});
    expect(completed.isError).toBeFalsy();
    expect(completed.structuredContent).toMatchObject({
      status: 'completed_no_diagnostics',
      totalCsgFailures: 0,
      productsWithFailures: 0,
      failuresByReason: [],
      worstHostMatches: 0,
      reportOmitted: true,
      diagnostics: null,
    });
    const text = textOf(completed);
    expect(text).toContain('0 CSG failures');
    expect(text).toMatch(/omits the report payload/i);
    expect(extrasSpy).toHaveBeenCalled();
  });

  it.skipIf(!existsSync(wasmPath))('reproduces #16210 on real WASM: quoted operator reports failure, valid operator completes without error', async () => {
    const brokenPath = join(root, 'real-broken.ifc');
    const validPath = join(root, 'real-valid.ifc');
    await writeFile(brokenPath, cutProxyIfc("'DIFFERENCE'"), 'utf-8');
    await writeFile(validPath, cutProxyIfc('.DIFFERENCE.'), 'utf-8');
    ctx.registry.add(await loadIfcModel(brokenPath, { modelId: 'broken' }));
    ctx.registry.add(await loadIfcModel(validPath, { modelId: 'valid' }));

    const broken = await runTool('model_diagnose_geometry', { model_id: 'broken' });
    expect(broken.structuredContent).toMatchObject({
      status: 'issues_found',
      totalCsgFailures: 1,
      failuresByReason: expect.arrayContaining([expect.objectContaining({ reason: 'UnknownBooleanOperator', count: 1 })]),
    });
    const brokenText = textOf(broken);
    expect(brokenText.indexOf('1 CSG failure')).toBeGreaterThan(-1);
    expect(brokenText.indexOf('UnknownBooleanOperator: 1')).toBeLessThan(brokenText.indexOf('worst-host'));

    const valid = await runTool('model_diagnose_geometry', { model_id: 'valid' });
    expect(valid.isError).toBeFalsy();
    expect(valid.structuredContent).toMatchObject({
      totalCsgFailures: 0,
      failuresByReason: [],
    });
  });
});

describe('model_audit geometry coverage reporting', () => {
  it('states when geometry is unchecked and points to model_diagnose_geometry', async () => {
    const filePath = join(root, 'audit-unchecked.ifc');
    await writeFile(filePath, cutProxyIfc("'DIFFERENCE'"), 'utf-8');
    ctx.registry.add(await loadIfcModel(filePath, { modelId: 'm' }));

    const audit = await runTool('model_audit', {});
    expect(textOf(audit)).toMatch(/geometry unchecked.*model_diagnose_geometry/i);
    expect(audit.structuredContent).toMatchObject({
      geometryCoverage: {
        checked: false,
        status: 'unchecked',
        recommendedTool: 'model_diagnose_geometry',
      },
    });
  });

  it('surfaces cached geometry failures for the same source revision and invalidates on pending edits', async () => {
    const filePath = join(root, 'audit-cached.ifc');
    await writeFile(filePath, cutProxyIfc("'DIFFERENCE'"), 'utf-8');
    const model = await loadIfcModel(filePath, { modelId: 'm' });
    ctx.registry.add(model);

    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'ensureExtras').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'getApi').mockReturnValue({} as unknown as ReturnType<GeometryProcessor['getApi']>);
    vi.spyOn(GeometryProcessor.prototype, 'diagnoseGeometry').mockReturnValue(sampleFailureDiagnostics());

    await runTool('model_diagnose_geometry', {});

    const audited = await runTool('model_audit', {});
    const auditedText = textOf(audited);
    expect(auditedText).toContain('1 CSG failure');
    expect(auditedText).toContain('UnknownBooleanOperator: 1');
    const payload = audited.structuredContent as {
      overall: number;
      scores: { structure: number; identity: number; dataQuality: number };
      issues: Array<{ category: string; rule: string; severity: string }>;
      geometryCoverage: Record<string, unknown>;
    };
    expect(payload.overall).toBe(
      Math.round((payload.scores.structure + payload.scores.identity + payload.scores.dataQuality) / 3),
    );
    expect(payload.geometryCoverage).toMatchObject({
      checked: true,
      status: 'issues_found',
      source: 'cached_model_diagnose_geometry',
      totalCsgFailures: 1,
      failuresByReason: [{ reason: 'UnknownBooleanOperator', count: 1 }],
    });
    expect(payload.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: 'geometry', rule: 'geometry-csg-failures', severity: 'error' }),
    ]));

    // Stage an unsaved edit: cached source geometry diagnostics no longer cover this revision.
    model.backend.ensureEditor();
    model.backend.getMutationView()!.setAttribute(21, 'Name', 'EditedProxy');
    const afterEdit = await runTool('model_audit', {});
    expect(textOf(afterEdit)).toMatch(/geometry unchecked due to unsaved edits/i);
    expect(afterEdit.structuredContent).toMatchObject({
      geometryCoverage: {
        checked: false,
        status: 'unchecked',
        recommendedTool: 'model_diagnose_geometry',
      },
    });
  });

  it('reports unattributed CSG failures without fabricating product entity counts', async () => {
    const filePath = join(root, 'audit-unattributed.ifc');
    await writeFile(filePath, cutProxyIfc("'DIFFERENCE'"), 'utf-8');
    ctx.registry.add(await loadIfcModel(filePath, { modelId: 'unattributed' }));

    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'ensureExtras').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'getApi').mockReturnValue({} as unknown as ReturnType<GeometryProcessor['getApi']>);
    vi.spyOn(GeometryProcessor.prototype, 'diagnoseGeometry').mockReturnValue({
      ...sampleFailureDiagnostics(),
      totalCsgFailures: 1,
      productsWithFailures: 0,
      failuresByReason: [{ reason: 'EmptyOperand', count: 1 }],
    });

    const diag = await runTool('model_diagnose_geometry', {});
    const diagText = textOf(diag);
    expect(diagText).toContain('1 unattributed CSG failure (EmptyOperand: 1)');
    expect(diagText).not.toMatch(/across\s+0\s+products?/i);
    expect(diag.structuredContent).toMatchObject({
      status: 'issues_found',
      totalCsgFailures: 1,
      productsWithFailures: 0,
      failuresByReason: [{ reason: 'EmptyOperand', count: 1 }],
    });

    const audited = await runTool('model_audit', {});
    const auditedText = textOf(audited);
    expect(auditedText).toContain('1 unattributed CSG failure (EmptyOperand: 1)');
    expect(auditedText).not.toMatch(/across\s+0\s+products?/i);
    const payload = audited.structuredContent as {
      issues: Array<{ category: string; rule: string; severity: string; message: string; entityCount?: number }>;
      geometryCoverage: { checked: boolean; status: string; totalCsgFailures: number; productsWithFailures: number; note: string };
    };
    expect(payload.geometryCoverage).toMatchObject({
      checked: true,
      status: 'issues_found',
      totalCsgFailures: 1,
      productsWithFailures: 0,
    });
    expect(payload.geometryCoverage.note).toContain('1 unattributed CSG failure (EmptyOperand: 1)');
    expect(payload.geometryCoverage.note).not.toMatch(/across\s+0\s+products?/i);
    const csgIssue = payload.issues.find((i) => i.rule === 'geometry-csg-failures');
    expect(csgIssue).toBeDefined();
    expect(csgIssue).toMatchObject({
      severity: 'error',
      category: 'geometry',
      rule: 'geometry-csg-failures',
    });
    expect(csgIssue?.message).toContain('1 unattributed CSG failure (EmptyOperand: 1)');
    expect(csgIssue?.message).not.toMatch(/across\s+0\s+products?/i);
    expect(csgIssue).not.toHaveProperty('entityCount');
  });

  it('reports unsaved edits pending in model_audit after a georeferencing-only edit', async () => {
    const filePath = join(root, 'audit-georef-edit.ifc');
    await writeFile(filePath, cutProxyIfc('.DIFFERENCE.'), 'utf-8');
    const model = await loadIfcModel(filePath, { modelId: 'georef' });
    ctx.registry.add(model);

    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'ensureExtras').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'getApi').mockReturnValue({} as unknown as ReturnType<GeometryProcessor['getApi']>);
    vi.spyOn(GeometryProcessor.prototype, 'diagnoseGeometry').mockReturnValue(sampleFailureDiagnostics());

    await runTool('model_diagnose_geometry', {});
    const beforeGeoref = await runTool('model_audit', {});
    expect(beforeGeoref.structuredContent).toMatchObject({
      geometryCoverage: { checked: true, status: 'issues_found' },
    });

    await runTool('georeferencing_write', {
      action: 'set',
      epsg: 2056,
      ProjectedCRS: { MapUnit: 'METRE' },
      MapConversion: { Eastings: 2600000, Northings: 1200000, OrthogonalHeight: 400 },
    });
    expect(model.backend.pendingOverlay()).toBeNull();
    expect(model.backend.hasPendingChanges()).toBe(true);

    await expect(runTool('model_diagnose_geometry', {})).rejects.toMatchObject({
      code: ToolErrorCode.INVALID_INPUT,
      message: expect.stringMatching(/save and load/i),
    });

    const afterGeoref = await runTool('model_audit', {});
    expect(textOf(afterGeoref)).toMatch(/geometry unchecked due to unsaved edits/i);
    expect(afterGeoref.structuredContent).toMatchObject({
      geometryCoverage: {
        checked: false,
        status: 'unchecked',
        note: expect.stringMatching(/unsaved edits pending.*save and reload/i),
        recommendedTool: 'model_diagnose_geometry',
      },
    });
  });

  it('omits entityCount on geometry-dropped-items and geometry-budget-refusals while preserving totals and silentNoOps host count', async () => {
    const filePath = join(root, 'audit-dropped-refusals.ifc');
    await writeFile(filePath, cutProxyIfc('.DIFFERENCE.'), 'utf-8');
    ctx.registry.add(await loadIfcModel(filePath, { modelId: 'dropped-refusals' }));

    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'ensureExtras').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'getApi').mockReturnValue({} as unknown as ReturnType<GeometryProcessor['getApi']>);
    vi.spyOn(GeometryProcessor.prototype, 'diagnoseGeometry').mockReturnValue({
      ...sampleFailureDiagnostics(),
      totalCsgFailures: 0,
      productsWithFailures: 0,
      failuresByReason: [],
      totalUnsupportedItems: 3,
      unsupportedItemsByType: [
        { reason: 'IfcTessellatedFaceSet', count: 2 },
        { reason: 'IfcBSplineSurfaceWithKnots', count: 1 },
      ],
      totalBudgetRefusals: 2,
      budgetRefusals: [
        {
          budget: 'logical mapped attempts',
          limit: 100,
          reached: 101,
          sourceId: 50,
          productId: null,
          productType: null,
          GlobalId: null,
        },
      ],
      silentNoOps: 2,
    });

    const diag = await runTool('model_diagnose_geometry', {});
    expect(diag.structuredContent).toMatchObject({
      status: 'issues_found',
      totalUnsupportedItems: 3,
      totalBudgetRefusals: 2,
      silentNoOps: 2,
    });

    const audited = await runTool('model_audit', {});
    const auditedText = textOf(audited);
    expect(auditedText).toContain('3 dropped representation items (IfcTessellatedFaceSet: 2, IfcBSplineSurfaceWithKnots: 1)');
    expect(auditedText).toContain('2 work-budget refusals');
    expect(auditedText).toContain('2 silent rectangular no-ops');

    const payload = audited.structuredContent as {
      issues: Array<{ category: string; rule: string; severity: string; message: string; entityCount?: number }>;
      geometryCoverage: {
        checked: boolean;
        status: string;
        source: string;
        totalCsgFailures: number;
        productsWithFailures: number;
        failuresByReason: Array<{ reason: string; count: number }>;
        totalUnsupportedItems?: number;
        unsupportedItemsByType?: Array<{ reason: string; count: number }>;
        totalBudgetRefusals?: number;
        silentNoOps?: number;
        note: string;
      };
    };
    expect(payload.geometryCoverage).toMatchObject({
      checked: true,
      status: 'issues_found',
      source: 'cached_model_diagnose_geometry',
      totalCsgFailures: 0,
      productsWithFailures: 0,
      failuresByReason: [],
      totalUnsupportedItems: 3,
      unsupportedItemsByType: [
        { reason: 'IfcTessellatedFaceSet', count: 2 },
        { reason: 'IfcBSplineSurfaceWithKnots', count: 1 },
      ],
      totalBudgetRefusals: 2,
      silentNoOps: 2,
    });
    expect(payload.geometryCoverage.note).toContain('3 dropped representation items (IfcTessellatedFaceSet: 2, IfcBSplineSurfaceWithKnots: 1)');
    expect(payload.geometryCoverage.note).toContain('2 work-budget refusals');
    expect(payload.geometryCoverage.note).toContain('2 silent rectangular no-ops');

    const droppedIssue = payload.issues.find((i) => i.rule === 'geometry-dropped-items');
    expect(droppedIssue).toBeDefined();
    expect(droppedIssue).toMatchObject({
      severity: 'warning',
      category: 'geometry',
      rule: 'geometry-dropped-items',
    });
    expect(droppedIssue?.entityCount).toBeUndefined();
    expect(droppedIssue).not.toHaveProperty('entityCount');
    expect(droppedIssue?.message).toContain('3 dropped representation items (IfcTessellatedFaceSet: 2, IfcBSplineSurfaceWithKnots: 1)');

    const refusalIssue = payload.issues.find((i) => i.rule === 'geometry-budget-refusals');
    expect(refusalIssue).toBeDefined();
    expect(refusalIssue).toMatchObject({
      severity: 'warning',
      category: 'geometry',
      rule: 'geometry-budget-refusals',
    });
    expect(refusalIssue?.entityCount).toBeUndefined();
    expect(refusalIssue).not.toHaveProperty('entityCount');
    expect(refusalIssue?.message).toContain('2 work-budget refusals');

    const silentNoOpIssue = payload.issues.find((i) => i.rule === 'geometry-silent-no-ops');
    expect(silentNoOpIssue).toBeDefined();
    expect(silentNoOpIssue).toMatchObject({
      severity: 'warning',
      category: 'geometry',
      rule: 'geometry-silent-no-ops',
      entityCount: 2,
    });
    expect(silentNoOpIssue?.message).toContain('2 silent rectangular no-ops');
  });
});
