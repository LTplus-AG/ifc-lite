/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Construction projection lines (issue #979), collected one batch of meshes
 * at a time so a streamed drawing source never has to hold its whole model.
 *
 * Project geometry BEYOND the cut into two architectural bands:
 *   • below the cut → VISIBLE  (thin solid)
 *   • above the cut → OVERHEAD (dashed, carried as `visibility:'hidden'`)
 *
 * Sources, picked per element to avoid double-drawing the same wall:
 *   • extruded-area solids → clean profile boundaries (`projectProfiles`)
 *   • everything else      → mesh SILHOUETTE outline (NOT crease edges,
 *     which draw every tessellation facet). Only with `includeEdges`.
 * Facing wall creases supplement either boundary source in oblique views.
 *
 * Profile lines come first, then each mesh's lines in input order, exactly
 * as the single-array generator produced them.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { DrawingLine, EntityKey, MeshOutline2D, ProfileEntry, SectionAxis, SectionConfig, SectionPlaneConfig } from './types.js';
import { makeEntityKey } from './types.js';
import type { EdgeExtractor } from './edge-extractor.js';
import { projectProfiles } from './profile-projector.js';
import { type CutSide, type ProjectionBandDepths, bandsWithEdgeTolerance, outlineToProjectionLines } from './projection-bands.js';
import { getViewDirectionForPlane } from './projection-depth.js';
import { isFeatureElementType } from './feature-elements.js';
import { type BandedMesh, meshSpansPlanCut, projectionBandMeshes, splitMeshAtCut } from './projection-clip.js';
import { removeCoveredOverhead } from './projection-overlap.js';
import { obliqueCreaseLines } from './oblique-creases.js';
import { addOwnOccluders } from './smooth-silhouette.js';
import { isRoofType, orientRoofMesh, roofBands, roofCreaseLines } from './roof-plan.js';

const BAND_PREFILTER_EPSILON = 1e-5;

/** True when `mesh` overlaps `[ -bands.below, bands.above ]` along the signed depth axis (inclusive, with epsilon). */
function meshOverlapsBands(mesh: MeshData, plane: SectionPlaneConfig, bands: ProjectionBandDepths): boolean {
  const { positions, indices, origin } = mesh;
  if (positions.length < 3 || indices.length < 3) return false;
  const lo = -bands.below - BAND_PREFILTER_EPSILON;
  const hi = bands.above + BAND_PREFILTER_EPSILON;
  const sign = plane.flipped ? -1 : 1;
  const ox = origin ? origin[0] : 0;
  const oy = origin ? origin[1] : 0;
  const oz = origin ? origin[2] : 0;
  let minD = Infinity;
  let maxD = -Infinity;
  const custom = plane.customPlane;
  if (!custom) {
    const axisOffset = plane.axis === 'x' ? 0 : plane.axis === 'y' ? 1 : 2;
    const originOffset = axisOffset === 0 ? ox : axisOffset === 1 ? oy : oz;
    for (let i = axisOffset; i < positions.length; i += 3) {
      const d = sign * (positions[i]! + originOffset - plane.position);
      if (!Number.isFinite(d)) return true;
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
      if (maxD >= lo && minD <= hi) return true;
    }
  } else {
    const { normal, distance } = custom;
    const nx = normal.x;
    const ny = normal.y;
    const nz = normal.z;
    for (let i = 0; i + 2 < positions.length; i += 3) {
      const d = sign * ((positions[i]! + ox) * nx + (positions[i + 1]! + oy) * ny + (positions[i + 2]! + oz) * nz - distance);
      if (!Number.isFinite(d)) return true;
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
      if (maxD >= lo && minD <= hi) return true;
    }
  }
  return maxD >= lo && minD <= hi;
}

export interface ProjectionCollectorOptions {
  includeEdges: boolean;
  outlineProvider?: (mesh: MeshData, axis: SectionAxis, flipped: boolean) => MeshOutline2D | null;
}

export class ProjectionCollector {
  private lines: DrawingLine[] = [];
  private readonly profileLinesByEntity = new Map<EntityKey, DrawingLine[]>();
  /** Entities with a mesh split at the plan cut; finish() keeps their shared boundary once. */
  private readonly splitKeys = new Set<EntityKey>();
  private readonly bands: ProjectionBandDepths;
  private readonly outlineProvider: ProjectionCollectorOptions['outlineProvider'];

  constructor(
    private readonly config: SectionConfig,
    private readonly options: ProjectionCollectorOptions,
    private readonly edgeExtractor: EdgeExtractor,
    profiles: readonly ProfileEntry[] | undefined,
  ) {
    this.bands = bandsWithEdgeTolerance(config); // geometry on a band edge stays in the band
    // Feature elements (IfcOpeningElement & the void/feature family) are
    // boolean operands, not building structure — they must never project
    // (issue #979 follow-up). Filter them from BOTH the profile path and the
    // silhouette path: dropping them only from profiles would push them onto
    // the silhouette path (they'd fall out of `profileLinesByEntity` and their raw
    // mesh would then be silhouetted), so the two must be filtered together.
    // The Rust extractor already skips them at the source, but a CI-lagged
    // WASM bundle can still emit opening profiles, and opening MESHES always
    // reach the meshes — so this TS filter is the load-bearing guard.
    const projectionProfiles = (config.clipProjectionBands ? undefined : profiles)?.filter((p) => !isFeatureElementType(p.ifcType));
    // A profile supplies the element's boundary in place of a mesh silhouette.
    if (projectionProfiles) {
      for (const profile of projectionProfiles) {
        const key = makeEntityKey(profile.modelIndex, profile.expressId);
        const lines = projectProfiles([profile], config.plane, this.bands);
        const existing = this.profileLinesByEntity.get(key);
        if (existing) existing.push(...lines);
        else this.profileLinesByEntity.set(key, lines);
        this.lines.push(...lines);
      }
    }
    // The outline provider contract is CARDINAL-only: it receives just
    // (axis, flipped) and returns contours in cardinal projection space (the
    // Rust `meshOutline2d` binding knows nothing of custom planes). The depth
    // raster and every other line producer work in the custom basis when
    // `customPlane` is set, so provider output would be band-classified and
    // occlusion-sampled in a DIFFERENT coordinate system (PR #2644 review).
    // Do NOT "optimise" the provider back in on custom planes without making
    // its callback contract (and the WASM binding behind it) basis aware.
    this.outlineProvider = config.plane.customPlane ? undefined : options.outlineProvider;
  }

  /** Outline every eligible mesh of one batch; keeps no reference to it. */
  add(meshes: readonly MeshData[]): void {
    if (!this.options.includeEdges) return;
    const { config } = this;
    const viewDir = getViewDirectionForPlane(config.plane);
    for (const source of meshes) {
      const entity = makeEntityKey(source.modelIndex ?? 0, source.expressId);
      if (isFeatureElementType(source.ifcType)) continue;
      if (!meshOverlapsBands(source, config.plane, this.bands)) continue;
      const profileLines = this.profileLinesByEntity.get(entity);
      if (profileLines) {
        // The swept profile can omit reveals cut into the extruded mesh.
        this.lines.push(...obliqueCreaseLines(this.edgeExtractor, source, config.plane, this.bands, viewDir, profileLines));
        continue;
      }
      // A roof the plan sees is drawn to its eaves, with its ridges, hips and valleys.
      const isRoofPlan = config.plane.axis === 'y' && !config.plane.customPlane && isRoofType(source.ifcType);
      const oriented = orientRoofMesh(source, config.plane);
      const bands = roofBands(oriented, config.plane, this.bands);
      this.lines.push(...roofCreaseLines(oriented, config.plane, bands, true));
      if (!config.clipProjectionBands && this.addSplitAtCut(oriented, entity, bands)) continue;
      const parts: Array<Partial<BandedMesh> & { mesh: MeshData }> = config.clipProjectionBands
        ? projectionBandMeshes(oriented, config.plane, bands.below, bands.above) : [{ mesh: oriented }];
      for (const { mesh, side } of parts) {
        const outlined = this.outlineLines(mesh, bands, side);
        let drawn: DrawingLine[];
        if (outlined) {
          drawn = outlined;
        } else {
          const edges = this.edgeExtractor.extractEdges(mesh, { outlineView: viewDir, preserveNormals: isRoofPlan });
          const silhouettes = this.edgeExtractor.extractSilhouettes(edges, viewDir);
          drawn = this.edgeExtractor.edgesToProjectionLines(silhouettes, config.plane, bands);
          // A surface across the band boundary can still hide this outline near the cut.
          addOwnOccluders(drawn, oriented, config.plane);
        }
        // A wall's corners seen at an angle are inside its outline: add the ones that face the viewer.
        this.lines.push(...drawn, ...obliqueCreaseLines(this.edgeExtractor, mesh, config.plane, bands, viewDir, drawn));
      }
    }
  }

  /**
   * An outline is banded as one piece, so a mesh crossing the plan cut is outlined per band:
   * the part above (a stair or ramp flight) is dashed, not solid (#12652). Splits only at the
   * cut: this path never truncates by depth. Only when every band outlines; otherwise the
   * caller draws the mesh unsplit, as before. Returns whether the mesh was drawn.
   */
  private addSplitAtCut(source: MeshData, entity: EntityKey, bands: ProjectionBandDepths): boolean {
    const { plane } = this.config;
    if (plane.axis !== 'y' || !this.outlineProvider || !meshSpansPlanCut(source, plane, bands)) return false;
    const halves = splitMeshAtCut(source, plane);
    if (halves.length === 0) return false;
    const lines: DrawingLine[] = [];
    for (const { mesh, side } of halves) {
      const outlined = this.outlineLines(mesh, bands, side);
      if (!outlined) return false;
      lines.push(...outlined);
    }
    this.lines.push(...lines);
    this.splitKeys.add(entity);
    return true;
  }

  /** The mesh's provider outline as banded lines, kept to `side` when given; `null` when it has none. */
  private outlineLines(mesh: MeshData, bands: ProjectionBandDepths, side?: CutSide): DrawingLine[] | null {
    const { config, outlineProvider } = this;
    const outline = outlineProvider ? outlineProvider(mesh, config.plane.axis, config.plane.flipped) : null;
    if (!outline || outline.contours.length === 0) return null;
    return outlineToProjectionLines(outline,
      { entityId: mesh.expressId, ifcType: mesh.ifcType ?? 'Unknown', modelIndex: mesh.modelIndex ?? 0 },
      config.plane, bands, side, mesh);
  }

  /** The collected lines. Projection edges are bounded by depth and visibility, not the cut extent. */
  finish(): DrawingLine[] {
    const { plane, clipProjectionBands } = this.config;
    // Split bands share the cut boundary: keep it once, across every mesh of the entity.
    const entities = clipProjectionBands ? undefined : this.splitKeys;
    if (plane.axis !== 'y' || plane.customPlane || entities?.size === 0) return this.lines;
    return removeCoveredOverhead(this.lines, entities);
  }
}
