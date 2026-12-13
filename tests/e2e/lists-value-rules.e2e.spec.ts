/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #6190: a Lists-only predicate authored in the shared Rules editor on a real
 * authored IFC (Archicad AC20-FZK-Haus). Created and saved through the Lists
 * panel, the page reloaded, the saved list reopened in the editor, then run on
 * one model and again after a second model is added.
 */

import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ListDefinition } from '../../packages/lists/src/types.js';

const STORE = '__ifc_lite_viewer_store__';
const FIXTURE = 'tests/models/ara3d/AC20-FZK-Haus.ifc';
const INSTANCED_FIXTURE = 'tests/models/ara3d/C20-Institute-Var-2.ifc';
const LIST = 'Ground floor elements';
/** FZK-Haus's two storeys; the rule keeps what the ground floor directly contains. */
const KEPT = 'Erdgeschoss';
const EXCLUDED = 'Dachgeschoss';

type Store = {
  entityIndex: { byType: Map<string, number[]> };
  entities: { getName(id: number): string };
  spatialHierarchy: { elementToStorey: Map<number, number> };
};
type Api = { getState(): {
  models: Map<string, { geometryResult?: {
    meshes: Array<{ expressId: number }>;
    instancedGeometryHashes?: Map<number, bigint>;
    totalTriangles: number;
  }; ifcDataStore: Store | null; loadState?: string; geometryRestorePending?: boolean }>;
  /** A single loaded model may keep its store on this legacy slot only. */
  ifcDataStore: Store | null;
  loading: boolean;
  geometryStreamingActive: boolean;
  listDefinitions: Array<{ name: string; groups: unknown; unreadableConditions?: unknown[] }>;
  listResult: { rows: Array<{ modelId: string; entityId: number }> } | null;
  selectedEntityIds: Set<number>;
  addListDefinition(definition: ListDefinition): void;
  setListPanelVisible(visible: boolean): void;
} };

type ReopenWindow = {
  __IFC_LITE_LOAD_TRACE__?: { latest(): {
    start: number;
    attrs?: { loadPath?: string; cacheTier?: string };
    spans: Array<{ name: string; end: number | null; attrs?: { storage?: string; outcome?: string } }>;
  } | undefined };
  __ifc_lite_render_frame__?: () => { timestamp: number; drawCalls?: number } | null;
};

async function waitForModels(page: Page, count: number) {
  await page.waitForFunction(([key, n]) => {
    const state = (globalThis as unknown as Record<string, Api>)[key]?.getState();
    // A direct OPFS reopen can render the whole model with an empty CPU mesh
    // array. Federated imports can also publish atomically without loadState.
    return !!state && !state.loading && !state.geometryStreamingActive && state.models.size === n
      && [...state.models.values()].every(model => (model.loadState ?? 'complete') === 'complete'
        && !model.geometryRestorePending && !!model.ifcDataStore);
  }, [STORE, count] as const, { timeout: 180_000 });
}

test('Lists model readiness waits for parsed IFC after geometry (#6291)', async ({ page }) => {
  await page.goto('about:blank');
  await page.evaluate((key) => {
    const probe = { polls: 0 };
    const state = {
      loading: false,
      geometryStreamingActive: false,
      models: new Map([['model', {
        loadState: 'complete', geometryResult: { meshes: [], totalTriangles: 12 }, ifcDataStore: null as Store | null,
      }]]),
    };
    (globalThis as Record<string, unknown>).__listReadinessProbe = probe;
    (globalThis as Record<string, unknown>)[key] = { getState: () => { probe.polls++; return state; } };
  }, STORE);

  let ready = false;
  const pending = waitForModels(page, 1).then(() => { ready = true; });
  await page.waitForFunction(() =>
    ((globalThis as Record<string, unknown>).__listReadinessProbe as { polls: number }).polls > 0);
  await page.waitForTimeout(100);
  expect(ready, 'geometry alone must not mark a model ready for Lists').toBe(false);

  await page.evaluate((key) => {
    const api = (globalThis as unknown as Record<string, Api>)[key];
    api.getState().models.get('model')!.ifcDataStore = {} as Store;
  }, STORE);
  await pending;
  expect(ready, 'completed GPU geometry needs only its parsed IFC store for Lists').toBe(true);
});

