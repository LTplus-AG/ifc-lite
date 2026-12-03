/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC4 / IFC4X3 -> IFC2X3: tessellated face sets become faceted breps or face
 * based surface models (#12565). Twin of `rust/export/src/schema_tessellation.rs`,
 * pinned for both by `rust/export/tests/fixtures/schema_tessellation_vectors.json`.
 *
 * IFC2X3 has no `IfcTriangulatedFaceSet`, `IfcPolygonalFaceSet`,
 * `IfcCartesianPointList3D`, `IfcIndexedPolygonalFace` or colour/texture maps,
 * and each is a non-rooted resource that cannot be proxied, so the export used
 * to refuse the file. This pre-pass reads the source once and rewrites:
 *
 * - a face set stays at its own id (every `IfcShapeRepresentation.Items` and
 *   `IfcStyledItem.Item` naming it stays valid) as `IfcFacetedBrep(#shell)` when
 *   `Closed` is `.T.`, else `IfcFaceBasedSurfaceModel((#faces))`. An unset
 *   `Closed` is written as the surface model: a solid is a claim the source did
 *   not make, a closed surface model is not a weaker file;
 * - one `IfcCartesianPoint` per point actually used, shared by every face (and
 *   every face set over the same list) that indexes it; `CoordIndex` is 1-based
 *   and, when `PnIndex` is set, indexes it first;
 * - one `IfcPolyLoop`, `IfcFaceOuterBound`, `IfcFace` per face; a polygonal
 *   face's `InnerCoordIndices` become `IfcFaceBound` loops;
 * - the point list, the polygonal face records and the colour and texture maps
 *   of a converted set are omitted, but only when no other record names them;
 * - an `IfcShapeRepresentation` of type `Tessellation` whose items are all
 *   converted sets becomes `Brep` or `SurfaceModel`. Where its items mix, the
 *   closed ones are written as surface models so one type holds for all;
 * - `Normals`, colour maps and texture maps have no IFC2X3 slot: dropped and
 *   reported.
 *
 * A set whose lists the pre-pass cannot read is left alone (the export then
 * refuses it as before); one whose indices fall outside its list throws.
 * Armed only for an unedited full export, like the structural pre-passes.
 */
import { listItems } from './schema-converter-structural-axes.js';
import { slotRef, slotUnset, stepString, type SourceRecords } from './schema-converter-structural-source.js';
import { replaceStepArgument } from './step-argument-parser.js';
import { parseStepNumber } from './step-slot-grammar.js';

const TRIANGULATED = 'IFCTRIANGULATEDFACESET';
const POLYGONAL = 'IFCPOLYGONALFACESET';
const POINTS = 'IFCCARTESIANPOINTLIST3D';
const FACE = 'IFCINDEXEDPOLYGONALFACE';
const FACE_WITH_VOIDS = 'IFCINDEXEDPOLYGONALFACEWITHVOIDS';
const COLOUR_MAP = 'IFCINDEXEDCOLOURMAP';
const TEXTURE_MAP = 'IFCINDEXEDTRIANGLETEXTUREMAP';
const SHAPE = 'IFCSHAPEREPRESENTATION';
const REPRESENTATION_TYPE = 2;

type Kind = 'brep' | 'surface';
interface FaceSet {
  kind: Kind;
  /** `Closed` was `$`. */
  unset: boolean;
  /** `Closed` was `.T.` but a mixed representation needs a surface model. */
  demoted: boolean;
}

/** The IFC4 slots of the sets, in the order of {@link readSet}. */
const SLOTS = { [TRIANGULATED]: { points: 0, normals: 1, closed: 2 }, [POLYGONAL]: { points: 0, normals: -1, closed: 1 } } as const;

const isIndex = (s: string): boolean => /^\s*\d+\s*$/.test(s);
const indexList = (token: string | undefined): number[] | null => {
  const items = listItems(token);
  return items && items.every(isIndex) ? items.map(Number) : null;
};

export class TessellationConversion {
  private readonly sets = new Map<number, FaceSet>();
  private readonly omitted = new Set<number>();
  private readonly retyped = new Map<number, string>();
  private source: SourceRecords | undefined;
  private readonly pointIds = new Map<number, Map<number, number>>();
  private readonly pointLists = new Map<number, readonly string[]>();
  private readonly pending: string[] = [];
  private normals = 0;
  private colourMaps = 0;
  private textureMaps = 0;
  private brep = 0;
  private surface = 0;
  private unset = 0;
  private demoted = 0;
  private degenerate = 0;
  /** The exporter's express-id allocator, for the records written. */
  ids: () => number = () => { throw new Error('tessellation conversion has no id allocator'); };

  get armed(): boolean { return this.sets.size > 0; }

  isRetype(id: number): boolean { return this.retyped.has(id); }

  /** Whether `id` is a record this conversion writes, omits or retypes. */
  touches(id: number): boolean { return this.sets.has(id) || this.omitted.has(id) || this.retyped.has(id); }

  /** Reads the source; arms nothing unless it is an IFC4 or IFC4X3 source going to IFC2X3. */
  fromSource(source: SourceRecords, from: string, to: string): void {
    if (to !== 'IFC2X3' || (from !== 'IFC4' && from !== 'IFC4X3')) return;
    this.source = source;
    const lists = new Map<number, number>();
    for (const type of [TRIANGULATED, POLYGONAL] as const) {
      for (const id of source.ids(type)) {
        const slots = source.slots(id);
        const where = SLOTS[type];
        const points = slotRef(slots?.[where.points]);
        const closed = (slots?.[where.closed] ?? '').trim().toUpperCase();
        const readable = slots !== undefined && points !== null && source.type(points) === POINTS && ['.T.', '.F.', '$'].includes(closed)
          && (type === TRIANGULATED ? slots.length === 5 : slots.length === 4 && this.polygonalFaces(slots[2]) !== null);
        if (!readable) continue;
        this.sets.set(id, { kind: closed === '.T.' ? 'brep' : 'surface', unset: closed === '$', demoted: false });
        lists.set(points, (lists.get(points) ?? 0) + 1);
        if (where.normals >= 0 && !slotUnset(slots[where.normals])) this.normals++;
      }
    }
    if (this.sets.size === 0) return;
    this.settleRepresentations(source);
    this.omitResources(source, lists);
    for (const set of this.sets.values()) {
      if (set.kind === 'brep') this.brep++; else this.surface++;
      if (set.unset) this.unset++;
      if (set.demoted) this.demoted++;
    }
  }

  private polygonalFaces(token: string | undefined): number[] | null {
    const refs = listItems(token)?.map(slotRef);
    return refs && refs.length > 0 && refs.every((r): r is number => r !== null && [FACE, FACE_WITH_VOIDS].includes(this.source?.type(r) ?? '')) ? refs : null;
  }

  /** Retype every all-converted `Tessellation` representation; demote closed sets sharing one with open ones. */
  private settleRepresentations(source: SourceRecords): void {
    const reps: { id: number; items: number[] }[] = [];
    for (const id of source.ids(SHAPE)) {
      const slots = source.slots(id);
      if (stepString(slots?.[REPRESENTATION_TYPE])?.toLowerCase() !== 'tessellation') continue;
      const refs = listItems(slots?.[3])?.map(slotRef);
      if (!refs || refs.some((r) => r === null)) continue;
      // A styled item may sit among the items; it names one of them and says nothing of the shape.
      const items = (refs as number[]).filter((r) => source.type(r) !== 'IFCSTYLEDITEM');
      if (items.length > 0 && items.every((r) => this.sets.has(r))) reps.push({ id, items });
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const { items } of reps) {
        if (!items.some((i) => this.sets.get(i)!.kind === 'surface')) continue;
        for (const i of items) {
          const set = this.sets.get(i)!;
          if (set.kind === 'brep') { set.kind = 'surface'; set.demoted = true; changed = true; }
        }
      }
    }
    for (const { id, items } of reps) this.retyped.set(id, this.sets.get(items[0])!.kind === 'brep' ? 'Brep' : 'SurfaceModel');
  }

  /** The records only converted sets name: omitted, whatever the file says about them elsewhere. */
  private omitResources(source: SourceRecords, lists: ReadonlyMap<number, number>): void {
    const naming = new Map<number, number>(lists);
    const faces = new Map<number, number>();
    for (const id of this.sets.keys()) {
      for (const f of this.polygonalFaces(source.slots(id)?.[2]) ?? []) faces.set(f, (faces.get(f) ?? 0) + 1);
    }
    const maps: { id: number; list: number | null }[] = [];
    for (const [type, mapped, list] of [[COLOUR_MAP, 0, 2], [TEXTURE_MAP, 1, 2]] as const) {
      for (const id of source.ids(type)) {
        const slots = source.slots(id);
        const target = slotRef(slots?.[mapped]);
        if (target === null || !this.sets.has(target)) continue;
        this.omitted.add(id);
        if (type === COLOUR_MAP) this.colourMaps++; else this.textureMaps++;
        maps.push({ id, list: slotRef(slots?.[list]) });
      }
    }
    const resources = new Set<number>([...naming.keys(), ...faces.keys(), ...maps.flatMap((m) => (m.list === null ? [] : [m.list]))]);
    const uses = source.referrers(resources);
    const listUses = new Map<number, number>();
    for (const { list } of maps) if (list !== null) listUses.set(list, (listUses.get(list) ?? 0) + 1);
    const only = (counts: ReadonlyMap<number, number>) => {
      for (const [id, n] of counts) if (uses.get(id) === n) this.omitted.add(id);
    };
    only(naming);
    only(faces);
    only(listUses);
  }

  /**
   * The converted `line` (a face set at its own id, or a representation with
   * its type changed), null for a record the conversion omits, undefined for
   * any other.
   */
  apply(id: number, line: string): string | null | undefined {
    if (this.omitted.has(id)) return null;
    const retyped = this.retyped.get(id);
    if (retyped !== undefined) return replaceStepArgument(line, REPRESENTATION_TYPE, `'${retyped}'`) ?? undefined;
    const set = this.sets.get(id);
    if (!set || !this.source) return undefined;
    return this.write(id, set);
  }

  private points(list: number): readonly string[] {
    let points = this.pointLists.get(list);
    if (!points) {
      const members = listItems(this.source!.slots(list)?.[0]);
      if (!members || members.length === 0 || members.some((m) => listItems(m)?.length !== 3 || !listItems(m)!.every((n) => Number.isFinite(parseStepNumber(n))))) {
        throw new Error(`Cannot convert #${list} (IfcCartesianPointList3D) to IFC2X3: its CoordList is not a list of 3D points.`);
      }
      points = members.map((m) => m.trim());
      this.pointLists.set(list, points);
    }
    return points;
  }

  private write(id: number, set: FaceSet): string {
    const source = this.source!;
    const slots = source.slots(id)!;
    const type = source.type(id)!;
    const refuse = (why: string): never => { throw new Error(`Cannot convert #${id} (${type}) to IFC2X3: ${why}.`); };
    const list = slotRef(slots[0])!;
    const points = this.points(list);
    const triangles = type === TRIANGULATED;
    const pnIndex = indexList(slots[triangles ? 4 : 3]);
    if (!slotUnset(slots[triangles ? 4 : 3]) && pnIndex === null) refuse('its PnIndex is not a list of indices');
    const reach = pnIndex ? pnIndex.length : points.length;
    // The point a face's 1-based index names; the cache is per point list, so sets over one list share points.
    const used = this.pointIds.get(list) ?? new Map<number, number>();
    this.pointIds.set(list, used);
    const lines: string[] = [];
    const point = (index: number): number => {
      if (index < 1 || index > reach) refuse(`a face names index ${index} of ${reach}`);
      const at = pnIndex ? pnIndex[index - 1] : index;
      if (at < 1 || at > points.length) refuse(`PnIndex names point ${at} of ${points.length}`);
      let pid = used.get(at);
      if (pid === undefined) {
        pid = this.ids();
        used.set(at, pid);
        lines.push(`#${pid}=IFCCARTESIANPOINT(${points[at - 1]});`);
      }
      return pid;
    };
    type Face = { outer: number[]; inner: number[][] };
    const faces: Face[] = [];
    if (triangles) {
      const triples = listItems(slots[3]);
      if (!triples || triples.length === 0) refuse('its CoordIndex is not a list of triangles');
      for (const t of triples!) {
        const index = indexList(t);
        if (index?.length !== 3) refuse('its CoordIndex holds a face that is not a triangle');
        faces.push({ outer: index!, inner: [] });
      }
    } else {
      for (const f of this.polygonalFaces(slots[2])!) {
        const fs = source.slots(f);
        const outer = indexList(fs?.[0]);
        const voids = source.type(f) === FACE_WITH_VOIDS ? listItems(fs?.[1])?.map(indexList) : [];
        if (!outer || !voids || voids.includes(null)) refuse(`face #${f} has an unreadable CoordIndex`);
        faces.push({ outer: outer!, inner: voids as number[][] });
      }
    }
    // A loop needs three points (IfcPolyLoop WR21); a face whose outer loop has fewer is left out.
    const faceIds: number[] = [];
    const loop = (indices: number[]): number => {
      const refs = indices.map((i) => `#${point(i)}`).join(',');
      const lid = this.ids();
      lines.push(`#${lid}=IFCPOLYLOOP((${refs}));`);
      return lid;
    };
    for (const face of faces) {
      if (face.outer.length < 3) { this.degenerate++; continue; }
      const loops = [{ id: 0, outer: true, indices: face.outer }, ...face.inner.filter((i) => i.length >= 3).map((indices) => ({ id: 0, outer: false, indices }))];
      const bounds = loops.map((l) => {
        const lid = loop(l.indices);
        const bid = this.ids();
        lines.push(`#${bid}=${l.outer ? 'IFCFACEOUTERBOUND' : 'IFCFACEBOUND'}(#${lid},.T.);`);
        return bid;
      });
      const fid = this.ids();
      lines.push(`#${fid}=IFCFACE((${bounds.map((b) => `#${b}`).join(',')}));`);
      faceIds.push(fid);
    }
    if (faceIds.length === 0) refuse('it has no face with three or more points');
    const refs = faceIds.map((f) => `#${f}`).join(',');
    const shell = this.ids();
    lines.push(set.kind === 'brep' ? `#${shell}=IFCCLOSEDSHELL((${refs}));` : `#${shell}=IFCCONNECTEDFACESET((${refs}));`);
    this.pending.push(...lines);
    return set.kind === 'brep' ? `#${id}=IFCFACETEDBREP(#${shell});` : `#${id}=IFCFACEBASEDSURFACEMODEL((#${shell}));`;
  }

  /** Records written so far, to append after the source records. */
  added(): string[] { return this.pending.splice(0); }

  warnings(): string[] {
    const out: string[] = [];
    if (this.brep + this.surface > 0) {
      out.push(`${this.brep + this.surface} tessellated face set(s) were written without IfcTriangulatedFaceSet or IfcPolygonalFaceSet, which IFC2X3 lacks: ${this.brep} as IfcFacetedBrep, ${this.surface} as IfcFaceBasedSurfaceModel (#12565).`);
    }
    if (this.unset > 0) out.push(`${this.unset} face set(s) leave Closed unset and were written as IfcFaceBasedSurfaceModel, not as a solid (#12565).`);
    if (this.demoted > 0) out.push(`${this.demoted} closed face set(s) share a representation with an open one and were written as IfcFaceBasedSurfaceModel so one RepresentationType holds (#12565).`);
    const gone = [[this.normals, 'face set Normals'], [this.colourMaps, 'IfcIndexedColourMap'], [this.textureMaps, 'IfcIndexedTriangleTextureMap']].filter(([n]) => (n as number) > 0);
    if (gone.length > 0) out.push(`${gone.map(([n, what]) => `${n} ${what}`).join(', ')} dropped: IFC2X3 has no equivalent for a tessellated face set's normals, colours or textures (#12565).`);
    if (this.degenerate > 0) out.push(`${this.degenerate} face(s) with fewer than three points were left out of their face set: IfcPolyLoop needs three (#12565).`);
    return out;
  }
}

/** `line` through the conversion: `done` when the result is final (a written or omitted record), else the retyped line to convert on. */
export function tessellationRecord(tessellation: TessellationConversion, line: string): { line: string | null; done: boolean } | undefined {
  const id = Number(/^\s*#(\d+)/.exec(line)?.[1]);
  if (!tessellation.touches(id)) return undefined;
  const out = tessellation.apply(id, line);
  if (out === undefined) return undefined;
  return { line: out, done: out === null || !tessellation.isRetype(id) };
}

/** The loss-preview classification of a tessellation type going to IFC2X3 (#12565), or undefined for any other type. */
export function tessellationClassification(type: string, from: string, to: string, attributes: readonly string[] | undefined): { targetType: string; kind: 'lossy' | 'renamed'; droppedAttributes: readonly string[] } | undefined {
  if (to !== 'IFC2X3' || (from !== 'IFC4' && from !== 'IFC4X3')) return undefined;
  if (type === TRIANGULATED) return { targetType: 'IFCFACETEDBREP', kind: 'lossy', droppedAttributes: ['Normals'] };
  if (type === POLYGONAL) return { targetType: 'IFCFACEBASEDSURFACEMODEL', kind: 'renamed', droppedAttributes: [] };
  // Their values are written into the face records; a map has no IFC2X3 home.
  if ([POINTS, FACE, FACE_WITH_VOIDS].includes(type)) return { targetType: type, kind: 'renamed', droppedAttributes: [] };
  if ([COLOUR_MAP, TEXTURE_MAP].includes(type)) return { targetType: type, kind: 'lossy', droppedAttributes: attributes ?? [] };
  return undefined;
}
