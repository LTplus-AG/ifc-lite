/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-boot bundle isolation guards for guided tours (`lib/tours/registry`,
 * `controller`, `demo-kit`, `lib/layers/demo-stack` -> `@ifc-lite/ifcx`) and
 * section alignment (`lib/section/alignment-controller` -> `export-model-selection`).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { TOUR_REGISTRY, getTour } from './registry.js';
import { toolOfAnchor } from './anchors.js';
import { RIBBON_TOUR } from './tours/ribbon.js';
import { WELCOME_TOUR } from './tours/welcome.js';
import { resetTourState, useTourStore } from './tour-store.js';

const TOURS_DIR = dirname(fileURLToPath(import.meta.url));
const VIEWER_SRC = resolve(TOURS_DIR, '../..');

function staticValueImports(filePath: string): string[] {
  const kind = filePath.slice(-4) === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, false, kind);
  const specs: string[] = [];
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const clause = stmt.importClause;
      if (!clause) {
        specs.push(stmt.moduleSpecifier.text);
        continue;
      }
      if (clause.isTypeOnly) continue;
      const bindings = clause.namedBindings;
      const hasValueNamed = bindings && ts.isNamedImports(bindings) && bindings.elements.some((el) => !el.isTypeOnly);
      const hasNamespace = bindings && ts.isNamespaceImport(bindings);
      if (clause.name || hasNamespace || hasValueNamed) specs.push(stmt.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const clause = stmt.exportClause;
      if (!clause || ts.isNamespaceExport(clause) || clause.elements.some((el) => !el.isTypeOnly)) {
        specs.push(stmt.moduleSpecifier.text);
      }
    }
  }
  return specs;
}

const EAGER_TOUR_AND_SECTION_SURFACES = [
  'components/viewer/ribbon/RibbonSwitchNotice.tsx',
  'components/viewer/WelcomeFooterChips.tsx',
  'components/tours/TourInvite.tsx',
  'components/viewer/sidebar/PanelWindowMenu.tsx',
  'components/viewer/sidebar/ActivityBar.tsx',
  'components/ui/panel-header.tsx',
  'components/viewer/ViewportWelcomeCard.tsx',
  'components/viewer/PanelModelGate.tsx',
  'components/viewer/ribbon/tabs/RibbonExportGroup.tsx',
  'components/viewer/tools/sectionAddActions.ts',
  'components/viewer/tools/useSectionDistance.ts',
] as const;

const FORBIDDEN_EAGER_SPECIFIERS = new Set<string>([
  '@/lib/tours/registry',
  '@/lib/tours/controller',
  '@/lib/tours/tour-availability',
  '@/lib/tours/demo-kit',
  '@/lib/layers/demo-stack',
  '@ifc-lite/ifcx',
  '@/lib/section/alignment-controller',
  './export-model-selection',
]);

test('eager viewer chrome has zero static value imports of lazy tour or alignment runtimes', () => {
  const leaks: string[] = [];
  for (const rel of EAGER_TOUR_AND_SECTION_SURFACES) {
    for (const spec of staticValueImports(resolve(VIEWER_SRC, rel))) {
      const normalized = spec.replace(/\.(?:[jt]sx?|mjs|cjs)$/, '');
      if (FORBIDDEN_EAGER_SPECIFIERS.has(normalized)) {
        leaks.push(`${rel} -> ${spec}`);
      }
    }
  }
  assert.deepEqual(leaks, [], `Eager modules statically import lazy tour/alignment modules:\n${leaks.join('\n')}`);
});

