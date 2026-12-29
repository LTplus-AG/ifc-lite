/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RenderOptions } from '@ifc-lite/renderer';
import { viewerEntityType } from '@/components/viewer/walk/walkEntityType.js';
import { ModelShapesChangedError } from '@/lib/geometry-backing/stored-flat-meshes';
import {
  collectPhotorealSceneAsync, photorealSceneSignatureAsync, type PhotorealCollectOptions, type PhotorealSceneData, type PhotorealVisibility,
} from './photoreal-scene.js';
import { drawnModelsRead, isStoredPhotorealEntity, readDrawnShapes, storedShapesKey } from './photoreal-stored-shapes.js';
import { photorealCollectVisibility } from './photoreal-clip.js';
import { loadPhotorealOptics, lookupPhotorealOptics } from './photoreal-optics.js';
import { PhotorealEditWatch, photorealEditKey, photorealVisibility } from './photoreal-viewer-lookups.js';
import {
  hasPhotorealEntity, PhotorealBlockedError, photorealContentKey, PhotorealContentWatch, type PhotorealBlocker,
} from './photoreal-watch.js';
import type { PhotorealSessionOptions, PhotorealStats } from './photoreal-types.js';
import type { PhotorealWorkerClient } from './photoreal-worker-client.js';

type SectionRange = ReturnType<PhotorealSessionOptions['renderer']['getSectionRangeBounds']>;

function sectionRangeKey(bounds: SectionRange): string {
  return bounds ? `|range=${bounds.min.x},${bounds.min.y},${bounds.min.z},${bounds.max.x},${bounds.max.y},${bounds.max.z}` : '';
}

/** Geometry / visibility edits within this window re-collect the scene once. */
const REBUILD_DEBOUNCE_MS = 150;

/** What PhotorealSceneSync needs from its Render session. */
export interface PhotorealSceneHost {
  readonly options: PhotorealSessionOptions;
  readonly signal: AbortSignal;
  readonly stats: PhotorealStats;
  disposed(): boolean;
  worker(): PhotorealWorkerClient | null;
  blocker(frame: RenderOptions): PhotorealBlocker | null;
  /** The traced scene no longer matches the viewer: stop showing it. */
  hide(): void;
  /** Re-checks blockers and content; true when the session cannot continue. */
  checkInvalidated(): boolean;
  invalidate(reason: PhotorealBlocker): void;
  fail(error: Error): void;
  emit(): void;
}

/**
 * Keeps the traced scene in step with the viewer's geometry and visibility
 * (#12386): collects the first scene, notices content changes and rebuilds
 * the worker's scene once per burst of edits.
 */
export class PhotorealSceneSync {
  readonly content = new PhotorealContentWatch();
  private rebuildingValue = false;
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null;
  private geometryEvents = 0; // scene geometry events seen; part of the content key
  private unsubscribeGeometry: (() => void) | null = null;
  private traced: PhotorealSceneData | undefined; // the scene the worker holds; its arrays are detached
  /** What each scene with stored shapes was collected from, told without reading them. */
  private readonly collectedFrom = new WeakMap<PhotorealSceneData, string>();
  private readonly edits = new PhotorealEditWatch(); // a material edit changes presets, not geometry

  constructor(private readonly host: PhotorealSceneHost) {}

  get rebuilding(): boolean { return this.rebuildingValue; }

  subscribe(): void {
    const scene = this.host.options.renderer.getScene();
    this.unsubscribeGeometry = scene.onGeometryChange?.(() => { this.geometryEvents++; }) ?? null;
  }

  /**
   * Scene geometry events, not the renderer's pick revision: that one also
   * counts pick-only sources (snap curves follow the selection), which would
   * re-collect the whole model on every click.
   */
  readKey(frame = this.host.options.renderOptions()): string {
    const overrides = this.host.options.renderer.getScene().getColorOverrides?.();
    return photorealContentKey(frame, this.readRevision(), overrides, sectionRangeKey(this.readSectionRange(frame)));
  }

  private readSectionRange(frame: RenderOptions): SectionRange {
    if (!frame.sectionPlane?.enabled && !frame.extraSectionPlanes?.some((plane) => plane.enabled)) return null;
    return this.host.options.renderer.getSectionRangeBounds?.(frame) ?? null;
  }

  /** What to collect for `frame`; call once surface optics are loaded. */
  private collectVisibility(frame: RenderOptions, sceneSource: Parameters<typeof photorealCollectVisibility>[1], range: SectionRange) {
    return { ...photorealVisibility(frame), ...photorealCollectVisibility(frame, sceneSource, range, viewerEntityType), surfaceOptics: lookupPhotorealOptics };
  }

  private readRevision(): number {
    return this.unsubscribeGeometry ? this.geometryEvents : this.host.options.renderer.getPickGeometryRevision();
  }

  private collect(frame: RenderOptions, visibility: PhotorealVisibility, options: PhotorealCollectOptions & { signal: AbortSignal }): Promise<PhotorealSceneData | null> {
    const scene = this.host.options.renderer.getScene();
    const unread = drawnModelsRead(options.signal);
    if (unread) return unread.then(() => this.collect(frame, visibility, options));
    return storedShapesKey(scene) ? this.collectReopened(frame, visibility, options) : collectPhotorealSceneAsync(scene, visibility, options);
  }

