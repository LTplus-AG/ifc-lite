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
 *   not make, a closed surface model is not a weaker file. So is a closed set
 *   that loses a face or hole naming three or more distinct points (a dropped
 *   face takes its holes), or loses any loop and keeps faces that do not meet
 *   every edge exactly twice: its shell is open. So is a closed set whose faces
 *   fall into patches that share no point: an IfcClosedShell is one connected
 *   shell, so each patch is a face set of the surface model;
 * - one `IfcCartesianPoint` per point actually used, shared by every face (and
 *   every face set over the same list) that indexes it; `CoordIndex` is 1-based
 *   and, when `PnIndex` is set, indexes it first;
 * - one `IfcPolyLoop`, `IfcFaceOuterBound`, `IfcFace` per face; a polygonal
 *   face's `InnerCoordIndices` become `IfcFaceBound` loops;
 * - the point list, the polygonal face records, the colour and texture maps
 *   (and the lists and texture coordinate records only those maps name) of a
 *   converted set are omitted, but only when no other record names them;
 * - an `IfcShapeRepresentation` of type `Tessellation` or `SurfaceOrSolidModel`
 *   with converted sets becomes `Brep`, `SurfaceModel` or `SolidModel` according to
 *   its output items; incompatible mixtures are refused;
 * - `Normals`, a point list's `TagList`, colour maps and texture maps have no
 *   IFC2X3 slot: dropped and reported.
 *
 * A set whose lists the pre-pass cannot read is left alone (the export then
 * refuses it as before); one it can read but whose faces it cannot write (an
 * index outside its list, a point list that is not 3D), or that would be a
 * surface model while a Boolean result names it as an operand (IFC2X3's
 * `IfcBooleanOperand` has no surface model, #12742), is refused at the
 * record, and the loss preview reports it blocked: both are decided when the
 * source is read, before any record is written. Armed only for an unedited
 * full export, like the structural pre-passes.
 */
import { decodeStepStringLiteral } from '@ifc-lite/encoding';
import { listItems } from './schema-converter-structural-axes.js';
import { slotRef, slotUnset, stepString, type SourceRecords } from './schema-converter-structural-source.js';
import { readStepSlots, replaceStepArgument } from './step-argument-parser.js';
import { withoutComments } from './step-comment-skip.js';
import { skipStepTrivia } from './step-slot-grammar.js';
import { indexList, planFaces, readPoints, type Face } from './schema-converter-tessellation-plan.js';
import { MAP_LABEL, MAP_TYPES, omitResources, type MapType } from './schema-converter-tessellation-omit.js';

export const TRIANGULATED = 'IFCTRIANGULATEDFACESET';
export const POLYGONAL = 'IFCPOLYGONALFACESET';
export const POINTS = 'IFCCARTESIANPOINTLIST3D';
export const FACE = 'IFCINDEXEDPOLYGONALFACE';
export const FACE_WITH_VOIDS = 'IFCINDEXEDPOLYGONALFACEWITHVOIDS';
export const SHAPE = 'IFCSHAPEREPRESENTATION';
const REPRESENTATION_TYPE = 2;
const RETYPED_LABELS = ['tessellation', 'surfaceorsolidmodel'];
const BOTH_TARGETS = 'IFCFACETEDBREP or IFCFACEBASEDSURFACEMODEL';

type Kind = 'brep' | 'surface';
/** How the pre-pass writes one face set. */
interface FaceSet {
  kind: Kind;
  /** `Closed` was `$`. */
  unset: boolean;
  /** `Closed` was `.T.` but a face or hole that may have had area was left out, or the faces kept do not meet every edge exactly twice: the shell is open. */
  opened: boolean;
  /** `Closed` was `.T.` but the faces fall into patches that share no point: an IfcClosedShell is one connected shell, so each patch is a face set of a surface model. */
  split: boolean;
  /** Faces or inner loops the plan leaves out: the written set is not the source's. */
  lossy: boolean;
}

/** The IFC4 slots of the sets that matter here. */
const SLOTS = { [TRIANGULATED]: { points: 0, normals: 1, closed: 2 }, [POLYGONAL]: { points: 0, normals: -1, closed: 1 } } as const;

/** IFC4's `IfcBooleanResult` and its subtype, whose operands are slots 1 and 2. */
const BOOLEAN_RESULTS = ['IFCBOOLEANRESULT', 'IFCBOOLEANCLIPPINGRESULT'];
const OPERAND = "a Boolean result names it as an operand, and IFC2X3's IfcBooleanOperand accepts no surface model (#12742)";

/** The records a Boolean result names as an operand, read without caching the results' slots. Rust: `Index::operands`. */
function booleanOperands(source: SourceRecords): Set<number> {
  const operands = new Set<number>();
  for (const type of BOOLEAN_RESULTS) {
    for (const id of source.ids(type)) {
      const slots = readStepSlots(source.text(id) ?? '')?.slots;
      for (const at of [1, 2]) {
        const operand = slotRef(slots?.[at]);
        if (operand !== null) operands.add(operand);
      }
    }
  }
  return operands;
}

export class TessellationConversion {
  private readonly sets = new Map<number, FaceSet>();
  /** Sets the pre-pass reads but cannot write, with why: refused at the record. */
  private readonly refused = new Map<number, string>();
  private readonly omitted = new Set<number>();
  private readonly retyped = new Map<number, string>();
  private source: SourceRecords | undefined;
  private readonly pointIds = new Map<number, Map<number, number>>();
  private readonly pointLists = new Map<number, readonly string[] | string>();
  private readonly pending: string[] = [];
  private normals = 0;
  private tagLists = 0;
  /** Dropped maps, by source type. */
  private readonly maps = new Map<string, number>();
  private brep = 0;
  private surface = 0;
  private unset = 0;
  private opened = 0;
  private split = 0;
  private degenerate = 0;
  private holes = 0;
  /** The exporter's express-id allocator, for the records written. */
  ids: () => number = () => { throw new Error('tessellation conversion has no id allocator'); };

  get armed(): boolean { return this.sets.size > 0 || this.refused.size > 0; }

  isRefused(id: number): boolean { return this.refused.has(id); }

  isRetype(id: number): boolean { return this.retyped.has(id); }

  /** Whether `id` is a record this conversion writes, omits, retypes or refuses. */
  touches(id: number): boolean { return this.sets.has(id) || this.refused.has(id) || this.omitted.has(id) || this.retyped.has(id); }
  /** `line` through the conversion when armed: `done` when the result is final (a written or omitted record), else the retyped line to convert on. */
  record(line: string): { line: string | null; done: boolean } | undefined {
    if (!this.armed) return undefined;
    const id = Number(/^#(\d+)/.exec(line.slice(skipStepTrivia(line, 0)))?.[1]); // a comment may come before the id
    if (!this.touches(id)) return undefined;
    const out = this.apply(id, line);
    if (out === undefined) return undefined;
    return { line: out, done: out === null || !this.isRetype(id) };
  }

  /** The records the conversion leaves out, by express id. */
  omittedIds(): ReadonlySet<number> { return this.omitted; }

  /** How a set the pre-pass can write goes out; undefined for any other record. */
  faceSet(id: number): Readonly<FaceSet> | undefined { return this.sets.get(id); }

  /** Reads the source; arms nothing unless it is an IFC4 or IFC4X3 source going to IFC2X3. */
  fromSource(source: SourceRecords, from: string, to: string, extraListClaims?: ReadonlyMap<number, number>): void {
    if (!tessellationApplies(from, to)) return;
    this.source = source;
    const lists = new Map<number, number>();
    // Read only once a set would be a surface model: most models have none.
    let operands: Set<number> | undefined;
    for (const type of [TRIANGULATED, POLYGONAL] as const) {
      for (const id of source.ids(type)) {
        const slots = source.slots(id);
        const where = SLOTS[type];
        const points = slotRef(slots?.[where.points]);
        const closed = withoutComments(slots?.[where.closed] ?? '').toUpperCase();
        const readable = slots !== undefined && points !== null && source.type(points) === POINTS && ['.T.', '.F.', '$'].includes(closed)
          && (type === TRIANGULATED ? slots.length === 5 : slots.length === 4 && this.polygonalFaces(slots[2]) !== null);
        if (!readable || slots === undefined) continue;
        const why = this.plan(id, type, slots);
        // Refused or converted, the set is the one record that stops or replaces what it names.
        lists.set(points, (lists.get(points) ?? 0) + 1);
        if (typeof why === 'string') { this.refused.set(id, why); continue; }
        // A loop without area can stand in for a face that is missing: once one is left out, the kept loops must close by themselves.
        const opened = closed === '.T.' && (why.opened || ((why.left > 0 || why.innerLeft > 0) && !sealed(why.faces, (this.points(points) as readonly string[]).length)));
        const split = closed === '.T.' && !opened && patches(why.faces).length > 1;
        const kind = closed === '.T.' && !opened && !split ? 'brep' : 'surface';
        if (kind === 'surface' && (operands ??= booleanOperands(source)).has(id)) { this.refused.set(id, OPERAND); continue; }
        this.sets.set(id, { kind, unset: closed === '$', opened, split, lossy: why.left > 0 || why.innerLeft > 0 });
        if (where.normals >= 0 && !slotUnset(slots[where.normals])) this.normals++;
      }
    }
    if (this.sets.size + this.refused.size === 0) return;
    this.tagLists = omitResources(source, this.sets, [...this.sets.keys(), ...this.refused.keys()], lists, this.omitted, this.maps, (id) => this.polygonalFaces(source.slots(id)?.[2]), extraListClaims);
    this.settleRepresentations(source);
    for (const set of this.sets.values()) {
      if (set.kind === 'brep') this.brep++; else this.surface++;
      if (set.unset) this.unset++;
      if (set.opened) this.opened++;
      if (set.split) this.split++;
    }
  }

  private polygonalFaces(token: string | undefined): number[] | null {
    const refs = listItems(token)?.map(slotRef);
    return refs && refs.length > 0 && refs.every((r): r is number => r !== null && [FACE, FACE_WITH_VOIDS].includes(this.source?.type(r) ?? '')) ? refs : null;
  }

  /** Choose the IFC2X3 label from the output geometry of each affected representation. */
  private settleRepresentations(source: SourceRecords): void {
    for (const id of source.ids(SHAPE)) {
      const slots = source.slots(id);
      if (!RETYPED_LABELS.includes(decodeStepStringLiteral(stepString(slots?.[REPRESENTATION_TYPE]) ?? '').toLowerCase())) continue;
      const refs = listItems(slots?.[3])?.map(slotRef);
      if (!refs || refs.some((r) => r === null)) continue;
      const items = (refs as number[]).filter((r) => source.type(r) !== 'IFCSTYLEDITEM');
      if (!items.some((item) => this.sets.has(item))) continue;
      const kinds = items.map((item) => {
        const set = this.sets.get(item);
        if (set) return set.kind;
        switch (source.type(item)) {
          case 'IFCFACETEDBREP':
          case 'IFCFACETEDBREPWITHVOIDS': return 'brep';
          case 'IFCFACEBASEDSURFACEMODEL':
          case 'IFCSHELLBASEDSURFACEMODEL': return 'surface';
          case 'IFCCSGSOLID':
          case 'IFCEXTRUDEDAREASOLID':
          case 'IFCREVOLVEDAREASOLID':
          case 'IFCSURFACECURVESWEPTAREASOLID':
          case 'IFCSWEPTDISKSOLID': return 'solid';
          default: return 'unsupported';
        }
      });
      if (kinds.every((kind) => kind === 'brep')) {
        this.retyped.set(id, 'Brep');
      } else if (kinds.every((kind) => kind === 'brep' || kind === 'surface')) {
        this.retyped.set(id, 'SurfaceModel');
      } else if (kinds.every((kind) => kind === 'brep' || kind === 'solid')) {
        this.retyped.set(id, 'SolidModel');
      } else {
        this.refused.set(id, 'no IFC2X3 representation type accepts all converted items');
      }
    }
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
    const why = this.refused.get(id);
    if (why !== undefined) throw new Error(`Cannot convert #${id} (${this.source!.type(id)}) to IFC2X3: ${why}.`);
    const set = this.sets.get(id);
    if (!set || !this.source) return undefined;
    return this.write(id, set);
  }

  /** The point list `list` as written points, or why it is not one. */
  private points(list: number): readonly string[] | string {
    let points = this.pointLists.get(list);
    if (points === undefined) {
      points = readPoints(this.source!.slots(list)?.[0]);
      this.pointLists.set(list, points);
    }
    return points;
  }

  /** The faces of set `id` resolved to point numbers, or why the set cannot be written. */
  private plan(id: number, type: string, slots: readonly string[]) {
    const points = this.points(slotRef(slots[0])!);
    if (typeof points === 'string') return points;
    const triangles = type === TRIANGULATED;
    const faces: Face[] = [];
    if (triangles) {
      const triples = listItems(slots[3]);
      if (!triples || triples.length === 0) return 'its CoordIndex is not a list of triangles';
      for (const t of triples) {
        const index = indexList(t);
        if (index?.length !== 3) return 'its CoordIndex holds a face that is not a triangle';
        faces.push({ outer: index, inner: [] });
      }
    } else {
      for (const f of this.polygonalFaces(slots[2])!) {
        const fs = this.source!.slots(f);
        const outer = indexList(fs?.[0]);
        const voids = this.source!.type(f) === FACE_WITH_VOIDS ? listItems(fs?.[1])?.map(indexList) : [];
        if (!outer || !voids || voids.includes(null)) return `face #${f} has an unreadable CoordIndex`;
        faces.push({ outer, inner: voids as number[][] });
      }
    }
    return planFaces(points, slots[triangles ? 4 : 3], faces);
  }

  private write(id: number, set: FaceSet): string {
    const slots = this.source!.slots(id)!;
    const list = slotRef(slots[0])!;
    const points = this.points(list) as readonly string[];
    const plan = this.plan(id, this.source!.type(id)!, slots);
    if (typeof plan === 'string') throw new Error(`Cannot convert #${id} to IFC2X3: ${plan}.`);
    // The point a face's 1-based index names; the cache is per point list, so sets over one list share points.
    const used = this.pointIds.get(list) ?? new Map<number, number>();
    this.pointIds.set(list, used);
    const lines: string[] = [];
    const point = (at: number): number => {
      let pid = used.get(at);
      if (pid === undefined) {
        pid = this.ids();
        used.set(at, pid);
        lines.push(`#${pid}=IFCCARTESIANPOINT(${points[at - 1]});`);
      }
      return pid;
    };
    const bound = (indices: number[], outer: boolean): number => {
      const refs = indices.map((i) => `#${point(i)}`).join(',');
      const lid = this.ids();
      lines.push(`#${lid}=IFCPOLYLOOP((${refs}));`);
      const bid = this.ids();
      lines.push(`#${bid}=${outer ? 'IFCFACEOUTERBOUND' : 'IFCFACEBOUND'}(#${lid},.T.);`);
      return bid;
    };
    const faceIds = plan.faces.map(({ outer, inner }) => {
      const bounds = [bound(outer, true), ...inner.map((i) => bound(i, false))];
      const fid = this.ids();
      lines.push(`#${fid}=IFCFACE((${bounds.map((b) => `#${b}`).join(',')}));`);
      return fid;
    });
    this.degenerate += plan.left;
    this.holes += plan.innerLeft;
    const groups = set.kind === 'brep' ? [faceIds.map((_, i) => i)] : patches(plan.faces);
    const shells = groups.map((group) => {
      const refs = group.map((i) => `#${faceIds[i]}`).join(',');
      const shell = this.ids();
      lines.push(set.kind === 'brep' ? `#${shell}=IFCCLOSEDSHELL((${refs}));` : `#${shell}=IFCCONNECTEDFACESET((${refs}));`);
      return shell;
    });
    // One at a time: a spread of a large set's records is an argument list past the engine's limit.
    for (const line of lines) this.pending.push(line);
    return set.kind === 'brep' ? `#${id}=IFCFACETEDBREP(#${shells[0]});` : `#${id}=IFCFACEBASEDSURFACEMODEL((${shells.map((s) => `#${s}`).join(',')}));`;
  }

  /** Records written so far, to append after the source records. */
  added(): string[] { return this.pending.splice(0); }

  warnings(): string[] {
    const out: string[] = [];
    if (this.brep + this.surface > 0) {
      out.push(`${this.brep + this.surface} tessellated face set(s) were written without IfcTriangulatedFaceSet or IfcPolygonalFaceSet, which IFC2X3 lacks: ${this.brep} as IfcFacetedBrep, ${this.surface} as IfcFaceBasedSurfaceModel (#12565).`);
    }
    if (this.unset > 0) out.push(`${this.unset} face set(s) leave Closed unset and were written as IfcFaceBasedSurfaceModel, not as a solid (#12565).`);
    if (this.opened > 0) out.push(`${this.opened} closed face set(s) lost a face or hole that may have had area, or kept faces that do not meet every edge exactly twice, and were written as IfcFaceBasedSurfaceModel, not as a solid (#12565).`);
    if (this.split > 0) out.push(`${this.split} closed face set(s) hold faces that share no point and were written as IfcFaceBasedSurfaceModel, one IfcConnectedFaceSet per body, not as a solid: an IfcClosedShell is one connected shell (#12565).`);
    const gone = [[this.normals, 'face set Normals'], ...MAP_TYPES.map((type) => [this.maps.get(type) ?? 0, MAP_LABEL[type]]), [this.tagLists, 'IfcCartesianPointList3D TagList']].filter(([n]) => (n as number) > 0);
    if (gone.length > 0) out.push(`${gone.map(([n, what]) => `${n} ${what}`).join(', ')} dropped: IFC2X3 has no equivalent for a tessellated face set's normals, point labels, colours or textures (#12565).`);
    if (this.degenerate > 0) out.push(`${this.degenerate} face(s) whose loop has fewer than three distinct points, or repeats one, were left out of their face set: IfcPolyLoop needs three, each once (#12565).`);
    if (this.holes > 0) out.push(`${this.holes} inner loop(s) with fewer than three distinct points, or repeating one, were left out of their faces, which are written without that hole: IfcPolyLoop needs three, each once (#12565).`);
    return out;
  }
}

/**
 * The faces of an open set grouped into patches that share a point, as the face
 * numbers of each, in order of first face: an IfcConnectedFaceSet's faces are
 * arcwise connected, so each patch becomes its own set.
 */
function patches(faces: readonly Face[]): number[][] {
  const parent = new Map<number, number>();
  const find = (p: number): number => {
    let r = p;
    for (let next = parent.get(r); next !== undefined && next !== r; next = parent.get(r)) r = next;
    // Path compression keeps a large mesh's chain of shared points short.
    for (let q = p; q !== r;) { const next = parent.get(q)!; parent.set(q, r); q = next; }
    return r;
  };
  for (const { outer, inner } of faces) for (const p of [...outer, ...inner.flat()]) parent.set(find(p), find(outer[0]));
  const groups = new Map<number, number[]>();
  faces.forEach(({ outer }, i) => {
    const key = find(outer[0]);
    const group = groups.get(key);
    if (group) group.push(i); else groups.set(key, [i]);
  });
  return [...groups.values()];
}

/** Whether every edge of the loops of `faces`, over `count` points, is met exactly twice, as an IfcClosedShell's edges are. */
function sealed(faces: readonly Face[], count: number): boolean {
  const uses = new Map<number, number>();
  const walk = (loop: readonly number[]): void => {
    for (let i = 0; i < loop.length; i++) {
      const p = loop[i], q = loop[(i + 1) % loop.length];
      // Exact while count stays under about 9.4e7 points: (count + 1)^2 fits a double's integers.
      const edge = Math.min(p, q) * (count + 1) + Math.max(p, q);
      uses.set(edge, (uses.get(edge) ?? 0) + 1);
    }
  };
  for (const { outer, inner } of faces) {
    walk(outer);
    for (const loop of inner) walk(loop);
  }
  for (const n of uses.values()) if (n !== 2) return false;
  return true;
}

/** Whether a conversion between the schemas writes face sets as faceted breps or surface models. */
export const tessellationApplies = (from: string, to: string): boolean => to === 'IFC2X3' && (from === 'IFC4' || from === 'IFC4X3');

/** Whether the conversion of `type` is planned from source records: a set from its Closed and faces; a point list, face or map from the set that consumes it. Without the records it cannot be planned and blocks the preview (#12565). */
export const plannedFromRecords = (type: string, from: string, to: string): boolean =>
  tessellationClassification(type, from, to, undefined) !== undefined;

/**
 * The per-type classification of a tessellation type going to IFC2X3 (#12565), or undefined for any other type. The loss preview reads records instead; without them it blocks these types (`plannedFromRecords`).
 *
 * `classifyEntityTypeConversion` sees a type name, not records, so for these types the answer is what a record that is consumed converts to: an `IfcCartesianPointList3D` or `IfcIndexedPolygonalFace` is `renamed` because the face set that names it writes its values, yet the export refuses one no converted set names. Which records are refused is a fact of the file, so read it from `analyzeConversionLoss`, which classifies them record by record and reports the refused ones as `blocked`.
 */
export function tessellationClassification(type: string, from: string, to: string, attributes: readonly string[] | undefined): { targetType: string; kind: 'lossy' | 'renamed'; droppedAttributes: readonly string[] } | undefined {
  if (!tessellationApplies(from, to)) return undefined;
  // Closed, and so the target, is a value of the record: without the record both are possible.
  if (type === TRIANGULATED) return { targetType: BOTH_TARGETS, kind: 'lossy', droppedAttributes: ['Normals'] };
  if (type === POLYGONAL) return { targetType: BOTH_TARGETS, kind: 'renamed', droppedAttributes: [] };
  // Their values are written into the face records; a map has no IFC2X3 home.
  if ([POINTS, FACE, FACE_WITH_VOIDS].includes(type)) return { targetType: type, kind: 'renamed', droppedAttributes: [] };
  if (MAP_TYPES.includes(type as MapType)) return { targetType: type, kind: 'lossy', droppedAttributes: attributes ?? [] };
  return undefined;
}
