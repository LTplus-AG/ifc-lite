/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Read-only unbounded local IFC streaming capability guardrails, HUD badge,
 * and i18n coverage (#13165).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { cleanup, render } from '@/test/render';
import { useViewerStore } from '@/store';
import {
  dataMutationPermission,
  isMutationDenialReason,
  mutationDenialKey,
  mutationDenialMessage,
  mutationPermission,
} from '@/store/mutation-permission';
import { modelWorkspaceTarget, resolveModelId } from '@/lib/commands/modeling/workspace-target';
import { mutationRefusal } from '@/lib/agent-tools/operations/mutation-refusal';
import { nativeExportTarget } from '@/lib/agent-tools/operations/export-native-runtime';
import { exportNativeSceneOperations } from '@/lib/agent-tools/operations/export-native-scenes';
import { exportNativeViewOperations } from '@/lib/agent-tools/operations/export-native-view';
import { modelExportOperations } from '@/lib/agent-tools/operations/model-exports';
import { landXmlExportOperations } from '@/lib/agent-tools/operations/model-landxml';
import { operationArtifacts } from '@/lib/agent-tools/operations/artifacts';
import type { ViewerOperationContext } from '@/lib/agent-tools/operations/contract';
import { createMainViewerToolHost } from '@/lib/agent-tools/main-viewer-host';
import { createBimContext } from '@ifc-lite/sdk';
import { LocalBackend } from '@/sdk/local-backend';
import { createExportAdapter } from '@/sdk/adapters/export-adapter';
import { nativeExportBlockReason } from '@/lib/export/native-policy';
import { produceNativeEnergy } from '@/lib/export/native-energy';
import { produceNativeGlb } from '@/lib/export/native-glb';
import { produceNativeUsd } from '@/lib/export/native-scenes';
import { retainReleasedMeshProvenance } from '@/lib/released-mesh-provenance';
import { createClashDetection } from '@/lib/clash/clash-native-detection';
import { resolveInstancedExportGate } from '@/utils/instancedExport';
import { EXPORT_COMMANDS } from '@/components/viewer/toolbar/export-commands';
import { paletteAvailability } from '@/components/viewer/palette-availability';
import { paletteExportAvailability } from '@/components/viewer/palette-export-availability';
import { surfaceCommand } from '@/components/viewer/surface-command-registry';
import { ModelChangeReview } from '@/components/viewer/actions/ModelChangeReview';
import { ModelAuthoringReview } from '@/components/viewer/actions/ModelAuthoringReview';
import { EntityContextMenu } from '@/components/viewer/EntityContextMenu';
import { AnonymizedExportDialog } from '@/components/viewer/anonymized-export/AnonymizedExportDialog';
import { ExportDialogShell } from '@/components/viewer/ExportDialogShell';
import { ViewportHud } from '@/components/viewport-ui/hud/ViewportHud';
import { TooltipProvider } from '@/components/ui/tooltip';
import { en } from '@/i18n/en';
import { pack29De } from '@/i18n/locales/de/pack-29';
import { pack27Fr } from '@/i18n/locales/fr/pack-27';
import { pack33It } from '@/i18n/locales/it/pack-33';
import { pack31Ru } from '@/i18n/locales/ru/pack-31';

const initialState = useViewerStore.getState();

function seedUnboundedModel(fileSize = 4.7 * 1024 ** 3) {
  const model = {
    ...fixtureModel('unbounded-1', { entities: [{ expressId: 10, type: 'IfcWall', name: 'Wall' }] }),
    fileSize,
    isUnboundedStreaming: true,
  };
  useViewerStore.setState({
    ...initialState,
    ...fixtureModels(model),
    activeModelId: model.id,
    activeTool: 'select',
    editEnabled: false,
    workspaceMode: 'view',
    session: null,
    collabRole: null,
  });
  return model;
}

function seedNormalModel() {
  const model = fixtureModel('normal-1', { entities: [{ expressId: 10, type: 'IfcWall', name: 'Wall' }] });
  useViewerStore.setState({
    ...initialState,
    ...fixtureModels(model),
    activeModelId: model.id,
    activeTool: 'select',
    editEnabled: false,
    workspaceMode: 'view',
    session: null,
    collabRole: null,
  });
  return model;
}

describe('read-only unbounded local IFC streaming guardrails (#13165)', () => {
  beforeEach(() => {
    useViewerStore.setState(initialState);
  });

  afterEach(() => {
    cleanup();
    useViewerStore.setState(initialState);
  });

  it('blocks editing, authoring workspace entry, authoring tools, and mutations for unbounded models', () => {
    const model = seedUnboundedModel();
    const state = useViewerStore.getState();

    assert.equal(isMutationDenialReason('unbounded-read-only'), true);
    assert.deepEqual(mutationPermission(state, model.id), { allowed: false, reason: 'unbounded-read-only' });
    assert.deepEqual(dataMutationPermission(state, model.id), { allowed: false, reason: 'unbounded-read-only' });
    assert.deepEqual(mutationPermission(state), { allowed: false, reason: 'unbounded-read-only' });
    assert.equal(mutationDenialKey('unbounded-read-only'), 'mutationPermission.unboundedReadOnly');
    assert.match(mutationDenialMessage('unbounded-read-only'), /read-only streaming/i);

    const refusal = mutationRefusal('unbounded-read-only', model.id);
    assert.equal(refusal.code, 'PERMISSION_DENIED');
    assert.deepEqual(refusal.details, { denial: 'unbounded-read-only', reason: 'disabled' });

    assert.equal(resolveModelId(state, model.id), null);
    assert.equal(modelWorkspaceTarget(state), null);
    assert.equal(state.enterModelWorkspace(), false);
    state.setEditEnabled(true);
    assert.equal(useViewerStore.getState().editEnabled, false);
    state.toggleEditEnabled();
    assert.equal(useViewerStore.getState().editEnabled, false);
    state.setActiveTool('command');
    assert.equal(useViewerStore.getState().activeTool, 'select');
    assert.equal(useViewerStore.getState().editEnabled, false);
    state.setActiveTool('cesium-placement');
    assert.equal(useViewerStore.getState().activeTool, 'select');
    assert.equal(useViewerStore.getState().editEnabled, false);
  });

  it('#13218 enforces whole-session read-only mutation, workspace, and export gates even if a normal model coexists', () => {
    const normal = fixtureModel('normal-coexist', { entities: [{ expressId: 11, type: 'IfcWall', name: 'Normal' }] });
    const streamed = {
      ...fixtureModel('unbounded-coexist', { idOffset: 1000, entities: [{ expressId: 12, type: 'IfcWall', name: 'Streamed' }] }),
      isUnboundedStreaming: true,
    };
    useViewerStore.setState({
      ...initialState,
      ...fixtureModels(normal),
      activeModelId: normal.id,
      activeTool: 'measure',
      editEnabled: true,
      collabRole: null,
    });
    useViewerStore.setState({
      ...fixtureModels(normal, streamed),
      activeModelId: normal.id,
    });
    const state = useViewerStore.getState();
    assert.equal(state.editEnabled, false, 'adding an unbounded model exits edit mode');
    assert.equal(state.workspaceMode, 'view');
    assert.equal(state.activeTool, 'select', 'adding an unbounded model clears active measure tool');

    const forcedEditState = { ...state, editEnabled: true };
    assert.deepEqual(dataMutationPermission(forcedEditState, normal.id), { allowed: false, reason: 'unbounded-read-only' });
    assert.deepEqual(mutationPermission(forcedEditState, normal.id), { allowed: false, reason: 'unbounded-read-only' });
    const mixedRefusal = mutationRefusal('unbounded-read-only', normal.id);
    assert.equal(mixedRefusal.code, 'PERMISSION_DENIED');
    assert.deepEqual(mixedRefusal.details, { denial: 'unbounded-read-only', reason: 'disabled' });
    assert.equal(resolveModelId(forcedEditState, normal.id), null);
    assert.equal(modelWorkspaceTarget(forcedEditState, { modelId: normal.id }), null);
    assert.equal(resolveInstancedExportGate(normal.id, forcedEditState.models).canExport, false);
  });

  it('blocks measure, edit-mode, federation add-model, and non-screenshot exports while keeping screenshot available', async () => {
    const model = seedUnboundedModel();
    const state = useViewerStore.getState();

    state.setActiveTool('measure');
    assert.equal(useViewerStore.getState().activeTool, 'select');

    const ctx = { surface: 'palette' as const, addModel: () => {}, openFiles: () => {} };
    assert.deepEqual(
      paletteAvailability(surfaceCommand('tool:measure', 'palette'), ctx, state),
      { status: 'disabled', reasonKey: 'unboundedStreaming.readOnlyReason' },
    );
    assert.deepEqual(
      paletteAvailability(surfaceCommand('measure:point', 'palette'), ctx, state),
      { status: 'disabled', reasonKey: 'unboundedStreaming.readOnlyReason' },
    );
    assert.deepEqual(
      paletteAvailability(surfaceCommand('tool:edit-mode', 'palette'), ctx, state),
      { status: 'disabled', reasonKey: 'mutationPermission.unboundedReadOnly' },
    );
    assert.deepEqual(
      paletteAvailability(surfaceCommand('file:add-model', 'palette'), ctx, state),
      { status: 'disabled', reasonKey: 'unboundedStreaming.federationRefused' },
    );

    for (const cmd of EXPORT_COMMANDS) {
      const result = paletteExportAvailability(cmd);
      if (cmd.id === 'screenshot') {
        assert.deepEqual(result, { status: 'available' }, 'viewport screenshot remains available');
        assert.equal(nativeExportBlockReason('screenshot', state), null);
      } else {
        assert.deepEqual(
          result,
          { status: 'disabled', reasonKey: 'unboundedStreaming.readOnlyReason' },
          `export ${cmd.id} must be disabled on unbounded streaming model`,
        );
        const blockReason = nativeExportBlockReason(cmd.id, state);
        assert.ok(blockReason, `nativeExportBlockReason(${cmd.id}) must refuse`);
        assert.notEqual(blockReason, 'unboundedStreaming.readOnlyReason', 'must resolve to human-readable text, not a raw i18n key');
        assert.match(blockReason, /read-only streaming mode/i);
      }
    }

    const host = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) }));
    const commit = <T,>(write: () => T) => write();
    const opContext: ViewerOperationContext = {
      host,
      commit,
      commitAsync: async <T,>(write: () => Promise<T>) => write(),
      ownGeometry: async (work) => work(),
      retain: () => {},
      artifacts: operationArtifacts(host, commit),
      canEdit: () => false,
    };
    const viewPdfOp = exportNativeViewOperations.find((op) => op.id === 'exports.viewPdf');
    const glbOp = exportNativeSceneOperations.find((op) => op.id === 'exports.glb');
    const changedModelsOp = modelExportOperations.find((op) => op.id === 'exports.changedModels');
    const landXmlIfcOp = landXmlExportOperations.find((op) => op.id === 'exports.landXmlIfc');
    assert.ok(viewPdfOp && glbOp && changedModelsOp && landXmlIfcOp);
    for (const [op, input] of [
      [viewPdfOp, { scope: 'current-view', scale_mode: 'numerical', scale: 100, include_hidden_lines: false, render_mode: 'lines', include_scale_stamp: true }],
      [glbOp, { target_model_id: model.id, visible_only: false, include_metadata: false, lit: true, color_source: 'rendering' }],
      [changedModelsOp, {}],
      [landXmlIfcOp, { target_model_id: model.id }],
    ] as const) {
      await assert.rejects(
        () => op.execute(input, opContext),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.notEqual(err.message, 'unboundedStreaming.readOnlyReason');
          assert.match(err.message, /read-only streaming mode/i);
          return true;
        },
        `#13218 ${op.id} must return a human-readable refusal instead of a raw i18n key`,
      );
    }

    assert.equal(resolveInstancedExportGate(model.id, state.models).canExport, false);
    assert.throws(() => nativeExportTarget(model.id), /read-only unbounded streaming/i);
    await assert.rejects(
      () => produceNativeEnergy({ id: model.id, name: model.name, schemaVersion: 'IFC4' }, 'hbjson'),
      /read-only streaming mode/i,
    );
    const releasedMesh = {
      expressId: 10,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
      color: [0.8, 0.8, 0.8, 1] as [number, number, number, number],
    };
    retainReleasedMeshProvenance(releasedMesh);
    releasedMesh.positions = new Float32Array(0);
    releasedMesh.indices = new Uint32Array(0);
    const releasedGeometry = {
      meshes: [releasedMesh],
      totalTriangles: 1,
      totalVertices: 3,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } },
        shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } },
        hasLargeCoordinates: false,
      },
    };
    useViewerStore.setState({
      ...fixtureModels({ ...model, geometryResult: releasedGeometry }),
      activeModelId: model.id,
    });
    await assert.rejects(
      () => produceNativeGlb(model.id, { geometryResult: releasedGeometry }, {
        visibleOnly: false,
        includeMetadata: false,
        lit: true,
        colorSource: 'rendering',
      }),
      /read-only streaming mode/i,
      '#13218 produceNativeGlb rejects streaming models before released-geometry readback',
    );
    await assert.rejects(
      () => produceNativeUsd({
        id: model.id,
        name: model.name,
        ifcDataStore: model.ifcDataStore,
        schemaVersion: 'IFC4',
        sourceFile: new File(['ISO-10303-21;'], 'large.ifc'),
      }),
      /read-only streaming mode/i,
    );
  });

  it('#13218 blocks context-menu Export anonymized, AnonymizedExportDialog, ExportDialogShell, and SDK export adapter in streaming and mixed sessions', () => {
    const streamed = seedUnboundedModel();
    useViewerStore.getState().setAnonymizedExportRequested(true);
    assert.equal(useViewerStore.getState().anonymizedExportRequested, false, 'setAnonymizedExportRequested refuses while streaming');

    useViewerStore.getState().openContextMenu(10, 100, 100);
    render(<TooltipProvider><EntityContextMenu /></TooltipProvider>);
    const menuButtons = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')];
    const exportAnonBtn = menuButtons.find((btn) => /Export anonymized/i.test(btn.textContent ?? ''));
    assert.ok(exportAnonBtn, 'context menu renders Export anonymized item');
    assert.equal(exportAnonBtn.disabled, true, 'Export anonymized must be disabled for unbounded streaming');
    assert.match(exportAnonBtn.getAttribute('title') ?? '', /read-only streaming mode/i);
    cleanup();

    useViewerStore.setState({ anonymizedExportRequested: true });
    render(<AnonymizedExportDialog surface="context_menu" />);
    assert.equal(document.querySelector('[data-export-dialog-shell]'), null, 'host AnonymizedExportDialog refuses to open while streaming');
    cleanup();

    let shellExportCalls = 0;
    render(
      <ExportDialogShell
        open
        icon={null}
        title="Test Export"
        description="Test"
        cancelLabel="Cancel"
        exportLabel="Export"
        exportingLabel="Exporting"
        onExport={async () => { shellExportCalls++; return { success: true, message: 'ok' }; }}
      >
        <div>Body</div>
      </ExportDialogShell>,
    );
    const shellExportBtn = [...document.querySelectorAll<HTMLButtonElement>('[data-export-dialog-shell] button')]
      .find((btn) => btn.textContent?.trim() === 'Export');
    assert.ok(shellExportBtn);
    assert.equal(shellExportBtn.disabled, true, 'ExportDialogShell disables Export while streaming');
    assert.equal(shellExportCalls, 0);
    cleanup();

    const exportAdapter = createExportAdapter(useViewerStore);
    const streamedRef = [{ modelId: streamed.id, expressId: 10 }];
    assert.throws(() => exportAdapter.ifc(undefined, {}), /read-only streaming mode/i);
    assert.throws(() => exportAdapter.ifc(streamedRef, {}), /read-only streaming mode/i);
    assert.throws(() => exportAdapter.csv(streamedRef, { columns: ['Name'] }), /read-only streaming mode/i);
    assert.throws(() => exportAdapter.json(streamedRef, ['Name']), /read-only streaming mode/i);
    assert.throws(() => exportAdapter.download('data', 'out.txt', 'text/plain'), /read-only streaming mode/i);

    const normal = fixtureModel('normal-mixed', { entities: [{ expressId: 20, type: 'IfcWall', name: 'NormalWall' }] });
    useViewerStore.setState({
      ...fixtureModels(normal, { ...streamed, idOffset: 1000 }),
      activeModelId: normal.id,
    });
    const normalRef = [{ modelId: normal.id, expressId: 20 }];
    assert.throws(() => exportAdapter.ifc(normalRef, {}), /read-only streaming mode/i);
    assert.throws(() => exportAdapter.csv(normalRef, { columns: ['Name'] }), /read-only streaming mode/i);
    assert.throws(() => exportAdapter.json(normalRef, ['Name']), /read-only streaming mode/i);
    assert.throws(() => exportAdapter.download('data', 'out.txt', 'text/plain'), /read-only streaming mode/i);
  });

  it('refuses clash detection on unbounded streaming models', async () => {
    seedUnboundedModel();
    const runner = createClashDetection({
      runEpochRef: { current: 0 },
      runAbortRef: { current: null },
      discardSolidPresentation: () => {},
    });
    await runner.runAll();
    assert.match(useViewerStore.getState().clashError ?? '', /read-only streaming mode/i);
    assert.equal(useViewerStore.getState().clashErrorKind, 'unavailable');
  });

  it('#13218 shows read-only refusal instead of Turn on Edit mode in ModelChangeReview and ModelAuthoringReview', () => {
    seedUnboundedModel();
    const changeUi = render(
      <ModelChangeReview
        origin="test"
        batch={{
          version: 1,
          kind: 'model.changes',
          title: 'Rename wall',
          changes: [{
            op: 'attribute.set',
            target: { globalId: '0000000000000000000001' },
            name: 'Name',
            expected: 'Wall',
            value: 'New Wall',
          }],
        }}
      />,
    );
    assert.match(changeUi.textContent ?? '', /read-only streaming mode and cannot be edited/i);
    assert.equal(
      [...changeUi.querySelectorAll('button')].some((b) => /Turn on Edit mode/i.test(b.textContent ?? '')),
      false,
      'ModelChangeReview must not render Turn on Edit mode for unbounded streaming models',
    );
    cleanup();

    const authoringUi = render(
      <ModelAuthoringReview
        origin="test"
        batch={{
          version: 1,
          kind: 'model.authoring',
          title: 'Delete wall',
          units: 'mm',
          frame: 'storey-local',
          operations: [{
            op: 'element.delete',
            target: { globalId: '0000000000000000000001', ifcClass: 'IfcWall', name: 'Wall' },
          }],
        }}
      />,
    );
    assert.match(authoringUi.textContent ?? '', /read-only streaming mode and cannot be edited/i);
    assert.equal(
      [...authoringUi.querySelectorAll('button')].some((b) => /Turn on Edit mode/i.test(b.textContent ?? '')),
      false,
      'ModelAuthoringReview must not render Turn on Edit mode for unbounded streaming models',
    );
  });

  it('renders UnboundedStreamingBanner only when an unbounded model is open and formats file sizes', async () => {
    const loadModule = async <T,>(loader: () => Promise<T>): Promise<T | null> => {
      try {
        return await loader();
      } catch {
        // swallow-ok: revert-oracle tests observe missing new modules as assertion failures rather than load failures
        return null;
      }
    };
    const [bannerMod, guardMod] = await Promise.all([
      loadModule(() => import('@/components/viewer/UnboundedStreamingBanner')),
      loadModule(() => import('@/store/unboundedStreaming')),
    ]);
    assert.ok(bannerMod, 'UnboundedStreamingBanner module must be present');
    assert.ok(guardMod, 'unboundedStreaming helper module must be present');
    const { UnboundedStreamingBanner } = bannerMod;
    const { formatStreamingFileSize, getUnboundedStreamingModel, hasUnboundedStreamingModel } = guardMod;

    seedNormalModel();
    assert.equal(hasUnboundedStreamingModel(useViewerStore.getState().models), false);
    assert.equal(getUnboundedStreamingModel(useViewerStore.getState().models), null);
    render(<><ViewportHud /><UnboundedStreamingBanner /></>);
    assert.equal(document.querySelector('[data-unbounded-streaming-chip]'), null);
    cleanup();

    const streamed = seedUnboundedModel(4.7 * 1024 ** 3);
    assert.equal(hasUnboundedStreamingModel(useViewerStore.getState().models), true);
    assert.equal(getUnboundedStreamingModel(useViewerStore.getState().models)?.id, streamed.id);
    render(<><ViewportHud /><UnboundedStreamingBanner /></>);
    const chip = document.querySelector('[data-unbounded-streaming-chip="true"]');
    assert.ok(chip, 'streaming HUD chip renders for unbounded model');
    assert.match(chip.textContent ?? '', /4\.70 GiB/);
    assert.match(chip.textContent ?? '', /Read-only/);
    assert.match(chip.getAttribute('aria-label') ?? '', /4\.70 GiB/);
    cleanup();

    seedUnboundedModel(0);
    render(<><ViewportHud /><UnboundedStreamingBanner /></>);
    const unsizedChip = document.querySelector('[data-unbounded-streaming-chip="true"]');
    assert.ok(unsizedChip, 'streaming HUD chip still renders when fileSize is absent');
    assert.equal(unsizedChip.textContent, 'Streaming · Read-only');
    assert.equal(unsizedChip.getAttribute('aria-label'), 'Read-only large-file streaming mode');

    assert.equal(formatStreamingFileSize(106 * 1024 ** 3), '106.0 GiB');
    assert.equal(formatStreamingFileSize(512 * 1024 ** 2), '512 MiB');
    assert.equal(formatStreamingFileSize(512 * 1024), null);
    assert.equal(formatStreamingFileSize(0), null);
    assert.equal(formatStreamingFileSize(Number.NaN), null);
    assert.equal(formatStreamingFileSize(undefined), null);
  });

  it('ships complete EN/DE/FR/IT/RU translations for unbounded streaming keys', () => {
    const keys = [
      'mutationPermission.unboundedReadOnly',
      'unboundedStreaming.readOnlyReason',
      'unboundedStreaming.federationRefused',
      'unboundedStreaming.chip.label',
      'unboundedStreaming.chip.labelWithSize',
      'unboundedStreaming.chip.title',
      'unboundedStreaming.chip.aria',
      'unboundedStreaming.chip.ariaWithSize',
    ] as const;

    const packs: readonly Record<string, unknown>[] = [en, pack29De, pack27Fr, pack33It, pack31Ru];
    for (const pack of packs) {
      for (const key of keys) {
        const value = pack[key];
        assert.equal(typeof value, 'string', `missing translation for ${key}`);
        assert.ok(typeof value === 'string' && value.length > 0, `empty translation for ${key}`);
      }
      const sized = pack['unboundedStreaming.chip.labelWithSize'];
      assert.equal(typeof sized, 'string');
      assert.match(String(sized), /\{size\}/);
      const sizedAria = pack['unboundedStreaming.chip.ariaWithSize'];
      assert.equal(typeof sizedAria, 'string');
      assert.match(String(sizedAria), /\{size\}/);
    }
  });
});