test('boot-light PANEL_TOUR_META and versions match TOUR_REGISTRY definitions directly', async () => {
  const tourMetaPath = resolve(TOURS_DIR, 'tour-meta.ts');
  assert.equal(existsSync(tourMetaPath), true, 'Expected boot-light tour-meta.ts module');
  const { PANEL_TOUR_META, RIBBON_TOUR_VERSION, WELCOME_TOUR_VERSION } = await import('./tour-meta.js');

  assert.equal(RIBBON_TOUR.version, RIBBON_TOUR_VERSION);
  assert.equal(RIBBON_TOUR.panel, undefined);
  assert.equal(RIBBON_TOUR.prerequisites, undefined);
  assert.equal(RIBBON_TOUR.loadsSample, undefined);
  for (const step of RIBBON_TOUR.steps) {
    assert.equal(step.panel, undefined);
    assert.equal(step.anchor ? toolOfAnchor(step.anchor) : undefined, undefined);
  }

  assert.equal(WELCOME_TOUR.version, WELCOME_TOUR_VERSION);
  assert.equal(WELCOME_TOUR.panel, undefined);
  assert.equal(WELCOME_TOUR.loadsSample, true);
  const welcomePanels = WELCOME_TOUR.steps.map((s) => s.panel).filter(Boolean);
  assert.deepEqual(welcomePanels, ['properties']);
  for (const step of WELCOME_TOUR.steps) {
    assert.equal(step.anchor ? toolOfAnchor(step.anchor) : undefined, undefined);
  }

  const panelTours = TOUR_REGISTRY.filter((t) => t.panel !== undefined);
  assert.deepEqual(
    panelTours.map((t) => ({
      id: t.id,
      panel: t.panel,
      titleKey: `tours.title.${t.id}`,
      minutes: t.minutes,
      version: t.version,
      needsSamples: Boolean(t.loadsSample || t.prerequisites),
    })),
    [...PANEL_TOUR_META],
  );
  for (const tour of panelTours) {
    assert.ok(tour.prerequisites !== undefined, `${tour.id}: expected prerequisites`);
    for (const step of tour.steps) {
      assert.ok(step.panel === undefined || step.panel === tour.panel, `${tour.id}/${step.id}: unexpected step panel ${step.panel}`);
      assert.equal(step.anchor ? toolOfAnchor(step.anchor) : undefined, undefined, `${tour.id}/${step.id}: unexpected tool anchor`);
    }
  }
});

test('tour store holds activeAnchor and resets cleanly', () => {
  const clash = getTour('clash');
  assert.ok(clash);
  resetTourState();
  assert.equal(useTourStore.getState().activeAnchor, null);
});