test('Lists run waits for fresh two-model rows after a prior one-model result (#6291)', async ({ page }) => {
  await page.setContent(`<button>Run list ${LIST}</button>`);
  await page.evaluate((key) => {
    const probe = { polls: 0 };
    const state = { listResult: { rows: [{ modelId: 'first', entityId: 1 }] } };
    (globalThis as Record<string, unknown>).__listResultProbe = probe;
    (globalThis as Record<string, unknown>)[key] = { getState: () => { probe.polls++; return state; } };
  }, STORE);

  let ready = false;
  const pending = runAndReadRows(page, 2).then((rows) => { ready = true; return rows; });
  await page.waitForFunction(() =>
    ((globalThis as Record<string, unknown>).__listResultProbe as { polls: number }).polls > 0);
  await page.waitForTimeout(100);
  expect(ready, 'the previous one-model result must not satisfy the new run').toBe(false);

  await page.evaluate((key) => {
    const api = (globalThis as unknown as Record<string, Api>)[key];
    api.getState().listResult!.rows.push({ modelId: 'second', entityId: 2 });
  }, STORE);
  expect(new Set((await pending).map((row) => row.modelId))).toEqual(new Set(['first', 'second']));
});

async function openFirstModel(page: Page) {
  await page.waitForFunction((key) => !!(globalThis as Record<string, unknown>)[key], STORE, { timeout: 120_000 });
  await page.locator('#file-input-open').setInputFiles(join(process.cwd(), FIXTURE));
  await waitForModels(page, 1);
  await page.evaluate((key) => (globalThis as unknown as Record<string, Api>)[key].getState().setListPanelVisible(true), STORE);
}

