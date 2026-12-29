/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TessellationQuality } from '@ifc-lite/geometry';
import type { Attribution } from '@ifc-lite/geodata-ch';
import type { SiteContextIssue } from '@ifc-lite/site-context';
import type { WorldwideAnchor } from '@/store/slices/siteContextSlice';
import type { LandXmlGeorefAssumptions } from './ingest/landXmlGeorefAssumptions.js';

/** Terminal Gaussian load result; publication alone is not completion. */
export type GaussianLoadOutcome = 'completed' | 'cancelled' | 'failed';
/** How a federated IFCX composition ended: `failed` covers a reported failure, a cancel, and a newer load superseding it before it registered (#12335). */
export type CompositionOutcome = 'loaded' | 'failed';

export interface CompositionReplacement {
  /** Refuse to supersede a primary load that started during layer reads. */
  requireIdle?: boolean;
  /** Called only after this primary load has cleared the previous scene. */
  onPrimaryReset?: () => void;
  /** What Retry on the error card does, when the caller decides again instead of repeating the load. */
  retry?: () => Promise<unknown>;
}

export interface IfcxOverlayAddOptions extends CompositionReplacement {
  /** Disable card Retry when the caller owns the work that follows a successful load. */
  offerRetry?: boolean;
  /** Guard the exact base and selection after overlay reads, before replacing the scene. */
  beforePrimaryReset?: () => void;
  /**
   * Add the layers to the layer stack whichever model is active, and load the stack again in its place while other
   * models are open, so that they stay open with their edits (#14633). `beforePrimaryReset` and `onPrimaryReset` are
   * then not called: the scene is not replaced.
   */
  keepOtherModels?: boolean;
}

export interface ModelLoadOptions {
  sourceHandle?: FileSystemFileHandle;
  /** Synchronous guard that may abort a primary load before it commits to replacing the scene. */
  beforePrimaryReset?: () => void;
  /** Called only after this primary load has cleared the previous scene. */
  onPrimaryReset?: () => void;
  /** Override the default load Retry with an owning operation, or pass null to disable it. */
  retryOperation?: (() => void) | null;
  /** IFCX layers composed over the loaded file (its base layer), strongest last; set even when empty for a one-layer stack (#12217). */
  ifcxOverlays?: Array<{ buffer: ArrayBuffer; name: string }>;
  /** Called with the step that shows the composed stack in the Layers panel, instead of taking it: the caller swaps the stack later (#14633). */
  holdLayerStack?: (publish: () => void) => void;
  workflowOwner?: string;
  // Auto-retry-at-lower-detail (resource-retry.ts): when a resource-limit
  // failure re-invokes loadFile, it forces this tier and marks the attempt
  // so a second failure surfaces instead of looping.
  tierOverride?: TessellationQuality;
  isResourceRetry?: boolean;
  // #5175: a LandXML source with no declared `<Units>` refuses by
  // default. The viewer supplies this only after the user picks a
  // linear unit from the refusal prompt; never inferred or defaulted.
  assumedLinearUnit?: string;
  // The LandXML georeferencing assumptions for THIS load (the refusal
  // prompt's retry). Absent: the user's standing settings
  // (`landXmlGeorefAssumptionSettings`) apply. Never inferred.
  landXmlAssumptions?: LandXmlGeorefAssumptions;
  // Caller placement after the chosen axis conversion, before automatic IFC
  // origin subtraction. An explicit matrix without gaussianUpAxis retains its
  // own axis mapping (Y-up). No units or survey registration are inferred.
  gaussianUpAxis?: 'z' | 'y';
  gaussianPlacement?: readonly number[];
  gaussianAttribution?: string;
  /** Internal reload: reserve against the scene excluding this source model. */
  gaussianReplacingModelId?: string;
  /** Transfer the reload hold to the swap transaction, including post-publication metadata. */
  onGaussianBudgetReserved?: (release: () => void) => void;
  /** Report settlement after awaited Gaussian source metadata, including cancellation. */
  onGaussianLoadSettled?: (outcome: GaussianLoadOutcome) => void;
  /** THIS load's user-visible failure message; the store's `error` may belong to another load by the time the caller reads it. */
  onLoadError?: (message: string) => void;
  /** Internal: earlier attempts' geometry-processor frees, carried by a resource retry; a scene restore waits for them too. */
  freedBefore?: Promise<unknown>;
  /** Internal: the supersession watch of the work that started this load, which it and its resource retry do not abort (a scene restore). */
  supersessionExempt?: AbortSignal;
  /** Internal: the scene a failed primary replacement reopens, carried by its resource retry (ingest/primaryReplacement.ts). */
  replacedScene?: import('./ingest/primaryReplacement.js').ReplacedScene;
  /** Internal: load with the exact kernel whatever the setting (a reopened model keeps the kernel it loaded with). */
  exactKernel?: boolean;
  /** Internal: skip optional < 2 GiB unbounded streaming (used when restoring a multi-model federation). */
  disableOptionalStreaming?: boolean;
  /** A federated target: THIS load registered its model (another load may reuse an explicit id). */
  onModelRegistered?: () => void;
  /** A site-context model loaded by the panel's fetch run (absent for a dropped site-context GLB). */
  siteContextArrival?: SiteContextArrival;
}

