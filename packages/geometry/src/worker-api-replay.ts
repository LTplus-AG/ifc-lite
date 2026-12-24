/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The geometry worker's IfcAPI state replay. The host may post each engine
 * switch and content install BEFORE `init`, and a recovery re-init rebuilds
 * the IfcAPI mid-load, so the worker remembers the latest value of each,
 * forwards a change to the live handle at once, and pushes everything onto
 * every freshly built handle. The Rust contract is that this state lives on
 * the IfcAPI instance.
 */

import type { IfcAPI } from '@ifc-lite/wasm';
import { applySkipVoids } from './skip-voids.js';
import { applyWorkerGpuParametric } from './worker-gpu-parametric.js';
import { forgetAppliedFinishes } from './style-finishes.js';
import { WorkerGlobalPlan, type GeometryWorkerAddKeyPlanMessage, type IfcAPIWithPrepassColumns } from './global-instance-plan.js';
import { applyProjectUnits, type ProjectUnitColumns } from './project-units.js';
import type {
  GeometryWorkerSetEntityIndexMessage,
  GeometryWorkerSetPrepassColumnsMessage,
} from './geometry-worker-protocol.js';
import type { TessellationQuality } from './types.js';

/** The switch setters; each is optional so a binary predating it still loads. */
type EngineSwitches = Partial<Pick<IfcAPI, 'setMergeLayers' | 'setComputeGeometryHashes' | 'setTessellationQuality' | 'setSkipSmallCuts'>>;

type EntityIndexColumns = Pick<GeometryWorkerSetEntityIndexMessage, 'ids' | 'starts' | 'lengths'>;

/** A content install made between the index and the columns (the worker's sparse session). */
interface ContentInstall { applyTo(api: IfcAPI): void }

export class WorkerApiReplay {
  private mergeLayers = false;
  /** Geometry-hash tolerance (issue #924); `null` disables hashing. */
  private geometryHashTolerance: number | null = null;
  /** Tessellation level (issue #976); `null` keeps the Rust default (Medium, the historical densities). */
  private tessellationQuality: TessellationQuality | null = null;
  /**
   * Tier-independent small-cut skip (issue #1286). `false` (the default) keeps
   * every cut. Always re-sent per run, so a worker reused by a later export
   * resets to `false` and that export keeps full-fidelity geometry.
   */
  private skipSmallCuts = false;
  private skipVoids = false;

  /** Retain immutable index columns for recovery re-init so a failed geometry
   * batch does not rescan the source. Cleared at stream-end and replaced per load. */
  private entityIndex: EntityIndexColumns | null = null;
  /**
   * Cached pre-pass columns (issue #957 / #563). Same replay contract as
   * {@link entityIndex}: `setEntityIndex` CLEARS these per-content
   * caches on the IfcAPI (content-swap semantics), so they must be re-installed
   * AFTER every entity-index apply — including the binary-split recovery re-init
   * that rebuilds the IfcAPI. Without replay a recovery would drop the injected
   * columns and the next batch would pay the O(file) rebuild the hoist removed.
   */
  private prepassColumns: GeometryWorkerSetPrepassColumnsMessage | null = null;
  /** Global instance plan: replayed with the columns. */
  private readonly globalPlan = new WorkerGlobalPlan();
  /** The elements of projects with other units (#14634): replayed with the columns, or a recovery would mesh them in the first project's. */
  private projectUnits: ProjectUnitColumns | null = null;

  /**
   * Replay everything onto a freshly built handle: the switches, the entity
   * index, then `content` (a sparse session, which clears the columns), and the
   * pre-pass columns last, since every index or content install clears them.
   */
  applyTo(api: IfcAPI, content: ContentInstall | null): void {
    this.applySwitches(api);
    this.applyEntityIndex(api);
    content?.applyTo(api);
    applyProjectUnits(api, this.projectUnits);
    this.applyPrepassColumns(api);
  }

  /** The engine switches, in their historical order: GPU parametric right after merge layers. */
  private applySwitches(api: IfcAPI): void {
    const switches: EngineSwitches = api;
    switches.setMergeLayers?.(this.mergeLayers);
    applyWorkerGpuParametric(api);
    switches.setComputeGeometryHashes?.(this.geometryHashTolerance);
    switches.setTessellationQuality?.(this.tessellationQuality);
    switches.setSkipSmallCuts?.(this.skipSmallCuts);
    applySkipVoids(api, this.skipVoids);
  }

