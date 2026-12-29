/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-boot bundle isolation and runtime parity guards for Wave 2 viewer
 * eager trim:
 *   1. `i18n/locale-activation.ts` loads `catalogue-problems.ts` only for
 *      non-English locales.
 *   2. `store/slices/documentSlice.ts` loads `lib/document/persistence.ts`
 *      on demand via `lib/document/content-lazy.ts`, preserves legacy storage
 *      on codec failure, runs hot operations synchronously, and guards cold
 *      operations with generation counters.
 *   3. `components/viewer/activity/ActivityTray.tsx` and `content-boot.ts`
 *      read `lib/bcf-publication/outbox-running-count.ts`, preserving cross-tab
 *      running visibility on cold tabs without eagerly importing `outbox-store`.
 *   4. `store/slices/scriptSlice.editor-ops.ts` routes edit ops through
 *      `scriptEditorOps.entry` (aliased to `scriptEditorOps.lazy.ts` in Vite).
 *   5. `components/viewer/surface-commands-destinations.ts` reads
 *      `MEASURE_MODE_LABELS` from `tools/measure-modes/mode-labels.ts`.
 *   6. `components/viewer/ToolOverlays.tsx` lazy-loads `SnapCornerMarkers`.
 *   7. `store/slices/zonesSlice.ts` and `lib/zones/persistence.ts` read
 *      footprint checks from `lib/zones/prism-bounds.ts`.
 *   8. `store/slices/playbackSlice.ts` reads `DEFAULT_ANIMATION_SETTINGS`
 *      from `components/viewer/schedule/animation-settings.ts`.
 *
 * All top-level static imports point only at modules present on `main` for
 * revert-oracle compatibility.
 */

import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { create, type StateCreator } from 'zustand';
import { MEASURE_MODE_LABELS } from '../components/viewer/tools/measure-modes/readouts.js';
import { footprintBounds, isConvexFootprint, normalizePrismBounds } from '../lib/zones/prism.js';
import { DEFAULT_ANIMATION_SETTINGS, DEFAULT_PALETTE } from '../components/viewer/schedule/schedule-animator.js';
import { decodePublication } from '../lib/bcf-publication/outbox-codec.js';
import type { BcfPublication, OutboxEntry } from '../lib/bcf-publication/outbox-types.js';
import { contentTransaction, readContentRows, transactionDone, writeContent } from '../lib/storage/content-database.js';
import { activateContentLibraries } from '../lib/storage/content-library.js';
import { createLocaleActivator } from '../i18n/locale-activation.js';
import { getLocale, setLocale } from '../i18n/registry.js';
import { DOCUMENT_VERSION } from '../lib/document/document-version.js';
import type { DocumentSpec } from '../lib/document/types.js';
import type { ContentDefinition } from '../lib/storage/content-migration.js';
import * as documentSliceModule from '../store/slices/documentSlice.js';
import type { DocumentSlice } from '../store/slices/documentSlice.js';
import type { applyScriptEditOperations } from '../lib/llm/script-edit-ops.js';
import type { validateScriptReplacementCandidate } from '../lib/llm/script-preservation.js';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const VIEWER_SRC = resolve(TEST_DIR, '..');
const VIEWER_ROOT = resolve(VIEWER_SRC, '..');

function collectStaticValueImports(filePath: string): string[] {
  const kind = filePath.slice(-4) === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, false, kind);
  const specifiers: string[] = [];
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const clause = stmt.importClause;
      if (!clause) {
        specifiers.push(stmt.moduleSpecifier.text);
        continue;
      }
      if (clause.isTypeOnly) continue;
      const bindings = clause.namedBindings;
      const hasValueNamed = bindings && ts.isNamedImports(bindings) && bindings.elements.some((el) => !el.isTypeOnly);
      const hasNamespace = bindings && ts.isNamespaceImport(bindings);
      if (clause.name || hasNamespace || hasValueNamed) specifiers.push(stmt.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const clause = stmt.exportClause;
      if (!clause || ts.isNamespaceExport(clause) || clause.elements.some((el) => !el.isTypeOnly)) {
        specifiers.push(stmt.moduleSpecifier.text);
      }
    }
  }
  return specifiers;
}