/** Structured detail when a valid footprint preview has zero 3D geometry (missing source heights, empty area, or underground buildings only). */
export interface EmptyFootprintPreviewDetail {
  kind: 'buildings';
  /** Why no buildings were placed; defaults to `'source-heights'` when omitted. */
  reason?: 'source-heights' | 'no-buildings' | 'underground-only';
  unplacedCount: number;
  totalCount: number;
  /** Number of underground buildings omitted when `reason === 'underground-only'`. */
  undergroundCount?: number;
  message: string;
  issues: readonly SiteContextIssue[];
  attribution: readonly Attribution[];
}

/** Which fetch run a site-context load belongs to, so the one arrival step can tell a live run from a cancelled one. */
export interface SiteContextArrival {
  /** The run's identity in the slice (`siteContextAbort`). */
  run: AbortController;
  /** The model the site context was fetched around. */
  anchorModelId: string;
  /** The finite area owns one source per category and may identify the project's building. */
  wholeCategory?: boolean;
  /** Recorded with the model, so a changed project location retires it from the moment it is registered. */
  worldwideAnchor?: WorldwideAnchor;
  /** Recorded with a Swiss layer, so a later load can tell whether it asks for the same area. */
  fetchedArea?: string;
  /** False once the run was cancelled, replaced or detached: its model is then not adopted. */
  isCurrent(): boolean;
  /** Panel-owned handler when a valid footprint preview yields zero buildings (empty area, underground-only, or 0/N placed in source-heights mode). Return true if handled inline so global load-error UI is not shown. */
  onEmptyFootprintPreview?: (detail: EmptyFootprintPreviewDetail) => boolean;
  /** Asked before a layer with known gaps goes into the scene. Return true to leave it out: the panel then reports why. */
  onIncompleteLayer?: (issues: readonly SiteContextIssue[]) => boolean;
}

/** Federation placement/display options share loader ownership and source handles. */
export interface FederationAddModelOptions extends Pick<ModelLoadOptions, 'ifcxOverlays' | 'holdLayerStack' | 'siteContextArrival' | 'sourceHandle' | 'retryOperation' | 'workflowOwner' | 'gaussianPlacement' | 'gaussianUpAxis' | 'gaussianAttribution' | 'gaussianReplacingModelId' | 'onGaussianBudgetReserved' | 'onGaussianLoadSettled'> {
  name?: string;
  modelId?: string;
  loadedAt?: number;
  visible?: boolean;
  collapsed?: boolean;
  /** Why THIS add failed (load or federation error); never another overlapping load's. Not called on cancel. */
  onError?: (message: string) => void;
  /**
   * A replacement transaction (Gaussian reload, #8566): a newer add that starts
   * before this one settles cancels it, so it resolves `null` even if its model
   * registered. The caller owns cleanup of that model by its explicit id.
   */
  failIfSuperseded?: boolean;
}