  setMergeLayers(enabled: boolean, api: EngineSwitches | null): void {
    this.mergeLayers = enabled;
    api?.setMergeLayers?.(enabled);
    applyWorkerGpuParametric(api);
  }

  /** A non-positive or absent tolerance disables hashing. */
  setGeometryHashTolerance(tolerance: number | null | undefined, api: EngineSwitches | null): void {
    this.geometryHashTolerance = tolerance != null && tolerance > 0 ? tolerance : null;
    api?.setComputeGeometryHashes?.(this.geometryHashTolerance);
  }

  setTessellationQuality(level: TessellationQuality | null, api: EngineSwitches | null): void {
    this.tessellationQuality = level;
    api?.setTessellationQuality?.(level);
  }

  /** Skip voids is forwarded first, as it always was. */
  setSkipCuts(skipSmallCuts: boolean, skipVoids: boolean, api: EngineSwitches | null): void {
    this.skipSmallCuts = skipSmallCuts;
    this.skipVoids = skipVoids;
    if (!api) return;
    applySkipVoids(api, skipVoids);
    api.setSkipSmallCuts?.(skipSmallCuts);
  }

  /**
   * Install the pre-pass worker's index, then cache it: a recovery re-init
   * replays the cache instead of re-scanning (#1097), and a rejected index
   * (unequal columns throw, #4614) must never be replayed. The call clears the
   * IfcAPI's pre-pass columns either way, and with them the global plan.
   */
  installEntityIndex(columns: EntityIndexColumns, api: IfcAPI): void {
    this.dropContent();
    this.globalPlan.clear();
    pushEntityIndex(api, columns);
    this.entityIndex = { ids: columns.ids, starts: columns.starts, lengths: columns.lengths };
  }

  private applyEntityIndex(api: IfcAPI): void {
    if (this.entityIndex) pushEntityIndex(api, this.entityIndex);
  }

  setPrepassColumns(columns: GeometryWorkerSetPrepassColumnsMessage, api: IfcAPI): void {
    this.prepassColumns = columns;
    this.applyPrepassColumns(api);
  }

  private applyPrepassColumns(api: IfcAPIWithPrepassColumns): void {
    const c = this.prepassColumns;
    if (!c) return;
    if (typeof api.setReferencedRepmaps === 'function') {
      api.setReferencedRepmaps(c.referencedRepmaps);
    }
    if (typeof api.setInstantiatedTypeIds === 'function') {
      api.setInstantiatedTypeIds(c.instantiatedTypeIds);
    }
    // #1623 Phase 3: install the don't-bake plan so the partitioned batch can arm batch-local instancing. Empty/absent ⇒ the setter no-ops (nothing repeated).
    if (typeof api.setMappedInstancePlan === 'function' && c.mappedInstancePlan) {
      api.setMappedInstancePlan(c.mappedInstancePlan);
    }
    if (typeof api.setMaterialLayerIndex === 'function') {
      api.setMaterialLayerIndex(
        c.mliElementIds,
        c.mliAxis,
        c.mliLayerCounts,
        c.mliDirectionSense,
        c.mliOffset,
        c.mliLayerMaterialIds,
        c.mliLayerThicknesses,
      );
    }
    this.globalPlan.apply(api, c);
  }

  setProjectUnits(units: ProjectUnitColumns, api: IfcAPI): void {
    this.projectUnits = units;
    applyProjectUnits(api, units);
  }

  /** Global instance plan: the planned jobs of the next chunk. */
  recordKeyPlan(chunk: GeometryWorkerAddKeyPlanMessage, api: IfcAPI | null): void {
    this.globalPlan.record(api, chunk);
  }

  /**
   * Install a sparse session. It is a content install: neither the index nor
   * the columns of an earlier load survive it. The global plan is left as it
   * was, as it always has been; the next index install or `endLoad` clears it.
   */
  installSparseContent(content: ContentInstall, api: IfcAPI): void {
    content.applyTo(api);
    this.dropContent();
    forgetAppliedFinishes(api);
  }

  /** The load is over: forget its index, columns and global plan. */
  endLoad(): void {
    this.dropContent();
    this.globalPlan.clear();
  }

  private dropContent(): void {
    this.entityIndex = this.prepassColumns = this.projectUnits = null;
  }
}

function pushEntityIndex(api: IfcAPI, columns: EntityIndexColumns): void {
  forgetAppliedFinishes(api); // Rust clears finishes even when the index is rejected.
  api.setEntityIndex(columns.ids, columns.starts, columns.lengths);
}