const EAGER_WAVE2_CHECKS: ReadonlyArray<{ readonly file: string; readonly forbidden: ReadonlySet<string> }> = [
  {
    file: 'i18n/locale-activation.ts',
    forbidden: new Set(['./catalogue-problems']),
  },
  {
    file: 'store/slices/documentSlice.ts',
    forbidden: new Set(['../../lib/document/persistence', '@/lib/document/persistence', '../../lib/document/types', '@/lib/document/types']),
  },
  {
    file: 'components/viewer/activity/ActivityTray.tsx',
    forbidden: new Set(['@/lib/bcf-publication/outbox-store', '../../../lib/bcf-publication/outbox-store']),
  },
  {
    file: 'lib/storage/content-boot.ts',
    forbidden: new Set(['../bcf-publication/outbox-store', '@/lib/bcf-publication/outbox-store']),
  },
  {
    file: 'lib/bcf-publication/outbox-running-count.ts',
    forbidden: new Set([
      './outbox-store',
      '@/lib/bcf-publication/outbox-store',
      './outbox-panel-recovery',
      '@/lib/bcf-publication/outbox-panel-recovery',
      './outbox-codec',
      '@/lib/bcf-publication/outbox-codec',
      './outbox-state',
      '@/lib/bcf-publication/outbox-state',
    ]),
  },
  {
    file: 'lib/bcf-publication/outbox-panel-recovery.ts',
    forbidden: new Set([
      './outbox-store',
      '@/lib/bcf-publication/outbox-store',
      '../storage/content-library',
      '@/lib/storage/content-library',
    ]),
  },
  {
    file: 'store/slices/scriptSlice.editor-ops.ts',
    forbidden: new Set([
      '../../lib/llm/script-edit-ops',
      '../../lib/llm/script-preservation',
      '@/lib/llm/script-edit-ops',
      '@/lib/llm/script-preservation',
    ]),
  },
  {
    file: 'components/viewer/surface-commands-destinations.ts',
    forbidden: new Set(['./tools/measure-modes/readouts']),
  },
  {
    file: 'components/viewer/ToolOverlays.tsx',
    forbidden: new Set(['./tools/SnapCornerMarkers', '@/components/viewer/tools/SnapCornerMarkers']),
  },
  {
    file: 'store/slices/zonesSlice.ts',
    forbidden: new Set(['../../lib/zones/prism', '@/lib/zones/prism']),
  },
  {
    file: 'lib/zones/persistence.ts',
    forbidden: new Set(['./prism']),
  },
  {
    file: 'store/slices/playbackSlice.ts',
    forbidden: new Set(['@/components/viewer/schedule/schedule-animator', '../../components/viewer/schedule/schedule-animator']),
  },
];

type DocumentSliceFactory = (
  load?: () => Promise<{ documentContent: ContentDefinition<DocumentSpec> }>,
) => StateCreator<DocumentSlice, [], [], DocumentSlice>;

function makeSampleDoc(id = 'doc-wave2-test', name = 'Wave 2 Test'): DocumentSpec {
  return {
    version: DOCUMENT_VERSION,
    id,
    name,
    page: { size: 'A4', orientation: 'portrait' },
    blocks: [],
  };
}

function makeDeferredCodecLoader(sampleDoc: DocumentSpec) {
  let loadCalls = 0;
  let decodeCalls = 0;
  let resolveLoader!: (mod: { documentContent: ContentDefinition<DocumentSpec> }) => void;
  const sharedPromise = new Promise<{ documentContent: ContentDefinition<DocumentSpec> }>((resolvePromise) => {
    resolveLoader = resolvePromise;
  });
  const loader = () => {
    loadCalls += 1;
    return sharedPromise;
  };
  const resolveWithCodec = () => {
    resolveLoader({
      documentContent: {
        kind: 'document',
        legacyKey: 'ifc-lite-documents',
        decode: () => {
          decodeCalls += 1;
          return sampleDoc;
        },
      },
    });
  };
  return {
    loader,
    resolveWithCodec,
    getLoadCalls: () => loadCalls,
    getDecodeCalls: () => decodeCalls,
  };
}

test('eager Wave 2 viewer surfaces have zero static value imports of deferred runtimes', async () => {
  const leaks: string[] = [];
  for (const check of EAGER_WAVE2_CHECKS) {
    for (const spec of collectStaticValueImports(resolve(VIEWER_SRC, check.file))) {
      const normalized = spec.replace(/\.(?:[jt]sx?|mjs|cjs)$/, '');
      if (check.forbidden.has(normalized)) {
        leaks.push(`${check.file} -> ${spec}`);
      }
    }
  }
  assert.deepEqual(leaks, [], `Eager surfaces statically import deferred modules:\n${leaks.join('\n')}`);

  Object.assign(globalThis, { __dirname: VIEWER_ROOT });
  const { viewerAliases } = await import('../../vite-aliases');
  const scriptOpsAlias = Object.entries(viewerAliases).find(([key]) => key === '@/store/slices/scriptEditorOps.entry')?.[1];
  assert.ok(typeof scriptOpsAlias === 'string', 'vite-aliases must map @/store/slices/scriptEditorOps.entry');
  assert.equal(basename(scriptOpsAlias), 'scriptEditorOps.lazy.ts');
  assert.equal(existsSync(resolve(VIEWER_ROOT, 'src/store/slices/scriptEditorOps.lazy.ts')), true);
});

