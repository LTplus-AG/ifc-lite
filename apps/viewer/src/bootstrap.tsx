/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewer bootstrap: everything the app entry does, behind one call.
 *
 * `main.tsx` is `mountViewer(document.getElementById('root')!)`. A host
 * application that builds this viewer from source and needs to compose in
 * its own pieces at build time (today: extra file-source providers, #5228)
 * writes its own entry that calls `mountViewer` with options, instead of
 * patching viewer source. This is build-time composition only: nothing here
 * loads code at runtime, and ordinary `.iflx` extensions gain no new reach.
 *
 * A host also chooses here which features its users see: `options.config`
 * (a `ViewerRuntimeConfig`, see `lib/features`) is applied before anything
 * renders. When the build sets `VITE_VIEWER_CONFIG_URL` the hosted entry
 * (`main-hosted.tsx`) fetches it; a host with its own entry passes the object.
 */

// MUST be the first import: disables React 19.2's dev-mode component-render
// Performance tracking before react-dom caches `supportsUserTiming`, so large-IFC
// geometry/dataStore props don't blow its recursive prop-diff to a RangeError/OOM
// (the load "stops halfway" stall). See disable-react-dev-perf-track.ts.
import './disable-react-dev-perf-track';
// Must run before react-dom: guards Node.removeChild/insertBefore so a browser
// translation extension mutating the DOM can't crash the reconciler. See
// harden-dom-mutations.ts (PostHog issues #1229/#1230/#1232).
import './harden-dom-mutations';
// Before anything that reads `location` (analytics, routing, share links):
// takes a local-agent pairing link's one-time code out of the address bar
// (#9523). Imports nothing; see lib/agent-bridge/pairing-fragment.ts.
import './lib/agent-bridge/pairing-fragment.boot';
import './registry-launch-location';
// Before react-dom too: under ?perfTrace=1, switches the #6957 counters on
// before the store and renderer exist, and counts React commits.
import './lib/perf/reactCommits';
import { PERF_TRACE_ENABLED } from './lib/perf/perfTraceFlag';
import { loadTracerReady } from './lib/perf/loadTrace';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { useViewerStore } from './store';
import './index.css';
import 'maplibre-gl/dist/maplibre-gl.css';
// Discover contributed `i18n/locales/<tag>.ts` catalogues; `startLocales` activates the
// negotiated one at mount (Settings choice, host locale, browser languages; English default).
import { startLocales } from './i18n/locales.boot';
import { installWasmVersionSkewRecovery } from './lib/wasm-version-skew';
import { importOptionalChunk, installChunkVersionSkewRecovery } from './lib/chunk-version-skew';
import { scheduleWasmPrewarm, scheduleFastPath } from './lib/wasm-prewarm';
import { initializeUserContent } from './lib/storage/content-boot';
import type { FileSourceProviderFactory } from './services/sources/source-host';
// After the pairing-fragment strip, like every module that may report (pairing-fragment.boot.test.ts).
import './lib/analytics';
import { applyRuntimeConfig } from './lib/features/runtime-start';
import { isFeatureEnabled } from './lib/features';
import { setPhotorealProject } from './lib/photoreal/photoreal-settings-store';
import {
  applyProcessingConfig,
  effectiveFederation,
  type FiledProcessedModelRequest,
  type OpenProcessedModelOptions,
  type ProcessedModelRequest,
} from './lib/processed-model';
import { linkIconFont } from './lib/features/icon-font';
import type { ViewerRuntimeConfig } from './lib/features/runtime-config';
import { onClashRunComplete, type ClashRunCompleteListener, type ClashRunListenerOptions } from './lib/clash/host-run-listeners';
import { applyView, captureView, onViewSaved, type HostViewApplyReport, type HostViewSavedListener } from './lib/host-view/host-view-bridge';
import type { HostSavedView } from './lib/host-view/host-view';
import { onClashDecision, type ClashDecisionInput, type ClashDecisionListener } from './lib/clash/host-decisions';
import { applyClashDecisions } from './lib/clash/host-decisions-apply';
import { afterSceneSettled, isSceneSettled } from './lib/scene-settled';

export type { FileSourceProviderFactory } from './services/sources/source-host';
export type { ViewerRuntimeConfig } from './lib/features/runtime-config';
export type { OpenProcessedModelOptions, ProcessedModelRequest } from './lib/processed-model';
export type {
  ClashRunCompleteEvent,
  ClashRunCompleteListener,
  ClashRunHostSlot,
  ClashRunListenerOptions,
} from './lib/clash/host-run-listeners';
export type { HostSavedView, HostViewCamera, HostViewElement, HostViewPlane, HostViewVec3 } from './lib/host-view/host-view';
export type { HostViewApplyReport, HostViewSavedEvent, HostViewSavedListener } from './lib/host-view/host-view-bridge';
export type { ClashDecisionEvent, ClashDecisionInput, ClashDecisionListener } from './lib/clash/host-decisions';

export interface ViewerBootstrapOptions {
  /**
   * File-source providers (implementations of `FileSourceProvider` from
   * `@ifc-lite/plugin-api`) to register after the built-in ones. Each factory
   * is constructed and registered independently through
   * `SourceHost.register()`, so it gets the same version, duplicate-name and
   * relay checks, the same sandboxed `PluginContext` (https + allowed-domain
   * fetch, no ambient credentials, no redirects, bounded retries, namespaced
   * storage), and the same failure reporting as a built-in: one that throws
   * or is refused appears in the Sources panel as "failed to register" and
   * never stops any other provider from loading.
   */
  readonly sourceProviders?: readonly FileSourceProviderFactory[];
  /**
   * What this deployment shows its users: which catalogue features are on
   * (`features.json` in the build lists them) and the preferred locale.
   * Omitted, every feature is on. Fixed for the lifetime of the page.
   *
   * This is presentation, not protection: a feature that is off is not
   * rendered, but its code still ships. Enforce on the server whatever must
   * not happen.
   */
  readonly config?: ViewerRuntimeConfig;
  /** Initial processed model. Takes precedence over the configured start model and page URL. */
  readonly processedModel?: FiledProcessedModelRequest;
}

export interface ViewerHandle {
  /** Open a stored model, optionally using a processing server for that request and its Retry. */
  openProcessedModel(model: ProcessedModelRequest, options?: OpenProcessedModelOptions): void;
  /** Change the default processing server for subsequent requests, including enabled uploads. */
  setProcessingServerUrl(url: string): void;
  /**
   * Receive every completed clash run as a `ClashRunDocument` (labelled
   * `browser-submitted`), e.g. to store it per coordination round. Off until
   * called; returns the unsubscribe. The viewer sends nothing anywhere itself.
   */
  onClashRunComplete(listener: ClashRunCompleteListener, options?: ClashRunListenerOptions): () => void;
  /**
   * Receive each review decision the user makes on a clash (open, resolved,
   * accepted, ignored), matched to the findings of the latest run document
   * delivered with the same `options` object as `onClashRunComplete`.
   * Returns the unsubscribe.
   */
  onClashDecision(listener: ClashDecisionListener, options?: ClashRunListenerOptions): () => void;
  /**
   * Show decisions the host stored, by `legacyKey`, without echoing them to `onClashDecision`.
   * All or nothing: throws, naming each malformed entry, and writes none when any is malformed.
   * Returns how many were written.
   */
  applyClashDecisions(decisions: readonly ClashDecisionInput[]): number;
  /**
   * Show a saved view: camera, visible models, hidden and isolated elements,
   * section. Rejects on a malformed view or before the renderer is mounted.
   * To open at a view, name it in the configuration (`open.view`) instead.
   */
  applyView(view: HostSavedView): Promise<HostViewApplyReport>;
  /** The current view, in the shape `applyView` and `open.view` accept. */
  captureView(): Promise<HostSavedView>;
  /**
   * Receive the view each time the user chooses "Save view". The action is
   * offered only while a listener is registered; returns the unsubscribe.
   */
  onViewSaved(listener: HostViewSavedListener): () => void;
}

let prepared = false;

/**
 * Everything the start needs that does not depend on the host's
 * configuration. The hosted entry runs it while the configuration is still
 * on its way; `mountViewer` runs it too, so a stock start is unchanged.
 */
export function prepareViewer(): void {
  if (prepared) return;
  prepared = true;
  initializeUserContent();

  // WASM engine-binary recovery — the sibling of the chunk recovery below for the
  // `ifc-lite_bg.wasm` binary, which wasm-bindgen fetches inside a worker and so
  // is invisible to Vite's `vite:preloadError`. When a deploy rotates the hashed
  // wasm under an open tab the lazy fetch 404s (served as text/plain) and the
  // engine throws an `application/wasm` MIME error (#1363); reload at most once, and only onto a
  // newer version with nothing open (#14702, lib/missing-file.ts),
  // to pull the current deployment's assets.
  installWasmVersionSkewRecovery();

  // Post-mount chunk recovery — complements the inline boot self-heal in
  // index.html. The boot watchdog handles the ENTRY failing to load; this handles
  // a LAZY chunk (exporters / ids / bcf / sandbox …) 404ing after a newer deploy
  // ships fresh hashes mid-session. Vite dispatches `vite:preloadError` for that;
  // reload at most once (sessionStorage-bounded) to pull the matching new chunks. See
  // chunk-version-skew.ts for why the reload must NOT suppress Vite's re-throw.
  installChunkVersionSkewRecovery();
}

/** Mounts the viewer into `container`. Call once, from the app entry. */
export function mountViewer(container: HTMLElement, options: ViewerBootstrapOptions = {}): ViewerHandle {
  prepareViewer();
  // The feature set and analytics, then the locale, before anything renders.
  const config = applyRuntimeConfig(options.config);
  if (isFeatureEnabled('view.render')) {
    setPhotorealProject(useViewerStore.getState().models.values());
    useViewerStore.subscribe((state, previous) => {
      if (state.models !== previous.models) setPhotorealProject(state.models.values());
    });
  }
  void startLocales(config?.locale);
  // The processing server and a start model; the viewer's autoload takes the request once it mounts.
  const handle: ViewerHandle = { ...applyProcessingConfig(config, options.processedModel), onClashRunComplete, onClashDecision, applyClashDecisions, applyView, captureView, onViewSaved };
  // A stock build embedded by a host: the same calls as window messages (lib/host-bridge), only when configured.
  const host = config?.host;
  if (host) void import('./lib/host-bridge/post-message-bridge').then(({ startHostBridge }) => startHostBridge(host, handle, effectiveFederation(config, options.processedModel), (id) => useViewerStore.getState().models.get(id)?.processedModel?.sha256 ?? null), (error: unknown) => console.error('[host bridge] not started', error));
  // Pull the engine binary down before a local pick, once the start model is known.
  scheduleWasmPrewarm();
  // The model tree's icon font, a third-party request; viewer only (the embed has no tree).
  linkIconFont();

  const render = () => ReactDOM.createRoot(container).render(
    <React.StrictMode>
      <App sourceProviders={options.sourceProviders} />
    </React.StrictMode>
  );
  // Trace mode only: mount after the recording tracer exists, so a load can't
  // start on the no-op tracer and lose its spans. A normal boot renders at once.
  if (PERF_TRACE_ENABLED) void loadTracerReady.then(render);
  else render();

  // Spare parser + small-file geometry workers, prepared at idle (lib/fast-path).
  // The runtime is its own chunk and applies its own gates (build env, URL kill
  // switch, a host that leaves no way to open a model). It stays here, not in prepareViewer, so a hosted start whose
  // configuration fails never spawns workers.
  scheduleFastPath();

  // `?a2uiDemo=1` plays a recorded A2UI chat reply once a model loads (docs/architecture/a2ui.md).
  if (new URLSearchParams(window.location.search).has('a2uiDemo')) {
    import('./lib/a2ui/demo').then((m) => m.armA2uiDemo(useViewerStore), (error: unknown) => console.warn('[a2ui] demo unavailable', error));
  }

  // Wait for the first model to settle, draw, and go idle before downloading the schema warmer and its tables.
  let schemaWarmScheduled = false;
  let cancelSchemaWarm: (() => void) | null = null;
  const runSchemaWarm = () => {
    const state = useViewerStore.getState();
    if (!isSceneSettled(state) || (state.models.size === 0 && !state.ifcDataStore)) {
      schemaWarmScheduled = false;
      return;
    }
    unsubscribeSchemaWarm();
    void import('./lib/schema-tables/warm-schema-tables').then(({ startSchemaTableWarm }) => { startSchemaTableWarm(); })
      .catch((err: unknown) => { console.warn('[schema-table warm] not started:', err); });
  };
  const startSchemaWarm = (state: ReturnType<typeof useViewerStore.getState>) => {
    if (schemaWarmScheduled || !isSceneSettled(state) || (state.models.size === 0 && !state.ifcDataStore)) return;
    schemaWarmScheduled = true;
    cancelSchemaWarm?.();
    cancelSchemaWarm = afterSceneSettled((settled) => {
      cancelSchemaWarm = null;
      if (!settled) { schemaWarmScheduled = false; return; }
      if (typeof requestIdleCallback === 'function') requestIdleCallback(runSchemaWarm, { timeout: 2000 });
      else setTimeout(runSchemaWarm, 1500);
    }, () => {
      const current = useViewerStore.getState();
      return current.models.size > 0 || current.ifcDataStore !== null;
    });
  };
  const unsubscribeSchemaWarm = useViewerStore.subscribe(startSchemaWarm);
  startSchemaWarm(useViewerStore.getState());

  const scheduleOfflineBoot = () => {
    void importOptionalChunk(async () => {
      const { startOfflineAndOpfsBoot } = await import('./lib/offline-opfs-boot');
      startOfflineAndOpfsBoot();
    }, (err) => { console.warn('[offline-opfs-boot] skipped:', err); });
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(scheduleOfflineBoot, { timeout: 1500 });
  else setTimeout(scheduleOfflineBoot, 0);

  return handle;
}
