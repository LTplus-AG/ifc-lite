/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Public options/result types and internal pipeline state shapes for `MergedExporter`.
 */

import type { IfcDataStore, IfcSourceBytes, ProjectUnits } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { CompleteEntityIndex, ExportEntityRef } from './entity-iteration.js';
import type { ExportWarningDetail } from './export-warning-details.js';
import type { StepGeoreferencingOptions } from './step-coordinate-options.js';
import type { InheritedUnits } from './merged-inherited-units.js';
import type { DeclaredUnits } from './merged-declared-units.js';
import type { ComparedUnit } from './merged-unit-verdict.js';
import type { PrimaryContextState } from './merged-context.js';
import type { MintedRecords, GeorefNormalizePlan } from './merged-georef-normalize.js';
import type { WrittenApplications } from './merged-application.js';
import type { ModelOrigin } from './merged-content-guids.js';
import type { InverseClaims } from './merged-inverse-claims.js';
import type { ModelStoreys, MovedStorey } from './merged-storey-match.js';

/** Lookup tables for matching spatial entities from the first model. */
export interface SpatialLookup {
  sites: RootContainerLookup;
  /** By type: `IFCBUILDING` and the IFC4X3 facilities. */
  facilities: ReadonlyMap<string, RootContainerLookup>;
  storeys: ModelStoreys;
  /** Every GlobalId of a storey, as in {@link RootContainerLookup.guids}. */
  storeyGuids: ReadonlySet<string | null>;
}

/** The first model's containers of one type. */
export interface RootContainerLookup {
  ids: number[];
  /** Lowercased, in record order. */
  byName: Map<string, number[]>;
  /** Those whose GlobalId no other of these has. */
  byGuid: Map<string, number>;
  /** Every GlobalId, also a repeated one or that of a container in other units. */
  guids: ReadonlySet<string | null>;
}

/** Shared, model-independent state computed once per merge. */
export interface MergeSetup {
  nextAvailableId: number;
  modelOffsets: Map<string, number>;
  firstModelOffset: number;
  firstModelInfraMap: Map<string, number[]>;
  firstModelContext: PrimaryContextState;
  applications: WrittenApplications;
  keptContexts: number[];
  /** The later storeys that joined one at another height, for the warning. */
  movedStoreys: MovedStorey[];
  minted: MintedRecords;
  firstProjectIds: number[];
  spatialLookup: SpatialLookup;
  origins: Map<string, ModelOrigin>;
  parentClaims: InverseClaims;
  primaryScale: number;
  primaryUnits?: ProjectUnits;
  /** The first model's units as the merge compares them, unless it compares none. */
  primaryDeclared?: DeclaredUnits;
  assumeShared: boolean;
  normalize: boolean;
  mergeSites?: 'single' | 'by-name';
  mergeBuildings?: 'single' | 'by-name';
  mergeStoreys?: 'by-name' | 'by-elevation' | 'by-name-then-elevation';
}

/**
 * How one model folds into the merge, decided from its units and the
 * reconciliation mode. Length, area and volume carry independent factors.
 */
export type ModelMode = {
  compatible: boolean;
  lengthFactor: number;
  areaFactor: number;
  volumeFactor: number;
  effectiveScale: number;
  /** The units that keep an incompatible model apart. */
  differing?: readonly ComparedUnit[];
  /** How many projects a federated model has. */
  projects?: number;
  /** The unit types in which a compatible model differs, whose values are merged unconverted. */
  dropped?: readonly string[];
} & (
  | {
      normalized: true;
      inheritedUnits: InheritedUnits;
      profileFactors?: ReadonlyMap<string, number>;
      georef?: GeorefNormalizePlan;
    }
  | { normalized: false; georef?: never }
);