test('documentSlice bails out on codec load failure without migrating legacy storage, runs hot ops synchronously, and guards both cold completion orders', async () => {
  const lazyPath = resolve(VIEWER_SRC, 'lib/document/content-lazy.ts');
  assert.equal(existsSync(lazyPath), true, 'Expected boot-light lib/document/content-lazy.ts');

  const factory = (documentSliceModule as Partial<{ documentSlice: DocumentSliceFactory }>).documentSlice;
  assert.ok(typeof factory === 'function', 'Expected documentSlice factory export');

  const sampleDoc = makeSampleDoc();

  // 1. Failing codec load must mark storage unavailable and NEVER invoke library.initialize() / migrateContent.
  const warnings: unknown[][] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  const legacyKey = 'ifc-lite-documents';
  const prevLegacy = localStorage.getItem(legacyKey);
  const legacyPayload = JSON.stringify([sampleDoc]);
  try {
    localStorage.setItem(legacyKey, legacyPayload);
    const failingStore = create<DocumentSlice>()(factory(async () => {
      throw new Error('simulated chunk load failure');
    }));
    assert.equal(await failingStore.getState().initializeDocuments(), false);
    assert.equal(failingStore.getState().documentsStorage.phase, 'unavailable');
    assert.equal(failingStore.getState().documentsStorage.recovered, false);
    assert.equal(localStorage.getItem(legacyKey), legacyPayload, 'Legacy localStorage must remain intact when codec fails');
    assert.equal(await failingStore.getState().upsertDocument(sampleDoc), false);
    assert.equal(await failingStore.getState().deleteDocument(sampleDoc.id), false);
    assert.equal(await failingStore.getState().refreshDocuments(), false);
    assert.equal(await failingStore.getState().restoreDocuments(), false);
    assert.ok(warnings.length >= 5, 'Expected failure warnings to be logged');
  } finally {
    console.warn = origWarn;
    if (prevLegacy === null) localStorage.removeItem(legacyKey);
    else localStorage.setItem(legacyKey, prevLegacy);
  }

  // 2. Cold Order A: stageDocument -> deleteDocument sharing one deferred loader.
  // Stale cold stageDocument must be cancelled when deleteDocument runs before codec resolves.
  {
    const deferred = makeDeferredCodecLoader(sampleDoc);
    const storeA = create<DocumentSlice>()(factory(deferred.loader));
    storeA.getState().stageDocument(sampleDoc);
    const deletePromise = storeA.getState().deleteDocument(sampleDoc.id);
    assert.equal(deferred.getLoadCalls(), 1, 'Concurrent cold calls must share one codec load');
    deferred.resolveWithCodec();
    await Promise.resolve();
    await Promise.resolve();
    await deletePromise;
    assert.equal(storeA.getState().documents.some((d) => d.id === sampleDoc.id), false);
    assert.equal(deferred.getDecodeCalls(), 0, 'Cancelled cold stageDocument must not decode after deleteDocument');
  }

  // 3. Cold Order B: deleteDocument -> stageDocument sharing one deferred loader.
  // Stale cold deleteDocument must be cancelled and must NOT overwrite the newer staged draft!
  {
    const deferred = makeDeferredCodecLoader(sampleDoc);
    const storeB = create<DocumentSlice>()(factory(deferred.loader));
    const deletePromise = storeB.getState().deleteDocument(sampleDoc.id);
    storeB.getState().stageDocument(sampleDoc);
    assert.equal(deferred.getLoadCalls(), 1, 'Concurrent cold calls must share one codec load');
    deferred.resolveWithCodec();
    const deleteResult = await deletePromise;
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(deleteResult, false, 'Stale cold deleteDocument must cancel and return false');
    assert.equal(deferred.getDecodeCalls(), 1, 'Newer stageDocument must decode and stage');
    assert.equal(storeB.getState().documents.some((d) => d.id === sampleDoc.id), true, 'Newer staged draft must survive cancelled cold deleteDocument');

    // 4. Hot synchronous path: once codec is loaded, stageDocument and deleteDocument execute synchronously.
    const doc2 = makeSampleDoc('doc-wave2-hot', 'Hot Sync Doc');
    storeB.getState().stageDocument({ ...doc2, id: sampleDoc.id });
    assert.equal(deferred.getDecodeCalls(), 2, 'Hot stageDocument must decode synchronously without microtask deferral');
    storeB.getState().setActiveDocumentId(sampleDoc.id);
    const hotDelete = storeB.getState().deleteDocument(sampleDoc.id);
    assert.equal(storeB.getState().activeDocumentId, null);
    assert.equal(storeB.getState().documents.some((d) => d.id === sampleDoc.id), false, 'Hot deleteDocument must update documents synchronously before awaiting IDB');
    await hotDelete;
  }

  // 5. Cold Order C: restoreDocuments -> stageDocument sharing one deferred loader.
  // Stale cold restoreDocuments must cancel when an edit arrives before the codec resolves.
  {
    const deferred = makeDeferredCodecLoader(sampleDoc);
    const storeC = create<DocumentSlice>()(factory(deferred.loader));
    const restorePromise = storeC.getState().restoreDocuments();
    storeC.getState().stageDocument(sampleDoc);
    assert.equal(deferred.getLoadCalls(), 1);
    deferred.resolveWithCodec();
    assert.equal(await restorePromise, false, 'Stale cold restoreDocuments must cancel after a newer edit');
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(storeC.getState().documents.some((d) => d.id === sampleDoc.id), true, 'Newer stageDocument must survive cancelled cold restoreDocuments');
  }
});

async function clearContentStores(): Promise<void> {
  const tx = await contentTransaction(['items', 'migrations', 'recovery'], 'readwrite');
  const done = transactionDone(tx);
  for (const name of ['items', 'migrations', 'recovery']) tx.objectStore(name).clear();
  await done;
}

function createTestLockManager(initiallyHeld: readonly string[] = []) {
  const held = new Set<string>(initiallyHeld);
  const requested: string[] = [];
  const locks: LockManager = {
    async request(name, optionsOrCallback, maybeCallback?) {
      const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback;
      const run = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback;
      assert.equal(typeof run, 'function', 'LockManager.request requires a callback');
      if (typeof run !== 'function') throw new Error('LockManager.request requires a callback');
      requested.push(name);
      if (held.has(name)) {
        if (options.ifAvailable) return await run(null);
        throw new Error(`Unexpected blocking wait for held lock ${name}`);
      }
      held.add(name);
      try {
        return await run({ name, mode: options.mode ?? 'exclusive' });
      } finally {
        held.delete(name);
      }
    },
    async query() {
      return {
        held: [...held].map((name) => ({ name, mode: 'exclusive' as const })),
        pending: [],
      };
    },
  };
  return { locks, held, requested };
}

