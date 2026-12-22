/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single id → panel-component map (#1208 follow-up).
 *
 * The unified sidebar, the floating-panel host (#1201) and the pop-out
 * windows all need to render the *same* panel body for a given id. Keeping
 * the switch here means a panel only has to be wired once, and the three
 * hosts stay in lock-step.
 */

import {
  loadBcfPanel, loadValidationPanel, loadLensPanel, loadGanttPanel, loadListPanel, loadExtensionsPanel,
  loadRenderPanel, loadRoomPanel, loadChangesPanel, loadChangeSetPanel, loadPlacementPanel, loadModelInspectorPanel,
  loadZonesPanel, loadCostPanel, loadMeasurementsPanel,
} from './deferred-panel-modules';
import { DeferredPanel } from './DeferredPanel';
import { stopPhotorealLazily } from '@/lib/photoreal/photoreal-state';
import { AssistantSourceContext } from '@/components/viewer/assistant/assistant-source-context';
import { Suspense, type ReactNode } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { panelModelGateMode, type WorkspacePanelId } from './registry';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { HierarchyPanelHost } from '@/components/viewer/HierarchyPanelHost';
import { PropertiesPanelHost } from '@/components/viewer/PropertiesPanelHost';
const LcaPanel = lazyChunk(() => import('@/components/viewer/lca/LcaPanel').then(module => ({ default: module.LcaPanel })));
const InfluxPanel = lazyChunk(() => import('@/components/viewer/influx/InfluxPanel').then(module => ({ default: module.InfluxPanel })));

const ComparePanel = lazyChunk(() => import('@/components/viewer/ComparePanel').then(module => ({ default: module.ComparePanel })));
const ClashPanel = lazyChunk(() => Promise.all([
  import('@/components/viewer/ClashPanel'),
  ensureMutationAuthoringRuntime(),
]).then(([module]) => ({ default: module.ClashPanel })));
// Opened on demand; kept off the boot path (eager-bundle ratchet, #8341).
const LoadReportPanel = lazyChunk(() => import('@/components/viewer/LoadReportPanel').then((m) => ({ default: m.LoadReportPanel })));
const SolarAnalysisPanel = lazyChunk(() => import('@/components/viewer/solar-analysis/SolarAnalysisPanel'));
const EnvironmentPanel = lazyChunk(() => import('@/components/viewer/EnvironmentPanel').then((m) => ({ default: m.EnvironmentPanel })));
const SiteWorkspacePanel = lazyChunk(() => import('@/components/viewer/site-workspace/SiteWorkspacePanel').then((m) => ({ default: m.SiteWorkspacePanel })));
import { PanelModelGate } from '@/components/viewer/PanelModelGate';
import { isPanelAvailable } from './availability';
import { TOUR_ANCHORS, tourAnchor } from '@/lib/tours/anchors';
import { loadIdsStudioRuntime } from '@/lib/ids-studio/runtime-loader';
import { lazyViewerRuntimeChunk } from '@/sdk/lazy-viewer-runtime';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';
import { useViewerStore } from '@/store';
// Lazy: the Layers panel pulls in @ifc-lite/merge (engine + blake3); a
// dynamic chunk keeps it out of the initial bundle until first opened.
const LayersPanel = lazyChunk(() =>
  import('@/components/viewer/layers/LayersPanel').then((m) => ({ default: m.LayersPanel })),
);
// Lazy: the Sources panel (cloud-source browser + provider plumbing) is only
// needed once a user opens it — keep it out of the first-paint bundle.
const SourcesPanel = lazyChunk(() =>
  import('@/components/sources/SourcesPanelHost').then((m) => ({ default: m.SourcesPanelHost })),
);

// Lazy: the Point Clouds panel carries scan-to-BIM detection, review and creation (#6894);
// it stays out of the first-paint bundle until first opened.
const PointCloudPanel = lazyChunk(() => Promise.all([
  import('@/components/viewer/PointCloudPanel'),
  ensureMutationAuthoringRuntime(),
]).then(([m]) => ({ default: m.PointCloudPanel })));
// Lazy: the Charts panel pulls in ECharts; it stays out of the first-paint bundle.
const ChartsPanel = lazyChunk(() => import('@/components/viewer/charts/ChartsPanel').then((m) => ({ default: m.ChartsPanel })));
const DocumentPanel = lazyChunk(() => import('@/components/viewer/document/DocumentPanel').then((m) => ({ default: m.DocumentPanel })));
// Lazy: the Flow panel pulls in React Flow; it stays out of the first-paint bundle.
const FlowPanel = lazyViewerRuntimeChunk(async () => ({
  default: (await import('@/components/viewer/flow/FlowPanel')).FlowPanel,
}));
// Lazy: the drawing view pulls in its canvas, export and underlay code; its runtime
// (generation, persistence) is DrawingRuntimeHost, mounted eagerly in ViewportContainer.
const DrawingPanel = lazyChunk(() => Promise.all([
  import('@/components/viewer/drawing/DrawingPanel'),
  ensureMutationAuthoringRuntime(),
]).then(([m]) => ({ default: m.DrawingPanel })));
// Lazy: the filmstrip of saved basket views (#5508), out of the first-paint bundle like the other bottom panels.
const PresentationPanel = lazyChunk(() => import('@/components/viewer/presentation/PresentationPanel').then((m) => ({ default: m.PresentationPanel })));

const CodePanel = lazyViewerRuntimeChunk(async () => ({
  default: (await import('@/components/viewer/CodePanel')).CodePanel,
}));

const AssistantPanel = lazyViewerRuntimeChunk(async () => ({
  default: (await import('@/components/viewer/assistant/AssistantPanel')).AssistantPanel,
}));

const SemanticPanel = lazyChunk(() => Promise.all([
  import('@/components/viewer/SemanticPanel'),
  ensureMutationAuthoringRuntime(),
]).then(([m]) => ({ default: m.SemanticPanel })));
function SemanticPanelBody() {
  return <ChunkErrorBoundary label="Linked records panel"><Suspense fallback={null}><SemanticPanel /></Suspense></ChunkErrorBoundary>;
}

const ReviewPanel = lazyChunk(() => import('@/components/viewer/review/ReviewPanel').then(m => ({ default: m.ReviewPanel })));
function ReviewPanelBody({ onClose }: { onClose: () => void }) {
  return <ChunkErrorBoundary label="Review panel"><Suspense fallback={null}><ReviewPanel onClose={onClose} /></Suspense></ChunkErrorBoundary>;
}

// Lazy: IDS Studio pulls in the authoring core, lint rules and CodeMirror (IDS-030).
// The panel mounts only once the store's authoring runtime is installed, so the
// Studio slice's synchronous actions are always ready when the panel calls them.
const IdsStudioPanel = lazyChunk(() => Promise.all([
  import('@/components/viewer/ids-studio/IdsStudioPanel'),
  loadIdsStudioRuntime(),
]).then(([m]) => ({ default: m.IdsStudioPanel })));
function IdsStudioPanelBody() {
  return <ChunkErrorBoundary label="IDS Studio panel"><Suspense fallback={null}><IdsStudioPanel /></Suspense></ChunkErrorBoundary>;
}

const AppearancePanel = lazyChunk(() => Promise.all([
  import('@/components/viewer/appearance/AppearancePanel'),
  ensureMutationAuthoringRuntime(),
]).then(([m]) => ({ default: m.AppearancePanel })));

// Each lazy panel needs its own stable host identity. Reusing the boundary
// itself as the body can retain another panel's failed-chunk state on a switch.
function AppearancePanelBody() {
  return <ChunkErrorBoundary label="Appearance panel"><Suspense fallback={null}><AppearancePanel /></Suspense></ChunkErrorBoundary>;
}

function DocumentPanelBody() {
  return <ChunkErrorBoundary label="Document panel"><Suspense fallback={null}><DocumentPanel /></Suspense></ChunkErrorBoundary>;
}
function FlowPanelBody() {
  return <ChunkErrorBoundary label="Flow panel"><Suspense fallback={null}><FlowPanel /></Suspense></ChunkErrorBoundary>;
}

function DrawingPanelBody() {
  return <ChunkErrorBoundary label="Drawing panel"><Suspense fallback={null}><DrawingPanel /></Suspense></ChunkErrorBoundary>;
}

function PresentationPanelBody() {
  return <ChunkErrorBoundary label="Presentation panel"><Suspense fallback={null}><PresentationPanel /></Suspense></ChunkErrorBoundary>;
}

function ChartsPanelBody() {
  return <ChunkErrorBoundary label="Charts panel"><Suspense fallback={null}><ChartsPanel /></Suspense></ChunkErrorBoundary>;
}

function LoadReportPanelBody({ onClose }: { onClose: () => void }) {
  return <ChunkErrorBoundary label="Load report panel"><Suspense fallback={null}><LoadReportPanel onClose={onClose} /></Suspense></ChunkErrorBoundary>;
}

function LayersPanelBody({ onClose }: { onClose: () => void }) {
  return <ChunkErrorBoundary label="Layers panel"><Suspense fallback={null}><LayersPanel onClose={onClose} /></Suspense></ChunkErrorBoundary>;
}

function SourcesPanelBody({ onClose }: { onClose: () => void }) {
  return <Suspense fallback={null}><SourcesPanel onClose={onClose} /></Suspense>;
}

/**
 * Tiny indirection (formerly `ViewportOverlays`'s `PointCloudPanelMount`,
 * #5507) so the panel can subscribe to its own slice without pulling extra
 * state into every other panel body.
 */
function PointCloudPanelBody({ onClose }: { onClose: () => void }) {
  const assetCount = useViewerStore((s) => s.pointCloudAssetCount);
  // BIM↔scan deviation is a CROSS-MODEL operation: the point cloud is one
  // federated model, the BIM mesh is another. `renderer.computeDeviations()`
  // builds its BVH from EVERY mesh in the scene (`collectAllSceneMeshes`),
  // so the compute button must appear whenever ANY loaded model contributes
  // triangles — not just the active one. Gating on `s.geometryResult` (the
  // ACTIVE model's result) hid the button whenever the point cloud was the
  // active model (its synthetic geometryResult has totalTriangles === 0),
  // which is exactly the common case — so deviation could never be computed
  // and the colour mode showed every point at the ramp centre (grey). Sum
  // across all loaded models to mirror the scene the BVH is actually built from.
  const triangleCount = useViewerStore((s) => {
    let total = 0;
    for (const m of s.models.values()) total += m.geometryResult?.totalTriangles ?? 0;
    return total;
  });
  return (
    <ChunkErrorBoundary label="Point cloud panel">
      <Suspense fallback={null}><PointCloudPanel assetCount={assetCount} triangleCount={triangleCount} onClose={onClose} /></Suspense>
    </ChunkErrorBoundary>
  );
}

/**
 * Render the body for a workspace panel. `onClose` is the host's "close this
 * panel" handler (re-dock to Information, remove the float, or re-dock the
 * window). The Information panel ignores it — it is the always-on fallback —
 * and so do the bottom-strip panels (Script / Schedule / Lists / Charts /
 * Document / Flow / Drawing / Presentation), whose own close row #5498
 * retired in favour of the strip header's single Close.
 */
/** Closing the Render panel stops rendering, whichever header closes it. */
function stopRenderThen(onClose: () => void): () => void {
  return () => { stopPhotorealLazily(); onClose(); };
}

export function renderPanelBody(id: WorkspacePanelId, onClose: () => void): ReactNode {
  // Switched off by the host: render nothing, so the panel's chunk is never requested.
  if (!isPanelAvailable(id)) return null;
  const body = panelBody(id, onClose);
  const gate = panelModelGateMode(id);
  return <AssistantSourceContext panel={id}>{gate ? <PanelModelGate id={id} mode={gate} onClose={onClose}>{body}</PanelModelGate> : body}</AssistantSourceContext>;
}

function panelBody(id: WorkspacePanelId, onClose: () => void): ReactNode {
  switch (id) {
    case 'lca': return <ChunkErrorBoundary key="lca" label="LCA panel"><Suspense fallback={null}><LcaPanel onClose={onClose} /></Suspense></ChunkErrorBoundary>;
    case 'influx': return <ChunkErrorBoundary key="influx" label="InfluxDB 2"><Suspense fallback={null}><InfluxPanel /></Suspense></ChunkErrorBoundary>;
    case 'assistant': return <ChunkErrorBoundary label="Assistant panel"><Suspense fallback={null}><AssistantPanel /></Suspense></ChunkErrorBoundary>;
    case 'appearance': return <AppearancePanelBody />;
    // Hierarchy's home is the left slot (#1267); it is never routed to the right
    // pane / float / pop-out, but the case keeps the id to body map exhaustive.
    case 'hierarchy': return <HierarchyPanelHost />;
    // The anchor wraps every Information branch (entity, model metadata,
    // multi-selection, empty): the welcome tour's "Read its data" step broke
    // whenever the panel showed one of the branches that lacked it.
    case 'properties': return <div {...tourAnchor(TOUR_ANCHORS.propertiesPanel)} className="h-full"><PropertiesPanelHost /></div>;
    case 'compare': return <ChunkErrorBoundary key="compare" label="Compare models"><Suspense fallback={null}><ComparePanel onClose={onClose} /></Suspense></ChunkErrorBoundary>;
    case 'bcf': return <DeferredPanel id="bcf" onClose={onClose} load={loadBcfPanel} />;
    case 'validation': return <DeferredPanel id="validation" onClose={onClose} load={loadValidationPanel} />;
    case 'lens': return <DeferredPanel id="lens" onClose={onClose} load={loadLensPanel} />;
    case 'clash': return <ChunkErrorBoundary key="clash" label="Clash panel"><Suspense fallback={null}><ClashPanel onClose={onClose} /></Suspense></ChunkErrorBoundary>;
    case 'extensions': return <DeferredPanel id="extensions" onClose={onClose} load={loadExtensionsPanel} />;
    case 'script': return <ChunkErrorBoundary label="Script panel"><Suspense fallback={null}><CodePanel /></Suspense></ChunkErrorBoundary>;
    case 'gantt': return <DeferredPanel id="gantt" onClose={onClose} load={loadGanttPanel} />;
    case 'lists': return <DeferredPanel id="lists" onClose={onClose} load={loadListPanel} />;
    case 'collab': return <DeferredPanel id="collab" onClose={onClose} load={loadRoomPanel} />;
    case 'zones': return <DeferredPanel id="zones" onClose={onClose} load={loadZonesPanel} />;
    case 'loadReport': return <LoadReportPanelBody onClose={onClose} />;
    case 'changes': return <DeferredPanel id="changes" onClose={onClose} load={loadChangesPanel} />;
    case 'layers': return <LayersPanelBody onClose={onClose} />;
    case 'sources': return <SourcesPanelBody onClose={onClose} />;
    case 'charts': return <ChartsPanelBody />;
    case 'flow': return <FlowPanelBody />;
    case 'document': return <DocumentPanelBody />;
    case 'cost': return <DeferredPanel id="cost" onClose={onClose} load={loadCostPanel} />;
    case 'render': return <DeferredPanel id="render" load={loadRenderPanel} onClose={stopRenderThen(onClose)} />;
    case 'solarAnalysis': return <ChunkErrorBoundary key="solarAnalysis" label="Solar analysis"><Suspense fallback={null}><SolarAnalysisPanel onClose={onClose} /></Suspense></ChunkErrorBoundary>;
    case 'environment': return <ChunkErrorBoundary key="environment" label="Environment panel"><Suspense fallback={null}><EnvironmentPanel onClose={onClose} /></Suspense></ChunkErrorBoundary>;
    case 'site': return <ChunkErrorBoundary key="site" label="Site panel"><Suspense fallback={null}><SiteWorkspacePanel onClose={onClose} /></Suspense></ChunkErrorBoundary>;
    case 'drawing': return <DrawingPanelBody />;
    case 'presentation': return <PresentationPanelBody />;
    case 'pointclouds': return <PointCloudPanelBody onClose={onClose} />;
    case 'measurements': return <DeferredPanel id="measurements" onClose={onClose} load={loadMeasurementsPanel} />;
    case 'placement': return <DeferredPanel id="placement" onClose={onClose} load={loadPlacementPanel} />;
    case 'model': return <DeferredPanel id="model" onClose={onClose} load={loadModelInspectorPanel} />;
    case 'semantic': return <SemanticPanelBody />;
    case 'review': return <ReviewPanelBody onClose={onClose} />;
    case 'idsStudio': return <IdsStudioPanelBody />;
    case 'changeSets': return <DeferredPanel id="changeSets" onClose={onClose} load={loadChangeSetPanel} />;
  }
}