async function snap(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(name);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

async function runAndReadRows(page: Page, expectedModels: number) {
  await page.getByRole('button', { name: `Run list ${LIST}` }).click();
  await page.waitForFunction(([key, count]) => {
    const rows = (globalThis as unknown as Record<string, Api>)[key as string].getState().listResult?.rows ?? [];
    return rows.length > 0 && new Set(rows.map((row) => row.modelId)).size === count;
  }, [STORE, expectedModels] as const, { timeout: 60_000 });
  return page.evaluate((key) => (globalThis as unknown as Record<string, Api>)[key].getState().listResult!.rows
    .map(({ modelId, entityId }) => ({ modelId, entityId })), STORE);
}

test('a saved exact-Container List value rule is created, reopened and run on one and two authored models (#6190)', async ({ page }, testInfo) => {
  test.skip(!existsSync(join(process.cwd(), FIXTURE)), `${FIXTURE} missing — run \`pnpm fixtures\``);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/?perfTrace=1');
  await openFirstModel(page);
  const storeys = await page.evaluate((key) => {
    const state = (globalThis as unknown as Record<string, Api>)[key].getState();
    const store = [...state.models.values()][0]?.ifcDataStore ?? state.ifcDataStore;
    if (!store) throw new Error('no parsed store after load');
    return (store.entityIndex.byType.get('IFCBUILDINGSTOREY') ?? []).map((id) => store.entities.getName(id)).sort();
  }, STORE);
  expect(storeys, 'the authored file has both storeys').toEqual([EXCLUDED, KEPT]);

  // Create: name, a Name column, and a List value rule on the exact Container level.
  await page.getByRole('button', { name: 'New list', exact: true }).first().click();
  await page.getByPlaceholder('List name…').fill(LIST);
  await page.getByRole('button', { name: 'Name', exact: true }).first().click();
  await page.getByRole('button', { name: 'Add rule' }).click();
  await page.getByRole('menuitem', { name: 'List value', exact: true }).click();
  await expect(page.getByLabel('List value source')).toHaveValue('spatial');
  await expect(page.getByLabel('Spatial level')).toHaveValue('Building');
  await page.getByLabel('Spatial level').selectOption('Container');
  await page.getByPlaceholder('Container name').fill(KEPT);
  await snap(page, testInfo, 'lists-value-rule-authored.png');
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  const saved = await page.evaluate((key) => (globalThis as unknown as Record<string, Api>)[key].getState().listDefinitions, STORE);
  expect(saved.find((list) => list.name === LIST)?.groups).toEqual([{ combinator: 'AND', rules: [
    { kind: 'listCondition', source: 'spatial', propertyName: 'Container', operator: 'equals', value: KEPT },
  ] }]);

  // #12980: finish the OPFS write before reloading so this exercises GPU-only
  // reopen rather than an ordinary cold parse. The list comes from localStorage.
  const snapshot = await page.waitForFunction(() => (globalThis as ReopenWindow).__IFC_LITE_LOAD_TRACE__?.latest()?.spans
    .find(span => span.name === 'cache.writeSceneSnapshot' && span.end !== null && span.attrs?.storage === 'opfs')?.attrs?.outcome,
  null, { timeout: 120_000 });
  expect(await snapshot.jsonValue()).toBe('written');
  await page.reload();
  await openFirstModel(page);
  await page.waitForFunction(() => {
    const viewer = globalThis as ReopenWindow;
    const load = viewer.__IFC_LITE_LOAD_TRACE__?.latest();
    const frame = viewer.__ifc_lite_render_frame__?.();
    return Boolean(load && frame && frame.timestamp >= load.start && (frame.drawCalls ?? 0) > 0);
  }, null, { timeout: 120_000 });
  const reopened = await page.evaluate(key => {
    const viewer = globalThis as unknown as ReopenWindow & Record<string, Api>;
    const [model] = viewer[key].getState().models.values();
    return {
      tier: viewer.__IFC_LITE_LOAD_TRACE__?.latest()?.attrs?.cacheTier,
      path: viewer.__IFC_LITE_LOAD_TRACE__?.latest()?.attrs?.loadPath,
      loadState: model.loadState,
      meshes: model.geometryResult?.meshes.length,
      triangles: model.geometryResult?.totalTriangles,
    };
  }, STORE);
  expect(reopened).toMatchObject({ tier: 'opfs', path: 'cache', loadState: 'complete', meshes: 0 });
  expect(reopened.triangles).toBeGreaterThan(0);
  await page.getByRole('button', { name: `Edit list ${LIST}` }).click();
  await expect(page.getByLabel('List value source')).toHaveValue('spatial');
  await expect(page.getByLabel('Spatial level')).toHaveValue('Container');
  await expect(page.getByPlaceholder('Container name')).toHaveValue(KEPT);
  await page.getByLabel('List value source').scrollIntoViewIfNeeded();
  await snap(page, testInfo, 'lists-value-rule-reopened.png');
  await page.getByRole('button', { name: 'Cancel', exact: true }).first().click();

  // One model.
  const one = await runAndReadRows(page, 1);
  const [firstId] = new Set(one.map((row) => row.modelId));
  expect(new Set(one.map((row) => row.modelId)).size).toBe(1);
  // Every kept element sits on the ground floor, and upper-floor elements exist but were dropped.
  const sides = await page.evaluate(([key, ids, kept, excluded]) => {
    const state = (globalThis as unknown as Record<string, Api>)[key as string].getState();
    const store = [...state.models.values()][0]?.ifcDataStore ?? state.ifcDataStore;
    if (!store) throw new Error('no parsed store');
    const storeyOf = (id: number) => store.entities.getName(store.spatialHierarchy.elementToStorey.get(id) ?? 0);
    return {
      keptOnGround: (ids as number[]).filter((id) => storeyOf(id) === kept).length,
      upper: [...store.spatialHierarchy.elementToStorey.keys()].filter((id) => storeyOf(id) === excluded).length,
      upperKept: (ids as number[]).filter((id) => storeyOf(id) === excluded).length,
    };
  }, [STORE, one.map((row) => row.entityId), KEPT, EXCLUDED] as const);
  expect(sides.keptOnGround, 'every row is on the ground floor').toBe(one.length);
  expect(sides.upper, 'the upper floor has elements to exclude').toBeGreaterThan(0);
  expect(sides.upperKept).toBe(0);
  await snap(page, testInfo, 'lists-value-rule-one-model.png');

  // Two models: a second copy of the authored file.
  const copy = join(tmpdir(), 'AC20-FZK-Haus copy.ifc');
  copyFileSync(join(process.cwd(), FIXTURE), copy);
  await page.locator('#file-input-add').setInputFiles(copy);
  await waitForModels(page, 2);
  const alignmentNotice = page.locator('[role="alert"] button').first();
  if (await alignmentNotice.isVisible()) await alignmentNotice.click();
  await page.getByRole('button', { name: 'Back to lists' }).first().click();
  const two = await runAndReadRows(page, 2);
  const perModel = new Map<string, number>();
  for (const row of two) perModel.set(row.modelId, (perModel.get(row.modelId) ?? 0) + 1);
  expect(perModel.size, 'rows come from both models').toBe(2);
  expect([...perModel.values()], 'each copy keeps the same rows as the single model').toEqual([one.length, one.length]);
  expect(perModel.get(firstId)).toBe(one.length);
  await snap(page, testInfo, 'lists-value-rule-two-models.png');
  testInfo.annotations.push({ type: 'rows', description: `one=${one.length}; excludedUpper=${sides.upper}; two=${JSON.stringify([...perModel.values()])}` });
});

test('a schedule row selects flat and GPU-instanced doors in the IFC fixture (#11154)', async ({ page }, testInfo) => {
  test.skip(!existsSync(INSTANCED_FIXTURE), `${INSTANCED_FIXTURE} missing — run pnpm fixtures`);
  const definition: ListDefinition = {
    id: 'doors', name: 'Doors', createdAt: 0, updatedAt: 0, entityTypes: [],
    columns: [{ id: 'class', source: 'attribute', propertyName: 'Class' }],
    groups: [{ combinator: 'AND', rules: [
      { kind: 'listCondition', source: 'attribute', propertyName: 'Class', operator: 'equals', value: 'IfcDoor' },
    ] }],
    grouping: { columnId: 'class', sumColumnIds: [], view: 'schedule' },
  };
  await page.goto('/');
  await page.waitForFunction((key) => !!(globalThis as Record<string, unknown>)[key], STORE);
  await page.locator('#file-input-open').setInputFiles(INSTANCED_FIXTURE);
  await page.waitForFunction((key) => {
    const globals = globalThis as unknown as Record<string, Api> & {
      __ifc_lite_render_frame__?: () => { instancedDrawn?: number } | null;
    };
    const s = globals[key].getState();
    return !s.loading && [...s.models.values()].some((model) => model.ifcDataStore)
      && (globals.__ifc_lite_render_frame__?.()?.instancedDrawn ?? 0) > 0;
  }, STORE, { timeout: 120_000 });
  const expected = await page.evaluate(([key, list]) => {
    const s = (globalThis as unknown as Record<string, Api>)[key].getState();
    s.addListDefinition(list);
    s.setListPanelVisible(true);
    const model = [...s.models.values()][0];
    const ids = model.ifcDataStore!.entityIndex.byType.get('IFCDOOR') ?? [];
    const flat = new Set(model.geometryResult?.meshes.map((mesh) => mesh.expressId));
    const instanced = model.geometryResult?.instancedGeometryHashes;
    return {
      visible: ids.filter((id) => flat.has(id) || instanced?.has(id)).sort((a, b) => a - b),
      flat: ids.filter((id) => flat.has(id)).length,
      instanced: ids.filter((id) => instanced?.has(id)).length,
    };
  }, [STORE, definition] as const);
  expect(expected.flat).toBeGreaterThan(0);
  expect(expected.instanced).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Run list Doors' }).click();
  await expect(page.getByRole('button', { name: 'Showing visible objects only' })).toBeVisible();
  await page.getByRole('button', { name: `IfcDoor ${expected.visible.length}`, exact: true }).press('Enter', { timeout: 10_000 });
  const selected = await page.evaluate((key) => [...(globalThis as unknown as Record<string, Api>)[key].getState().selectedEntityIds].sort((a, b) => a - b), STORE);
  expect(selected).toEqual(expected.visible);
  testInfo.annotations.push({ type: 'selection', description: `${selected.length} doors (${expected.flat} flat, ${expected.instanced} instanced)` });
  await snap(page, testInfo, 'instanced-schedule-selection.png');
});