function makePersistedPublication(
  id: string,
  origin: BcfPublication['origin'],
  state: 'sending' | 'done',
): BcfPublication {
  const entry: OutboxEntry = {
    id: `entry-${id}`,
    operation: 'createTopic',
    topicGuid: `topic-${id}`,
    payload: { title: `Topic ${id}` },
    digest: `digest-${id}`,
    state,
    attempts: 1,
    queuedAt: '2026-01-01T00:00:00.000Z',
    sentAt: '2026-01-01T00:00:01.000Z',
    ...(state === 'done'
      ? { receipt: { remoteGuid: `remote-${id}`, at: '2026-01-01T00:00:02.000Z', evidence: 'response' as const } }
      : {}),
  };
  return {
    version: 1,
    id,
    origin,
    target: { serverUrl: 'https://example.invalid', projectId: 'p1', projectName: 'P1', userId: 'u1' },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:01.000Z',
    entries: [entry],
  };
}

test('cold outbox recovery scopes to orphaned panel rows under their lock without touching live cross-tab draft/flow sends or auto-activating outbox-store', async () => {
  const countPath = resolve(VIEWER_SRC, 'lib/bcf-publication/outbox-running-count.ts');
  const recoveryPath = resolve(VIEWER_SRC, 'lib/bcf-publication/outbox-panel-recovery.ts');
  assert.equal(existsSync(countPath), true, 'Expected boot-light lib/bcf-publication/outbox-running-count.ts');
  assert.equal(existsSync(recoveryPath), true, 'Expected lazy lib/bcf-publication/outbox-panel-recovery.ts');

  const {
    panelLockName,
    refreshColdBcfOutboxRunningCount,
    useBcfOutboxRunningCount,
  } = await import('../lib/bcf-publication/outbox-running-count.js');

  const previousRunningCount = useBcfOutboxRunningCount.getState();
  const hadNavigator = 'navigator' in globalThis && globalThis.navigator !== undefined;
  const origNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const origLocksDesc = hadNavigator ? Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks') : undefined;
  const lockMgr = createTestLockManager([panelLockName('panel-live')]);

  try {
    await clearContentStores();

    // Activate content libraries as content-boot.ts does on startup. If cold
    // recovery accidentally imported outbox-store.ts, bcfOutboxLibrary would
    // auto-activate initializeBcfOutbox() on a microtask and also scan the
    // draft and Flow rows, which must stay outside cold panel recovery.
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      await activateContentLibraries();
    } finally {
      console.warn = origWarn;
    }

    if (!hadNavigator) {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: lockMgr.locks } });
    } else {
      Object.defineProperty(globalThis.navigator, 'locks', { configurable: true, value: lockMgr.locks });
    }

    const seeded: readonly BcfPublication[] = [
      makePersistedPublication('panel-orphan', 'panel', 'sending'),
      makePersistedPublication('panel-live', 'panel', 'sending'),
      makePersistedPublication('draft-live', 'draft', 'sending'),
      makePersistedPublication('flow-live', 'flow', 'sending'),
    ];
    for (const record of seeded) {
      const writeResult = await writeContent('bcfOutbox', record.id, record, 0);
      assert.equal(writeResult.ok, true, `Failed to seed bcfOutbox row ${record.id}`);
    }

    // Exercise the real production cold recovery path (readContentRows ->
    // heldLocks(navigator.locks) -> recoverOrphanedPanelOutbox ->
    // recoverOrphanedPanelPublications under withPanelLock).
    const runningCount = await refreshColdBcfOutboxRunningCount();
    // Flush microtasks + macrotask tick so any unintended outbox-store
    // auto-activation (queueMicrotask -> initializeBcfOutbox) would execute.
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));

    assert.equal(runningCount, 3, 'Live panel, draft, and flow sends must remain counted');
    assert.equal(useBcfOutboxRunningCount.getState(), 3);
    assert.deepEqual(
      lockMgr.requested,
      [panelLockName('panel-orphan')],
      'Cold recovery must acquire only the orphaned panel lock',
    );

    const rowsAfter = new Map((await readContentRows('bcfOutbox')).map((row) => [row.id, row]));
    const orphanRow = rowsAfter.get('panel-orphan');
    const livePanelRow = rowsAfter.get('panel-live');
    const liveDraftRow = rowsAfter.get('draft-live');
    const liveFlowRow = rowsAfter.get('flow-live');
    assert.ok(orphanRow && livePanelRow && liveDraftRow && liveFlowRow);

    const orphanDecoded = decodePublication(orphanRow.payload);
    const livePanelDecoded = decodePublication(livePanelRow.payload);
    const liveDraftDecoded = decodePublication(liveDraftRow.payload);
    const liveFlowDecoded = decodePublication(liveFlowRow.payload);
    assert.ok(orphanDecoded && livePanelDecoded && liveDraftDecoded && liveFlowDecoded);

    assert.equal(orphanRow.revision, 2, 'Orphaned panel row must be recovered in storage');
    assert.equal(orphanDecoded.entries[0]?.state, 'uncertain');
    assert.equal(orphanDecoded.entries[0]?.failure?.code, 'interrupted');

    assert.equal(livePanelRow.revision, 1, 'Lock-held live panel send must stay untouched');
    assert.equal(livePanelDecoded.entries[0]?.state, 'sending');
    assert.equal(liveDraftRow.revision, 1, 'Live cross-tab draft send must stay untouched');
    assert.equal(liveDraftDecoded.entries[0]?.state, 'sending');
    assert.equal(liveFlowRow.revision, 1, 'Live cross-tab flow send must stay untouched');
    assert.equal(liveFlowDecoded.entries[0]?.state, 'sending');

    // Cold refresher must remain active (proving outbox-store.ts was not loaded
    // and markBcfOutboxStoreLoaded() was never called): completing draft-live in
    // another tab must drop the cold running badge from 3 -> 2.
    const draftDone = makePersistedPublication('draft-live', 'draft', 'done');
    const doneWrite = await writeContent('bcfOutbox', draftDone.id, draftDone, 1);
    assert.equal(doneWrite.ok, true);
    assert.equal(await refreshColdBcfOutboxRunningCount(), 2);
    assert.equal(
      useBcfOutboxRunningCount.getState(),
      2,
      'Cold refresher must keep updating after scoped recovery because outbox-store stays unloaded',
    );
    assert.deepEqual(
      lockMgr.requested,
      [panelLockName('panel-orphan')],
      'Second cold refresh must not re-acquire locks once orphan is already recovered',
    );

    // Defense in depth: direct recovery refuses held panel locks and non-panel origins.
    const { recoverOrphanedPanelPublications } = await import('../lib/bcf-publication/outbox-panel-recovery.js');
    assert.equal(
      await recoverOrphanedPanelPublications(['panel-live', 'draft-live', 'flow-live']),
      0,
      'Scoped recovery must never recover lock-held panel rows or non-panel origins',
    );
    const rowsFinal = new Map((await readContentRows('bcfOutbox')).map((row) => [row.id, row]));
    assert.equal(rowsFinal.get('panel-live')?.revision, 1);
    assert.equal(rowsFinal.get('flow-live')?.revision, 1);
    assert.equal(decodePublication(rowsFinal.get('panel-live')?.payload)?.entries[0]?.state, 'sending');
    assert.equal(decodePublication(rowsFinal.get('flow-live')?.payload)?.entries[0]?.state, 'sending');
  } finally {
    if (!hadNavigator) {
      if (origNavigatorDesc) Object.defineProperty(globalThis, 'navigator', origNavigatorDesc);
      else Reflect.deleteProperty(globalThis, 'navigator');
    } else if (origLocksDesc) {
      Object.defineProperty(globalThis.navigator, 'locks', origLocksDesc);
    } else {
      Reflect.deleteProperty(globalThis.navigator, 'locks');
    }
    await clearContentStores();
    useBcfOutboxRunningCount.setState(previousRunningCount);
  }
});