test('alignment bridge cancels stale lazy imports on leave and catches callback errors', async () => {
  const bridgePath = resolve(VIEWER_SRC, 'lib/section/alignment-bridge.ts');
  assert.equal(existsSync(bridgePath), true, 'Expected boot-light alignment-bridge.ts module');
  const { createAlignmentBridge } = await import('../section/alignment-bridge.js');

  type BridgeController = {
    chooseAlignmentMode: () => void;
    leaveAlignmentMode: () => void;
    setAlignmentDistance: (distance: number) => Promise<void>;
  };

  let resolveLoad!: (ctrl: BridgeController) => void;
  let loadCount = 0;
  let chooseCalls = 0;
  let leaveCalls = 0;
  const distanceCalls: number[] = [];

  const bridge = createAlignmentBridge(() => {
    loadCount++;
    return new Promise<BridgeController>((resolvePromise) => {
      resolveLoad = resolvePromise;
    });
  });

  // Pending chooseAlignmentModeLazy() must not fire after leaveAlignmentModeIfLoaded().
  bridge.chooseAlignmentModeLazy();
  assert.equal(loadCount, 1);
  bridge.leaveAlignmentModeIfLoaded();
  resolveLoad({
    chooseAlignmentMode: () => { chooseCalls++; },
    leaveAlignmentMode: () => { leaveCalls++; },
    setAlignmentDistance: async (d) => { distanceCalls.push(d); },
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(chooseCalls, 0);
  assert.equal(leaveCalls, 0);

  // Once loadController() resolves, `controller ??= m` caches it so later calls run synchronously.
  bridge.chooseAlignmentModeLazy();
  assert.equal(loadCount, 1);
  assert.equal(chooseCalls, 1);
  bridge.leaveAlignmentModeIfLoaded();
  assert.equal(leaveCalls, 1);

  // Pending setAlignmentDistanceLazy() on an unloaded bridge must be cancelled by leaveAlignmentModeIfLoaded().
  let resolveDistLoad!: (ctrl: BridgeController) => void;
  const distBridge = createAlignmentBridge(() => new Promise<BridgeController>((resolvePromise) => {
    resolveDistLoad = resolvePromise;
  }));
  const distPromise = distBridge.setAlignmentDistanceLazy(42);
  distBridge.leaveAlignmentModeIfLoaded();
  resolveDistLoad({
    chooseAlignmentMode: () => { chooseCalls++; },
    leaveAlignmentMode: () => { leaveCalls++; },
    setAlignmentDistance: async (d) => { distanceCalls.push(d); },
  });
  await distPromise;
  assert.deepEqual(distanceCalls, []);

  // invalidateAlignmentBridge() cancels a pending lazy load without re-entering leaveAlignmentMode().
  let resolveInvalidateLoad!: (ctrl: BridgeController) => void;
  let invalidatedChooseCalls = 0;
  let invalidatedLeaveCalls = 0;
  const invalidateBridge = createAlignmentBridge(() => new Promise<BridgeController>((resolvePromise) => {
    resolveInvalidateLoad = resolvePromise;
  }));
  invalidateBridge.chooseAlignmentModeLazy();
  invalidateBridge.invalidateAlignmentBridge();
  resolveInvalidateLoad({
    chooseAlignmentMode: () => { invalidatedChooseCalls++; },
    leaveAlignmentMode: () => { invalidatedLeaveCalls++; },
    setAlignmentDistance: async () => {},
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(invalidatedChooseCalls, 0);
  assert.equal(invalidatedLeaveCalls, 0);

  // Exceptions/rejections inside controller callbacks are caught cleanly (no unhandled rejection).
  const warnings: unknown[][] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    const throwingBridge = createAlignmentBridge(async () => ({
      chooseAlignmentMode: () => { throw new Error('boom-choose'); },
      leaveAlignmentMode: () => {},
      setAlignmentDistance: async () => { throw new Error('boom-distance'); },
    }));
    throwingBridge.chooseAlignmentModeLazy();
    await Promise.resolve();
    await Promise.resolve();
    await throwingBridge.setAlignmentDistanceLazy(10);
    assert.equal(warnings.length, 2);
  } finally {
    console.warn = origWarn;
  }
});

test('direct leaveAlignmentMode() invalidates a pending chooseAlignmentModeLazy()', async () => {
  const bridgePath = resolve(VIEWER_SRC, 'lib/section/alignment-bridge.ts');
  assert.equal(existsSync(bridgePath), true, 'Expected boot-light alignment-bridge.ts module');
  const bridge = await import('../section/alignment-bridge.js');
  assert.equal(typeof bridge.invalidateAlignmentBridge, 'function');

  let choosingBeforeLeave: boolean | undefined;
  const controllerImport = import('../section/alignment-controller.js').then((mod) => {
    choosingBeforeLeave = mod.useAlignmentToolState.getState().choosing;
    mod.leaveAlignmentMode();
    return mod;
  });
  bridge.chooseAlignmentModeLazy();

  const controllerMod = await controllerImport;
  try {
    await new Promise<void>((resolveTimer) => { setTimeout(resolveTimer, 0); });
    assert.equal(choosingBeforeLeave, false);
    assert.equal(controllerMod.useAlignmentToolState.getState().choosing, false);
  } finally {
    controllerMod.useAlignmentToolState.setState({ choosing: false, busy: false, error: undefined });
  }
});

test('startTourWithLoader reports false on chunk load or start refusal and true when started', async () => {
  const tourMetaPath = resolve(TOURS_DIR, 'tour-meta.ts');
  assert.equal(existsSync(tourMetaPath), true, 'Expected boot-light tour-meta.ts module');
  const { startTourWithLoader } = await import('./tour-meta.js');
  assert.equal(typeof startTourWithLoader, 'function');

  const warnings: unknown[][] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    const rejected = await startTourWithLoader(
      () => Promise.reject(new Error('chunk-load-failed')),
      'ribbon',
      'invite',
    );
    assert.equal(rejected, false);
    assert.equal(warnings.length, 1);

    const threwSync = await startTourWithLoader(
      () => { throw new Error('sync-load-failed'); },
      'ribbon',
      'invite',
    );
    assert.equal(threwSync, false);
    assert.equal(warnings.length, 2);

    const declined = await startTourWithLoader(
      async () => ({ startTour: () => false }),
      'ribbon',
      'invite',
    );
    assert.equal(declined, false);
    assert.equal(warnings.length, 2);

    const threwInStart = await startTourWithLoader(
      async () => ({ startTour: () => { throw new Error('start-failed'); } }),
      'ribbon',
      'invite',
    );
    assert.equal(threwInStart, false);
    assert.equal(warnings.length, 3);

    const calls: Array<[string, string]> = [];
    const started = await startTourWithLoader(
      async () => ({
        startTour: (id, source) => {
          calls.push([id, source]);
          return true;
        },
      }),
      'ribbon',
      'invite',
    );
    assert.equal(started, true);
    assert.deepEqual(calls, [['ribbon', 'invite']]);
    assert.equal(warnings.length, 3);
  } finally {
    console.warn = origWarn;
  }
});
