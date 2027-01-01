/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a {@link DemeshSession} has to prove before it replaces an element
 * (#16107): that it knows how far the meshes were moved, and that the openings
 * of the element are cut out of them, because the new shape replaces the
 * openings too. What it cannot prove keeps its original shape, with a warning.
 */

import type { GeometryProcessor, MeshData } from '@ifc-lite/geometry';
import { ifcToViewerAxes } from '@ifc-lite/geometry/world-frame';
import { isCut, openingsByHost, type SourceIndex } from './demesh-cuts.js';
import { demeshWorldOffset, type RenderFrameInfo, type Shift, type StatedFrame } from './demesh-frame.js';
import { loadReference, measure, placeGap, sameShape, type Reference } from './demesh-reference.js';

/** Ids for a message, the first twenty. */
export const listed = (ids: readonly number[]): string =>
  `${ids.slice(0, 20).map((id) => `#${id}`).join(', ')}${ids.length > 20 ? ', ...' : ''}`;

export class DemeshProof {
  private openings: Map<number, number[]> | null = null;
  private load: Promise<Reference> | null = null;
  private offset: Promise<Shift> | null = null;
  /** Host -> whether its openings are cut out of the meshes of this engine. */
  private readonly cut = new Map<number, boolean>();

  constructor(
    private readonly source: Uint8Array,
    private readonly options: StatedFrame & { geometryProcessor?: GeometryProcessor },
    private readonly index: () => Promise<SourceIndex>,
  ) {}

  release(): void {
    this.load = null;
    this.offset = null;
    this.cut.clear();
  }

  /** The openings among `applied` that still cut an element that keeps its original shape. */
  stillCutting(applied: { has(id: number): boolean }): Set<number> {
    return new Set([...this.openings ?? []].flatMap(([host, openings]) => (applied.has(host) ? [] : openings.filter((id) => applied.has(id)))));
  }

  /** How far the meshes were moved, IFC Z-up metres. Throws when that cannot be told. */
  async worldOffset(gp: GeometryProcessor, frame: RenderFrameInfo): Promise<Shift> {
    await this.hosts();
    this.offset ??= demeshWorldOffset(gp, this.source, frame, this.options, () => this.reference(gp))
      .catch((err) => { this.offset = null; throw err; });
    return this.offset;
  }

  /** Take the elements from `levels` that must keep their original shape, and say why. */
  async refuse(
    gp: GeometryProcessor, meshes: readonly MeshData[], offset: Readonly<Shift>, levels: Map<number, number>,
  ): Promise<Array<{ expressId: number; reason: string }>> {
    const openings = await this.hosts();
    const shown = new Set(meshes.filter((m) => levels.has(m.expressId)).map((m) => m.expressId));
    // A bounding box (level 5) has no holes anyway.
    const hosts = new Set([...levels].filter(([id, level]) => level < 5 && shown.has(id) && openings.has(id)).map(([id]) => id));
    const moved: number[] = [];
    let uncut: number[] = [];
    let cutMeshes = meshes;
    if (!this.meshedWithCuts() && (this.load || hosts.size)) {
      const { elements, shift, meshes: loaded } = await this.reference(gp);
      cutMeshes = loaded;
      const by = ifcToViewerAxes(offset);
      const back = { x: by.x - shift.x, y: by.y - shift.y, z: by.z - shift.z };
      for (const [id, here] of measure(meshes, shown)) {
        const there = elements.get(id);
        if (!there || !placeGap(here, there, back).same) moved.push(id);
        else if (hosts.has(id) && !sameShape(here, there)) uncut.push(id);
      }
      for (const id of [...moved, ...uncut]) hosts.delete(id);
    }
    uncut = [...uncut, ...this.failedCuts(cutMeshes, hosts, openings)];
    if (moved.length) {
      console.warn(`DemeshSession: left ${moved.length} element(s) as they are, because their meshes are not where the file `
        + `puts them or have another size: ${listed(moved)}`);
    }
    if (uncut.length) {
      console.warn(`DemeshSession: left ${uncut.length} element(s) as they are, because their meshes do not match the file `
        + `with the openings cut out: ${listed(uncut)}`);
    }
    return [...moved, ...uncut].map((expressId) => {
      levels.delete(expressId);
      return { expressId, reason: 'invalid-geometry' };
    });
  }

  /** The `hosts` the engine itself failed to cut: it gives no list of them. */
  private failedCuts(meshes: readonly MeshData[], hosts: ReadonlySet<number>, openings: ReadonlyMap<number, number[]>): number[] {
    const unknown = [...hosts].filter((id) => !this.cut.has(id));
    const records = new Map<number, MeshData[]>(unknown.flatMap((id) => [id, ...openings.get(id)!]).map((id) => [id, []]));
    for (const mesh of meshes) records.get(mesh.expressId)?.push(mesh);
    for (const id of unknown) this.cut.set(id, openings.get(id)!.every((opening) => isCut(records.get(id)!, records.get(opening)!)));
    return [...hosts].filter((id) => !this.cut.get(id));
  }

  /** Whether the session meshed the source itself, with a processor that cuts. */
  private meshedWithCuts(): boolean {
    return !this.options.meshes && !this.options.geometryProcessor?.meshingSettings().skipVoids;
  }

  private async hosts(): Promise<Map<number, number[]>> {
    return this.openings ??= openingsByHost(this.source, await this.index());
  }

  /** One load for every check of the session. */
  private reference(gp: GeometryProcessor): Promise<Reference> {
    const needed = new Set([...this.openings ?? []].flat(2));
    const { geometryProcessor, coordinateInfo } = this.options;
    return this.load ??= loadReference(gp, geometryProcessor !== undefined, this.source, needed, coordinateInfo?.wasmRtcOffset)
      .catch((err) => { this.load = null; throw err; });
  }
}