test('outbox-running-count distinguishes live cross-tab panel sends from orphaned panel rows and preserves count across lazy store hydration', async () => {
  const countPath = resolve(VIEWER_SRC, 'lib/bcf-publication/outbox-running-count.ts');
  assert.equal(existsSync(countPath), true, 'Expected boot-light lib/bcf-publication/outbox-running-count.ts');
  const {
    countRunningBcfPublications,
    countSendingOutboxRows,
    createColdOutboxRunningCountRefresher,
    inspectSendingOutboxRows,
    panelLockName,
    useBcfOutboxRunningCount,
  } = await import('../lib/bcf-publication/outbox-running-count.js');

  const previousRunningCount = useBcfOutboxRunningCount.getState();
  let restoreOutbox: (() => void) | undefined;
  try {
    const sampleRecords = [
      { entries: [{ state: 'sending' }, { state: 'done' }] },
      { entries: [{ state: 'failed' }] },
      { entries: [{ state: 'sending' }] },
    ];
    assert.equal(countRunningBcfPublications(sampleRecords), 2);
    assert.equal(countSendingOutboxRows([
      { deleted: false, payload: { entries: [{ state: 'sending' }] } },
      { deleted: true, payload: { entries: [{ state: 'sending' }] } },
      { deleted: false, payload: { entries: [{ state: 'done' }] } },
      { deleted: false, payload: null },
    ]), 1);

    // Pure lock-aware classification: held panel locks are live cross-tab sends,
    // unheld panel rows are orphaned, non-panel rows stay read-only, and null
    // lock snapshots degrade conservatively without speculative recovery.
    const mixedRows = [
      { id: 'panel-live', deleted: false, payload: { id: 'panel-live', origin: 'panel', entries: [{ state: 'sending' }] } },
      { id: 'panel-orphan', deleted: false, payload: { id: 'panel-orphan', origin: 'panel', entries: [{ state: 'sending' }] } },
      { id: 'panel-deleted', deleted: true, payload: { id: 'panel-deleted', origin: 'panel', entries: [{ state: 'sending' }] } },
      { id: 'panel-done', deleted: false, payload: { id: 'panel-done', origin: 'panel', entries: [{ state: 'done' }] } },
      { id: 'draft-live', deleted: false, payload: { id: 'draft-live', origin: 'draft', entries: [{ state: 'sending' }] } },
      { id: 'flow-live', deleted: false, payload: { id: 'flow-live', origin: 'flow', entries: [{ state: 'sending' }] } },
    ];
    assert.deepEqual(
      inspectSendingOutboxRows(mixedRows, new Set([panelLockName('panel-live')])),
      { running: 3, orphanedPanelIds: ['panel-orphan'] },
    );
    assert.deepEqual(
      inspectSendingOutboxRows(mixedRows, null),
      { running: 4, orphanedPanelIds: [] },
    );

    // Cold-tab refresher: live cross-tab sends update badge read-only without
    // triggering recovery; unheld orphaned panel rows trigger lazy recovery
    // without touching live cross-tab sends.
    let observed = 0;
    let storeLoaded = false;
    let lockQueryCalls = 0;
    let rowsToReturn: Array<{ id?: string; deleted: boolean; payload: unknown }> = [];
    let heldLockSet: ReadonlySet<string | undefined> | null = new Set();
    const recoveredBatches: Array<readonly string[]> = [];
    const refreshCold = createColdOutboxRunningCountRefresher(
      async () => rowsToReturn,
      (next) => { observed = next; },
      () => storeLoaded,
      {
        getHeldLocks: async () => {
          lockQueryCalls += 1;
          return heldLockSet;
        },
        recoverOrphaned: (ids) => {
          recoveredBatches.push(ids);
        },
      },
    );

    assert.equal(await refreshCold(), 0);
    assert.equal(observed, 0);
    assert.equal(lockQueryCalls, 0);
    assert.deepEqual(recoveredBatches, []);

    // Non-panel cross-tab sending row: counted read-only, zero lock queries, zero recovery.
    rowsToReturn = [{ id: 'draft-1', deleted: false, payload: { id: 'draft-1', origin: 'draft', entries: [{ state: 'sending' }] } }];
    assert.equal(await refreshCold(), 1);
    assert.equal(observed, 1, 'Cold tab must reflect active cross-tab draft publication read-only');
    assert.equal(lockQueryCalls, 0, 'Non-panel sending rows must not query Web Locks');
    assert.deepEqual(recoveredBatches, []);

    // Held cross-tab panel sending row: counted read-only, never recovered.
    rowsToReturn = [{ id: 'panel-live', deleted: false, payload: { id: 'panel-live', origin: 'panel', entries: [{ state: 'sending' }] } }];
    heldLockSet = new Set([panelLockName('panel-live')]);
    assert.equal(await refreshCold(), 1);
    assert.equal(observed, 1, 'Cold tab must reflect held cross-tab panel send read-only');
    assert.equal(lockQueryCalls, 1);
    assert.deepEqual(recoveredBatches, [], 'Held cross-tab panel send must never trigger recovery');

    // Cross-tab panel send completes: badge drops back to 0 without querying locks or recovering.
    rowsToReturn = [{ id: 'panel-live', deleted: false, payload: { id: 'panel-live', origin: 'panel', entries: [{ state: 'done' }] } }];
    assert.equal(await refreshCold(), 0);
    assert.equal(observed, 0, 'Cold tab must drop badge back to 0 when cross-tab publication finishes');
    assert.equal(lockQueryCalls, 1);
    assert.deepEqual(recoveredBatches, []);

    // Unheld orphaned crashed panel row: excluded from running count and triggers lazy recovery.
    rowsToReturn = [{ id: 'panel-orphan', deleted: false, payload: { id: 'panel-orphan', origin: 'panel', entries: [{ state: 'sending' }] } }];
    heldLockSet = new Set();
    assert.equal(await refreshCold(), 0);
    assert.equal(observed, 0, 'Orphaned panel row must not leave a stuck running badge');
    assert.deepEqual(recoveredBatches, [['panel-orphan']], 'Unheld orphaned panel row must trigger lazy recovery');

    // Mixed live cross-tab panel send + orphaned panel row: keeps live count 1 and recovers only orphan.
    rowsToReturn = [
      { id: 'panel-live', deleted: false, payload: { id: 'panel-live', origin: 'panel', entries: [{ state: 'sending' }] } },
      { id: 'panel-orphan', deleted: false, payload: { id: 'panel-orphan', origin: 'panel', entries: [{ state: 'sending' }] } },
    ];
    heldLockSet = new Set([panelLockName('panel-live')]);
    assert.equal(await refreshCold(), 1);
    assert.equal(observed, 1, 'Live cross-tab panel send must remain counted alongside orphaned row');
    assert.deepEqual(recoveredBatches, [['panel-orphan'], ['panel-orphan']]);

    // Concurrent cold refreshes share single-flight recovery for the same orphan
    // and coalesce distinct newly discovered orphaned panel ids into a follow-up batch.
    {
      const resolvers: Array<() => void> = [];
      let markStarted!: () => void;
      let markSecondSetCount!: () => void;
      const recoveryStarted = new Promise<void>((resolvePromise) => { markStarted = resolvePromise; });
      const secondReachedSetCount = new Promise<void>((resolvePromise) => { markSecondSetCount = resolvePromise; });
      let setCountCalls = 0;
      const sfBatches: Array<readonly string[]> = [];
      let sfRows: Array<{ id: string; deleted: boolean; payload: unknown }> = [
        { id: 'panel-sf-1', deleted: false, payload: { id: 'panel-sf-1', origin: 'panel', entries: [{ state: 'sending' }] } },
      ];
      const refreshSingleFlight = createColdOutboxRunningCountRefresher(
        async () => sfRows,
        () => {
          setCountCalls += 1;
          if (setCountCalls === 2) markSecondSetCount();
        },
        () => false,
        {
          getHeldLocks: async () => new Set(),
          recoverOrphaned: (ids) => {
            sfBatches.push(ids);
            if (sfBatches.length === 1) markStarted();
            return new Promise<void>((resolvePromise) => {
              resolvers.push(resolvePromise);
            });
          },
        },
      );
      const first = refreshSingleFlight();
      await recoveryStarted;
      assert.deepEqual(sfBatches, [['panel-sf-1']]);
      sfRows = [
        { id: 'panel-sf-1', deleted: false, payload: { id: 'panel-sf-1', origin: 'panel', entries: [{ state: 'sending' }] } },
        { id: 'panel-sf-2', deleted: false, payload: { id: 'panel-sf-2', origin: 'panel', entries: [{ state: 'sending' }] } },
      ];
      const second = refreshSingleFlight();
      await secondReachedSetCount;
      assert.equal(sfBatches.length, 1, 'Concurrent cold refresh must share in-flight orphaned recovery');
      resolvers.shift()?.();
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
      assert.deepEqual(sfBatches, [['panel-sf-1'], ['panel-sf-2']], 'New distinct orphaned id must drain without duplicating in-flight id');
      resolvers.shift()?.();
      await Promise.all([first, second]);
      assert.deepEqual(sfBatches, [['panel-sf-1'], ['panel-sf-2']]);
    }

    // Failed orphaned recovery logs and retries; Web Locks query failure degrades conservatively.
    {
      const warnings: unknown[][] = [];
      const origWarn = console.warn;
      console.warn = (...args: unknown[]) => { warnings.push(args); };
      try {
        let failAttempts = 0;
        const refreshRetry = createColdOutboxRunningCountRefresher(
          async () => [{ id: 'panel-retry', deleted: false, payload: { id: 'panel-retry', origin: 'panel', entries: [{ state: 'sending' }] } }],
          () => {},
          () => false,
          {
            getHeldLocks: async () => new Set(),
            recoverOrphaned: async () => {
              failAttempts += 1;
              if (failAttempts === 1) throw new Error('simulated chunk load failure');
            },
          },
        );
        assert.equal(await refreshRetry(), 0);
        assert.equal(failAttempts, 1);
        assert.ok(warnings.length >= 1, 'Failed orphaned recovery must log a warning');
        assert.equal(await refreshRetry(), 0);
        assert.equal(failAttempts, 2, 'Failed orphaned recovery must not poison retry');

        let fallbackObserved = -1;
        let fallbackRecoveries = 0;
        const refreshLocksError = createColdOutboxRunningCountRefresher(
          async () => [{ id: 'panel-lock-err', deleted: false, payload: { id: 'panel-lock-err', origin: 'panel', entries: [{ state: 'sending' }] } }],
          (next) => { fallbackObserved = next; },
          () => false,
          {
            getHeldLocks: async () => { throw new Error('locks query denied'); },
            recoverOrphaned: () => { fallbackRecoveries += 1; },
          },
        );
        assert.equal(await refreshLocksError(), 1);
        assert.equal(fallbackObserved, 1);
        assert.equal(fallbackRecoveries, 0, 'Locks query failure must not trigger speculative recovery');
      } finally {
        console.warn = origWarn;
      }
    }

    // Once outbox-store has loaded, stale cold refreshes become no-ops.
    observed = 2;
    storeLoaded = true;
    rowsToReturn = [{ id: 'panel-orphan', deleted: false, payload: { id: 'panel-orphan', origin: 'panel', entries: [{ state: 'sending' }] } }];
    await refreshCold();
    assert.equal(observed, 2, 'Cold refresher must not overwrite count once outbox-store owns it');
    assert.equal(recoveredBatches.length, 2, 'Cold refresher must not trigger recovery once outbox-store owns it');

    // Lazy-loading outbox-store.ts and pre-load initialize() emit() must NOT clobber
    // the cold-tab running count N -> 0 before hydration replaces `entries`.
    useBcfOutboxRunningCount.setState(2);
    const { initializeBcfOutbox, useBcfOutbox } = await import('../lib/bcf-publication/outbox-store.js');
    const previous = useBcfOutbox.getState();
    restoreOutbox = () => useBcfOutbox.setState(previous);
    assert.equal(
      useBcfOutboxRunningCount.getState(),
      2,
      'Lazy-loading outbox-store.ts must not clobber cold-tab running count before hydration',
    );

    const initial = useBcfOutbox.getState();
    useBcfOutbox.setState({
      entries: initial.entries,
      status: { ...initial.status, phase: 'loading' },
    });
    assert.equal(
      useBcfOutboxRunningCount.getState(),
      2,
      'Pre-load initialize() emit() with unchanged entries reference must not clobber cold-tab running count',
    );

    const makeEntry = (id: string, state: OutboxEntry['state']): OutboxEntry => ({
      id,
      operation: 'createTopic',
      topicGuid: `topic-${id}`,
      payload: {},
      digest: `digest-${id}`,
      state,
      attempts: 1,
      queuedAt: '2026-01-01T00:00:00.000Z',
    });
    const makePublication = (id: string, entries: OutboxEntry[]): BcfPublication => ({
      version: 1,
      id,
      origin: 'panel',
      target: { serverUrl: 'https://example.invalid', projectId: 'p1', projectName: 'P1', userId: 'u1' },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      entries,
    });

    // Hydration replaces `entries` with a fresh array reference, handing over authoritative count.
    useBcfOutbox.setState({
      entries: [
        makePublication('pub-1', [makeEntry('e1', 'sending')]),
        makePublication('pub-2', [makeEntry('e2', 'done')]),
      ],
    });
    assert.equal(useBcfOutboxRunningCount.getState(), 1);

    useBcfOutbox.setState({ entries: [] });
    assert.equal(useBcfOutboxRunningCount.getState(), 0);
    await initializeBcfOutbox();
  } finally {
    restoreOutbox?.();
    useBcfOutboxRunningCount.setState(previousRunningCount);
  }
});