  /**
   * Collect the scene with the shapes a reopened model keeps in its stored copy (#14932). They are not kept in memory,
   * so before they are read again for a rebuild, everything else that shows a change is compared: most geometry events
   * (GPU paging, a count replay) and property edits end there.
   */
  private async collectReopened(frame: RenderOptions, visibility: PhotorealVisibility, options: PhotorealCollectOptions & { signal: AbortSignal }): Promise<PhotorealSceneData | null> {
    const scene = this.host.options.renderer.getScene();
    for (;;) {
      const view = photorealContentKey(frame, 0, visibility.colorOverrides, sectionRangeKey(this.readSectionRange(frame)));
      const from = `${storedShapesKey(scene)}|${view}|${await photorealSceneSignatureAsync(scene, visibility, options)}`;
      const traced = options.unchangedFrom === undefined ? undefined : options.reuse;
      if (traced && this.collectedFrom.get(traced) === from) return null;
      try {
        const data = await collectPhotorealSceneAsync(await readDrawnShapes(scene, options.signal), visibility, options);
        const same = data ?? traced;
        if (same) this.collectedFrom.set(same, from);
        return data;
      } catch (error) {
        if (!(error instanceof ModelShapesChangedError)) throw error; // changed while it was collected: once more
      }
    }
  }

  async collectInitial(): Promise<PhotorealSceneData | null> {
    const { options } = this.host;
    while (!this.host.disposed()) {
      const frame = options.renderOptions();
      const blocker = this.host.blocker(frame);
      if (blocker) throw new PhotorealBlockedError(blocker);
      const revision = this.readRevision();
      const sceneSource = options.renderer.getScene();
      const overrides = sceneSource.getColorOverrides?.();
      const range = this.readSectionRange(frame);
      const rangeKey = sectionRangeKey(range);
      const key = photorealContentKey(frame, revision, overrides, rangeKey);
      const opticsReady = loadPhotorealOptics(this.host.signal);
      if (opticsReady) await opticsReady;
      const visibility = this.collectVisibility(frame, sceneSource, range);
      const scene = await this.collect(frame, visibility, {
        signal: this.host.signal, readGeometryRevision: () => this.geometryEvents,
      });
      if (this.host.disposed()) return null;
      if (key !== this.readKey()) continue;
      const currentBlocker = this.host.blocker(options.renderOptions());
      if (currentBlocker) throw new PhotorealBlockedError(currentBlocker);
      if (!scene?.pieces) throw new PhotorealBlockedError('empty');
      this.content.update(frame, revision, () => true, overrides, rangeKey);
      return scene;
    }
    return null;
  }

  set(worker: PhotorealWorkerClient, scene: PhotorealSceneData, collectMs: number): void {
    const { stats } = this.host;
    worker.setScene(scene);
    this.traced = scene;
    stats.collectMs = collectMs;
    stats.triangles = scene.triangles;
    stats.groups = scene.groups.length;
    stats.pieces = scene.pieces;
    stats.sceneRevision++;
  }

  /** Notice a content change in `frame` and schedule its rebuild. */
  check(frame: RenderOptions): void {
    const scene = this.host.options.renderer.getScene();
    const revision = this.readRevision();
    const overrides = scene.getColorOverrides?.();
    const rangeKey = sectionRangeKey(this.readSectionRange(frame));
    if (photorealContentKey(frame, revision, overrides, rangeKey) !== this.content.key) {
      if (!this.content.update(frame, revision, (id) => hasPhotorealEntity(scene, id, viewerEntityType) || isStoredPhotorealEntity(id), overrides, rangeKey)) {
        this.host.hide();
      }
      this.scheduleRebuild();
    }
    if (this.edits.changed()) this.scheduleRebuild();
  }

  /** Coalesce edits from the first change without resetting the timer on every edit. */
  private scheduleRebuild(): void {
    if (this.rebuildingValue) return;
    this.rebuildingValue = true;
    this.rebuildTimer = setTimeout(() => { this.rebuildTimer = null; void this.rebuild(); }, REBUILD_DEBOUNCE_MS);
    this.host.emit();
  }

  private async rebuild(): Promise<void> {
    const { host } = this;
    const frame = host.options.renderOptions();
    const sceneSource = host.options.renderer.getScene();
    const range = this.readSectionRange(frame);
    const key = this.readKey(frame);
    const startedAt = performance.now();
    const edits = photorealEditKey();
    const worker = host.worker();
    if (!worker) return;
    let retry = false;
    try {
      // A geometry event that changed nothing visible (GPU paging, a count
      // replay, a type Render excludes) ends after the walk: no copies, no BVH.
      const opticsReady = loadPhotorealOptics(this.host.signal);
      if (opticsReady) await opticsReady;
      const visibility = this.collectVisibility(frame, sceneSource, range);
      const data = await this.collect(frame, visibility, {
        signal: host.signal, unchangedFrom: this.traced?.signature, reuse: this.traced,
        readGeometryRevision: () => this.readRevision(),
        onChanged: () => host.hide(),
      });
      if (host.disposed() || host.checkInvalidated()) return;
      retry = key !== this.content.key || edits !== photorealEditKey();
      if (retry) return;
      if (data) {
        if (data.pieces === 0) {
          host.invalidate('empty');
          return;
        }
        this.set(worker, data, performance.now() - startedAt);
      }
      host.stats.completedScans++;
    } catch (error) {
      if (host.disposed()) return;
      host.fail(error instanceof Error ? error : new Error(String(error)));
    } finally {
      this.rebuildingValue = false;
      if (retry) this.scheduleRebuild();
      else if (!host.disposed()) host.emit();
    }
  }

  dispose(): void {
    this.unsubscribeGeometry?.();
    if (this.rebuildTimer) clearTimeout(this.rebuildTimer);
  }
}
