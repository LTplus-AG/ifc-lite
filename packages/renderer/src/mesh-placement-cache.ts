/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { materializeCompactMesh } from '@ifc-lite/geometry/compact';

/** A source mesh and its placed copy, which shares the source's typed arrays. */
export interface MeshPlacement {
  source: MeshData;
  placed: MeshData;
}

/**
 * Point a cached placed copy at the arrays its source holds now. The viewer's
 * heading bake swaps a source's arrays for new ones and moves its origin
 * (#13079); a copy that kept the old arrays drew unturned vertices about the
 * turned origin, so each element spun about its own frame. A compact source
 * is skipped: its copy reads the same shared decode through the shell. Reading
 * a shell copy's arrays here decodes nothing: a source only leaves compact by
 * reading that same shared decode (its setter, `materializeCompactMesh`, a spread).
 */
export function followSourceGeometry(placed: MeshData, source: MeshData): void {
  if (source.compact) return;
  if (placed.positions === source.positions && placed.normals === source.normals && placed.indices === source.indices) return;
  materializeCompactMesh(placed); // its row describes the old geometry
  placed.positions = source.positions;
  placed.normals = source.normals;
  placed.indices = source.indices;
}

/**
 * Placed copies looked up by source or by placed copy (`ModelTranslations.placeMesh`).
 *
 * `forgetSources` runs when the scene releases its CPU geometry. The store keeps each source alive, so a
 * source-keyed entry would hold every shared array past an in-place release. Placed-keyed entries stay: a
 * placed copy holds the shared arrays as its own fields, so whoever retains the copy retains them anyway,
 * and the entry adds only the copy -> source link, without which a retained copy would be placed a second
 * time. The key is the copy itself, held weakly, so the entry goes when nobody holds the copy.
 */
export class MeshPlacementCache {
  private bySource = new WeakMap<MeshData, MeshPlacement>();
  private byPlaced = new WeakMap<MeshData, MeshPlacement>();

  get(mesh: MeshData): MeshPlacement | undefined { return this.byPlaced.get(mesh) ?? this.bySource.get(mesh); }

  set(entry: MeshPlacement): void { this.bySource.set(entry.source, entry); this.byPlaced.set(entry.placed, entry); }

  forgetSources(): void { this.bySource = new WeakMap(); }
}