test('scriptEditorOps.lazy stays null cold, retries after failure, and hydrates real edit ops', async () => {
  const lazyPath = resolve(VIEWER_SRC, 'store/slices/scriptEditorOps.lazy.ts');
  assert.equal(existsSync(lazyPath), true, 'Expected boot-light store/slices/scriptEditorOps.lazy.ts');
  const { createScriptEditorOpsLazy, ensureScriptEditorOpsRuntime } = await import('../store/slices/scriptEditorOps.lazy.js');

  let attempts = 0;
  const fakeRuntime: {
    applyScriptEditOperations: typeof applyScriptEditOperations;
    validateScriptReplacementCandidate: typeof validateScriptReplacementCandidate;
  } = {
    applyScriptEditOperations: () => ({
      ok: false,
      error: 'stub',
      appliedOpIds: [],
      content: '',
      selection: { from: 0, to: 0 },
      revision: 0,
      changes: [],
      status: 'semantic_error',
    }),
    validateScriptReplacementCandidate: () => ({ ok: true, detachedDiagnostics: [] }),
  };
  const lazy = createScriptEditorOpsLazy(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('transient network failure');
    return fakeRuntime;
  });

  assert.equal(lazy.getScriptEditorOps(), null);
  await assert.rejects(() => lazy.ensureScriptEditorOpsRuntime(), /transient network failure/);
  assert.equal(lazy.getScriptEditorOps(), null, 'Failed load must not leave poisoned cache');

  const hydrated = await lazy.ensureScriptEditorOpsRuntime();
  assert.equal(hydrated, fakeRuntime);
  assert.equal(lazy.getScriptEditorOps(), fakeRuntime);
  assert.equal(attempts, 2);

  const realRuntime = await ensureScriptEditorOpsRuntime();
  assert.equal(typeof realRuntime.applyScriptEditOperations, 'function');
  assert.equal(typeof realRuntime.validateScriptReplacementCandidate, 'function');
});