/** Per-model plan: how this model's entities are remapped, skipped, or restamped. */
export interface ModelMergePlan {
  sharedRemap: Map<number, number>;
  skipEntityIds: Set<number>;
  modelId: string;
  localGuids: Map<number, string>;
  droppedContainerIds?: ReadonlySet<number>;
  relMemberStrip: Map<number, Set<number>>;
  origin: ModelOrigin;
  keptApart: Set<number>;
  reserved?: Set<string>;
  order: Iterable<[number, ExportEntityRef]>;
}

/** Visibility filter sets computed for one model when `visibleOnly` is enabled. */
export interface ModelVisibility {
  included: Set<number>;
  hiddenProductIds: ReadonlySet<number>;
  selectedIds: ReadonlySet<number> | null;
  excludedHostedFeatureIds?: ReadonlySet<number>;
}

/**
 * Narrow store-reading callbacks supplied by `MergedExporter` so raw
 * `entityIndex.byType` / `byId` reads remain pinned in the reviewed file.
 */
export interface MergeStoreAccess {
  findEntitiesByType: (dataStore: IfcDataStore, typeUpper: string) => number[];
  extractStepAttribute: (expressId: number, dataStore: IfcDataStore, attrIndex: number) => string | null;
  computeIncludedEntityIds: (
    model: MergeModelInput,
    options: MergeExportOptions,
    completeIndex: CompleteEntityIndex,
    source: IfcSourceBytes,
  ) => ModelVisibility | null;
}

/** A model to be included in the merge, with its data store and metadata. */
export interface MergeModelInput {
  /** Unique model identifier */
  id: string;
  /** Display name */
  name: string;
  /** Parsed IFC data store (must have source buffer) */
  dataStore: IfcDataStore;
  /** Length unit scale (raw IFC length → metres). Falls back to `dataStore.lengthUnitScale` or `1.0`. */
  lengthUnitScale?: number;
  /** Pending edits for this model (honoured by `exportAsync` / `exportBlobAsync`). */
  mutationView?: MutablePropertyView;
  /** Pending georeference edits for this model (honoured by `exportAsync` / `exportBlobAsync`). */
  georefMutations?: StepGeoreferencingOptions['georefMutations'];
}

/** Options for merged STEP export. */
export interface MergeExportOptions {
  /** IFC schema version for the output file (any version, will convert if needed) */
  schema: import('@ifc-lite/data').StepTargetIdentifier;
  description?: string;
  author?: string;
  organization?: string;
  application?: string;
  filename?: string;
  projectStrategy?: 'keep-first';
  unitReconciliation?: 'auto' | 'normalize' | 'assume-shared';
  mergeSites?: 'single' | 'by-name';
  mergeBuildings?: 'single' | 'by-name';
  mergeStoreys?: 'by-name' | 'by-elevation' | 'by-name-then-elevation';
  dropEmptyContainers?: boolean;
  visibleOnly?: boolean;
  hiddenEntityIdsByModel?: Map<string, Set<number>>;
  isolatedEntityIdsByModel?: Map<string, Set<number> | null>;
  onProgress?: (progress: ExportProgress) => void;
}

/** Progress information during export. */
export interface ExportProgress {
  phase: 'preparing' | 'entities' | 'assembling';
  percent: number;
  entitiesProcessed: number;
  entitiesTotal: number;
  currentModel?: string;
}

/** Result of merged STEP export. */
export interface MergeExportResult {
  content: Uint8Array;
  stats: {
    modelCount: number;
    totalEntityCount: number;
    fileSize: number;
    federatedModelCount: number;
    normalizedModelCount: number;
    droppedContainerCount: number;
    /** Also the only place a merge lists the whole numbers it wrote rounded (#14819): it has no `changedValues`, as an id alone does not say which model it is from. */
    warnings: string[];
    /** As in `StepExportResult`: which warning a line is and the values in it (#14777). */
    warningDetails?: ExportWarningDetail[];
  };
}

/** Result of a merged STEP export assembled as an off-heap {@link Blob}. */
export interface MergeBlobExportResult {
  content: Blob;
  stats: MergeExportResult['stats'];
}
