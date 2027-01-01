/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a {@link DemeshSession} simplifies (#16107). The new shape of an element
 * replaces its openings too, so it has to come from a mesh that has them cut
 * out. The session's own load of the source has; supplied meshes may not, so
 * they stand only for elements without openings. What lies elsewhere than in
 * the source, was not cut by the engine, or would lose a hole with fewer
 * triangles keeps the shape it has, with a warning.
 */

import { GeometryProcessor, type MeshData, type SimplifiedElementMesh } from '@ifc-lite/geometry';
import { ifcToViewerAxes, renderFrameWorldOffset, totalYupOffset } from '@ifc-lite/geometry/world-frame';
import { isCut, openingsByHost, type SourceIndex } from './demesh-cuts.js';
import { demeshWorldOffset, placeGap, placesOf, type Reference, type RenderFrameInfo, type Shift, type StatedFrame } from './demesh-frame.js';

type Skipped = Array<{ expressId: number; reason: string }>;
const refused = (ids: readonly number[]): Skipped => ids.map((expressId) => ({ expressId, reason: 'invalid-geometry' }));

/** Ids for a message, the first twenty. */
export const listed = (ids: readonly number[]): string =>
  `${ids.slice(0, 20).map((id) => `#${id}`).join(', ')}${ids.length > 20 ? ', ...' : ''}`;

export class DemeshProof {
  private openings: Map<number, number[]> | null = null;
  private load: Promise<Reference> | null = null;
  private offset: Promise<Shift> | null = null;
  /** Host -> whether its openings are cut out of the meshes of this engine. */
  private readonly cut = new Map<number, boolean>();

  /** `supplied`: whether the caller holds the meshes, rather than the session's own load. */
  constructor(
    private readonly source: Uint8Array,
    private readonly options: StatedFrame & { geometryProcessor?: GeometryProcessor },
    private readonly supplied: boolean,
    private readonly index: () => Promise<SourceIndex>,
  ) {}

  /** The openings among `applied` that still cut an element that keeps its original shape. */
  stillCutting(applied: { has(id: number): boolean }): Set<number> {
    return new Set([...this.openings ?? []].flatMap(([host, openings]) => (applied.has(host) ? [] : openings.filter((id) => applied.has(id)))));
  }

  /** How far `meshes` were moved, IFC Z-up metres. Throws when that cannot be told. `frame` is that of the session's own load. */
  async worldOffset(gp: GeometryProcessor, meshes: readonly MeshData[], frame: RenderFrameInfo): Promise<Shift> {
    await this.hosts();
    if (!this.supplied) return renderFrameWorldOffset(frame);
    this.offset ??= demeshWorldOffset(gp, this.source, meshes, this.options, () => this.reference(gp))
      .catch((err) => { this.offset = null; throw err; });
    return this.offset;
  }

  /**
   * The meshes to simplify for `levels`, in the frame of `meshes`, which `offset` describes, and `cutMeshes` with the
   * openings in that frame. Elements it refuses are taken from `levels` and returned as `skipped`.
   */
  async select(
    gp: GeometryProcessor, meshes: readonly MeshData[], offset: Readonly<Shift>, levels: Map<number, number>,
  ): Promise<{ records: MeshData[]; cutMeshes: readonly MeshData[]; skipped: Skipped }> {
    const openings = await this.hosts();
    const places = placesOf(meshes, levels);
    const hosts = new Set([...places.keys()].filter((id) => openings.has(id)));
    const moved: number[] = [];
    let records = meshes.filter((m) => levels.has(m.expressId));
    let cutMeshes = meshes;
    if (!this.meshedWithCuts() && (this.load || hosts.size)) {
      const load = await this.reference(gp);
      const at = ifcToViewerAxes(offset);
      const by = [at.x - load.shift.x, at.y - load.shift.y, at.z - load.shift.z];
      for (const [id, here] of places) {
        const there = load.places.get(id);
        if (!there || (!hosts.has(id) && !placeGap(here, there, by).same)) moved.push(id);
      }
      cutMeshes = load.meshes.map(({ origin: [x, y, z] = [0, 0, 0], ...m }) => ({ ...m, origin: [x - by[0], y - by[1], z - by[2]] }));
      records = [...records.filter((m) => !hosts.has(m.expressId)), ...cutMeshes.filter((m) => hosts.has(m.expressId))];
    }
    // A bounding box (level 5) has no holes anyway.
    const uncut = this.failedCuts(cutMeshes, [...hosts].filter((id) => levels.get(id)! < 5 && !moved.includes(id)), openings);
    if (moved.length) {
      console.warn(`DemeshSession: left ${moved.length} element(s) as they are, because their meshes are not where the file `
        + `puts them or have another size: ${listed(moved)}`);
    }
    if (uncut.length) {
      console.warn(`DemeshSession: left ${uncut.length} element(s) as they are, because the engine did not cut all their `
        + `openings out: ${listed(uncut)}`);
    }
    const skipped = refused([...moved, ...uncut]);
    for (const { expressId } of skipped) levels.delete(expressId);
    return { records, cutMeshes, skipped };
  }

  /**
   * The simplified `elements` whose openings are still empty. Fewer triangles can close a hole, and the opening that
   * would cut it again leaves the file with the new shape. `cutMeshes` is from {@link select}, where all openings were empty.
   */
  keepHoles(elements: readonly SimplifiedElementMesh[], cutMeshes: readonly MeshData[]): { elements: SimplifiedElementMesh[]; skipped: Skipped } {
    const shapes = new Map<number, MeshData[]>();
    for (const mesh of cutMeshes) shapes.set(mesh.expressId, [...shapes.get(mesh.expressId) ?? [], mesh]);
    const filled = new Set(elements.filter(({ expressId, level, render }) => level < 5
      && this.openings?.get(expressId)?.some((opening) => !isCut([render], shapes.get(opening) ?? []))).map((el) => el.expressId));
    if (filled.size) {
      console.warn(`DemeshSession: left ${filled.size} element(s) in the shape they have, because fewer triangles would fill `
        + `their openings: ${listed([...filled])}`);
    }
    return { elements: elements.filter((el) => !filled.has(el.expressId)), skipped: refused([...filled]) };
  }

  /** The `hosts` the engine itself failed to cut: it gives no list of them. */
  private failedCuts(meshes: readonly MeshData[], hosts: readonly number[], openings: ReadonlyMap<number, number[]>): number[] {
    const unknown = hosts.filter((id) => !this.cut.has(id));
    const records = new Map<number, MeshData[]>(unknown.flatMap((id) => [id, ...openings.get(id)!]).map((id) => [id, []]));
    for (const mesh of meshes) records.get(mesh.expressId)?.push(mesh);
    for (const id of unknown) this.cut.set(id, openings.get(id)!.every((opening) => isCut(records.get(id)!, records.get(opening)!)));
    return hosts.filter((id) => !this.cut.get(id));
  }

  /** Whether the session meshed the source itself, with a processor that cuts. */
  private meshedWithCuts(): boolean {
    return !this.supplied && !this.options.geometryProcessor?.meshingSettings().skipVoids;
  }

  private async hosts(): Promise<Map<number, number[]>> {
    return this.openings ??= openingsByHost(this.source, await this.index());
  }

  /** One load for the whole session. */
  private reference(gp: GeometryProcessor): Promise<Reference> {
    return this.load ??= this.loadSource(gp).catch((err) => { this.load = null; throw err; });
  }

  /** A processor the caller shares may skip cuts, so one of the session's own does it, at the caller's detail. */
  private async loadSource(gp: GeometryProcessor): Promise<Reference> {
    const needed = new Set([...this.openings ?? []].flat(2));
    const load = async (cutting: GeometryProcessor): Promise<Reference> => {
      const { meshes, coordinateInfo } = await cutting.process(this.source);
      return { places: placesOf(meshes), shift: totalYupOffset(coordinateInfo), meshes: meshes.filter((m) => needed.has(m.expressId)) };
    };
    if (!this.options.geometryProcessor) return load(gp);
    const { mergeLayers, tessellationQuality } = gp.meshingSettings();
    using own = new GeometryProcessor({ mergeLayers, tessellationQuality: tessellationQuality ?? undefined });
    await own.init();
    return await load(own);
  }
}