test('extracted boot-light modules preserve exact export parity with full runtimes', async () => {
  const modeLabelsPath = resolve(VIEWER_SRC, 'components/viewer/tools/measure-modes/mode-labels.ts');
  const prismBoundsPath = resolve(VIEWER_SRC, 'lib/zones/prism-bounds.ts');
  const animSettingsPath = resolve(VIEWER_SRC, 'components/viewer/schedule/animation-settings.ts');

  assert.equal(existsSync(modeLabelsPath), true, 'Expected tools/measure-modes/mode-labels.ts');
  assert.equal(existsSync(prismBoundsPath), true, 'Expected lib/zones/prism-bounds.ts');
  assert.equal(existsSync(animSettingsPath), true, 'Expected schedule/animation-settings.ts');

  const modeLabels = await import('../components/viewer/tools/measure-modes/mode-labels.js');
  const prismBounds = await import('../lib/zones/prism-bounds.js');
  const animSettings = await import('../components/viewer/schedule/animation-settings.js');

  assert.equal(modeLabels.MEASURE_MODE_LABELS, MEASURE_MODE_LABELS);
  assert.equal(prismBounds.isConvexFootprint, isConvexFootprint);
  assert.equal(prismBounds.footprintBounds, footprintBounds);
  assert.equal(prismBounds.normalizePrismBounds, normalizePrismBounds);
  assert.equal(animSettings.DEFAULT_ANIMATION_SETTINGS, DEFAULT_ANIMATION_SETTINGS);
  assert.equal(animSettings.DEFAULT_PALETTE, DEFAULT_PALETTE);

  const square: ReadonlyArray<readonly [number, number]> = [[0, 0], [4, 0], [4, 2], [0, 2]];
  const concave: ReadonlyArray<readonly [number, number]> = [[0, 0], [4, 0], [2, 1], [4, 4], [0, 4]];
  assert.equal(prismBounds.isConvexFootprint(square), true);
  assert.equal(prismBounds.isConvexFootprint(concave), false);
  assert.deepEqual(prismBounds.footprintBounds(square), [0, 0, 4, 2]);
  const normalized = prismBounds.normalizePrismBounds({
    center: [0, 5, 0] as [number, number, number],
    size: [1, 3, 1] as [number, number, number],
    rotationY: 0.7,
    footprint: square,
  });
  assert.deepEqual(normalized.center, [2, 5, 1]);
  assert.deepEqual(normalized.size, [4, 3, 2]);
  assert.equal(normalized.rotationY, 0);
});

test('locale-activation skips non-English loader on English and lazily validates non-English catalogues', async () => {
  const prevLocale = getLocale();
  let deLoads = 0;
  const warnings: unknown[][] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    const activator = createLocaleActivator({
      de: async () => {
        deLoads += 1;
        return { 'common.close': 'Schließen', 'nonexistent.wave2.key': 'ignored' };
      },
    });
    assert.equal(await activator.activate(['en']), 'en');
    assert.equal(deLoads, 0);

    assert.equal(await activator.activate(['de']), 'de');
    assert.equal(deLoads, 1);
    assert.ok(warnings.length >= 1, 'Expected lazy checkCatalogue to warn about invalid key');
  } finally {
    console.warn = origWarn;
    setLocale(prevLocale);
  }
});
