/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A product two merged files share by GlobalId keeps the first file's record.
 * Its `Representation` and `ObjectPlacement` used to be neither compared nor
 * used, so a first product without a shape stayed without one while the only
 * shape either file had was written with no owner (#12265).
 *
 * Two rules, applied where the merge has decided the second product is the
 * first one (`reconcile`, called after the plan, before the model's lines are
 * written, by the sync and the async writer alike):
 *
 * 1. The kept product has no `Representation` and the repeat has one: the kept
 *    record adopts the repeat's shape. A shape is expressed in its product's
 *    placement, so it moves with whichever placement the product has. It is
 *    adopted only when that cannot move it: the kept placement is `$` and the
 *    repeat's own placement chain is written untouched (then the repeat's
 *    placement comes along), or both resolve to the same world frame. The
 *    shape's contexts must be the unified ones, and the shape must be written. Its lengths
 *    are rescaled with the model's other records. The first candidate wins. The kept record is already text in an earlier model's
 *    lines, so its two slots are patched in place.
 * 2. A repeat whose shape or placement differs from the kept product's and is
 *    not used is counted, and reported once as a merge warning. Equal by
 *    content is not different: shapes are compared by a hash of the record
 *    graph (numbers canonical, ids by content), placements by world frame.
 *    Between models compared by content, a repeat whose set placement or
 *    shape differs is not unified at all (`merged-content-shape.ts`, #13040),
 *    so this counts a shape the kept product lacked and could not adopt, and
 *    repeats from models not compared by content.
 *
 * Unused shapes are withheld from the output (`withholdOrphanedShapes`, #12290).
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { getProductTypes } from './entity-type-sets.js';
import { WCS_TOLERANCE_M, unitScalesEqual } from './merged-context.js';
import { withholdOrphanedShapes } from './merged-orphan-shape.js';
import { decodeEntity } from './merged-subcontext.js';
import { BARE_REF_RE } from './reference-collector.js';
import { readStepSlots, replaceStepArgument, splitStepListBody, unwrapStepListSlot } from './step-argument-parser.js';
import { withoutComments } from './step-comment-skip.js';
import { stepRecordId } from './step-record-frame.js';
import { isStepSpaceCode } from './step-slot-grammar.js';
import { codedLine, shortList, type ExportWarningDetail } from './export-warning-details.js';

/** `IfcProduct.ObjectPlacement` and `.Representation`, the same slots in IFC2X3, IFC4 and IFC4X3. */
export const PLACEMENT_SLOT = 5;
export const REPRESENTATION_SLOT = 6;
/** Deepest reference chain followed (placements, nested records). */
const MAX_DEPTH = 64;
/** How many GlobalIds the warning names. */
const NAMED_GUIDS = 3;

/** What the merge records beside an emitted GlobalId so a repeat can be compared with it. */
export interface GuidShapeSource {
  /** Model the emitted record came from, and its id there. */
  modelId?: string;
  localId?: number;
  /** Metres per raw length value as written to the output (`lengthFactor * effectiveScale`). */
  metres?: number;
}

interface EmittedRecord extends GuidShapeSource { finalId: number }

/** What `reconcile` needs from the model being planned. */
export interface ShapeReconcileInput {
  model: { id: string; dataStore: IfcDataStore };
  plan: { sharedRemap: ReadonlyMap<number, number>; skipEntityIds: ReadonlySet<number>; localGuids: ReadonlyMap<number, string> };
  mode: { lengthFactor: number; effectiveScale: number };
  /** Ids the export writes, or null when everything is. */
  included: ReadonlySet<number> | null;
  /** The record a repeat of `guid` was unified onto as `finalId`: the original or a re-stamped copy (#12648). */
  guidToFinalId: { unifiedOnto(guid: string, finalId: number | undefined): EmittedRecord | undefined };
  /** The lines written so far; the kept product's record is one of them. */
  lines: string[];
  /** Id offset of this model's records in the output. */
  offset: number;
}

interface Rec { type: string; slots: string[] }
interface Owned { ds: IfcDataStore; id: number; metres: number }
/** The kept product as the output will have it: its own slots, or the ones it adopted. */
interface Kept { repSet: boolean; placementSet: boolean; rep: Owned | null; placement: Owned | null }

type Vec = [number, number, number];
interface Frame { o: Vec; x: Vec; y: Vec; z: Vec }
const IDENTITY: Frame = { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

function recordOf(ds: IfcDataStore, id: number): Rec | null {
  const text = decodeEntity(ds, id);
  const parsed = text === null ? null : readStepSlots(text);
  // Comments go here, once, so every `$`, `#N` and number test below reads the bare token.
  return parsed === null ? null : { type: parsed.type, slots: parsed.slots.map(withoutComments) };
}

const refOf = (raw: string | undefined): number | null => {
  const match = raw === undefined ? null : BARE_REF_RE.exec(raw);
  return match === null ? null : Number(match[1]);
};

function numbersOf(raw: string | undefined): number[] | null {
  const list = raw === undefined ? null : unwrapStepListSlot(raw);
  if (list === null) return null;
  const values = splitStepListBody(list.body).map(part => {
    const token = withoutComments(part);
    return token === '' ? Number.NaN : Number(token);
  });
  return values.length >= 2 && values.every(Number.isFinite) ? values : null;
}

const normalized = (v: Vec): Vec | null => {
  const length = Math.hypot(v[0], v[1], v[2]);
  return length > 1e-12 ? [v[0] / length, v[1] / length, v[2] / length] : null;
};

function vectorOf(ds: IfcDataStore, raw: string | undefined, fallback: Vec): Vec | null {
  if (raw === '$') return fallback;
  const id = refOf(raw), values = id === null ? null : numbersOf(recordOf(ds, id)?.slots[0]);
  return values === null ? null : normalized([values[0], values[1], values[2] ?? 0]);
}

/** An `IfcAxis2Placement3D` / `2D` as a frame in metres, or null when it cannot be read. */
function axisFrame(ds: IfcDataStore, id: number, metres: number): Frame | null {
  const record = recordOf(ds, id);
  if (record === null || (record.type !== 'IFCAXIS2PLACEMENT3D' && record.type !== 'IFCAXIS2PLACEMENT2D')) return null;
  const is3d = record.type === 'IFCAXIS2PLACEMENT3D';
  const pointId = refOf(record.slots[0]), point = pointId === null ? null : numbersOf(recordOf(ds, pointId)?.slots[0]);
  const z = is3d ? vectorOf(ds, record.slots[1], [0, 0, 1]) : [0, 0, 1] as Vec;
  const ref = vectorOf(ds, record.slots[is3d ? 2 : 1], [1, 0, 0]);
  if (point === null || z === null || ref === null) return null;
  const dot = ref[0] * z[0] + ref[1] * z[1] + ref[2] * z[2];
  const x = normalized([ref[0] - dot * z[0], ref[1] - dot * z[1], ref[2] - dot * z[2]]);
  if (x === null) return null;
  const y: Vec = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return { o: [point[0] * metres, point[1] * metres, (point[2] ?? 0) * metres], x, y, z };
}

const along = (p: Frame, v: Vec): Vec => [
  p.x[0] * v[0] + p.y[0] * v[1] + p.z[0] * v[2],
  p.x[1] * v[0] + p.y[1] * v[1] + p.z[1] * v[2],
  p.x[2] * v[0] + p.y[2] * v[1] + p.z[2] * v[2],
];

/** The world frame, in metres, of an `IfcLocalPlacement` chain, or null when any hop cannot be read. */
function worldFrame(ds: IfcDataStore, id: number, metres: number, depth = 0): Frame | null {
  const record = depth > MAX_DEPTH ? null : recordOf(ds, id);
  if (record === null || record.type !== 'IFCLOCALPLACEMENT') return null;
  const relativeId = refOf(record.slots[1]), local = relativeId === null ? null : axisFrame(ds, relativeId, metres);
  const parentId = refOf(record.slots[0]);
  const parent = record.slots[0] === '$' ? IDENTITY : parentId === null ? null : worldFrame(ds, parentId, metres, depth + 1);
  if (local === null || parent === null) return null;
  const o = along(parent, local.o);
  return { o: [parent.o[0] + o[0], parent.o[1] + o[1], parent.o[2] + o[2]], x: along(parent, local.x), y: along(parent, local.y), z: along(parent, local.z) };
}

function sameFrame(a: Frame, b: Frame): boolean {
  const close = (u: Vec, v: Vec) => u.every((value, index) => Math.abs(value - v[index]) <= WCS_TOLERANCE_M);
  return close(a.o, b.o) && close(a.x, b.x) && close(a.z, b.z); // y follows from x and z
}

/** A placement slot's world frame, or null when it is `$` or unreadable. */
function slotFrame(owned: Owned | null): Frame | null {
  return owned === null ? null : worldFrame(owned.ds, owned.id, owned.metres);
}

const keys = new WeakMap<IfcDataStore, Map<number, string>>();
let unreadable = 0;
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

function digest(text: string): string {
  let a = 0x811c9dc5, b = 0x9747b28c;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x5bd1e995) ^ (b >>> 15);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

/** A record's content as a key: type and slots, numbers canonical, comments and spacing outside literals dropped, each reference replaced by its target's key. */
function contentKey(ds: IfcDataStore, id: number, depth = 0): string {
  let memo = keys.get(ds);
  if (memo === undefined) keys.set(ds, memo = new Map());
  const known = memo.get(id);
  if (known !== undefined) return known;
  const record = depth > MAX_DEPTH * 4 ? null : recordOf(ds, id);
  // A record that cannot be read, a cycle and an over-deep chain equal nothing, themselves included.
  if (record === null) return `?${++unreadable}`;
  memo.set(id, `?${++unreadable}`);
  const key = digest(`${record.type}(${record.slots.map(slot => slotKey(ds, slot, depth)).join(',')})`);
  memo.set(id, key);
  return key;
}

function slotKey(ds: IfcDataStore, slot: string, depth: number): string {
  let out = '';
  for (let i = 0; i < slot.length;) {
    const c = slot[i];
    if (c === "'") {
      // A literal is kept exactly, its spaces included; outside one, spacing is not content.
      const end = stepStringLiteralEnd(slot, i);
      const stop = end === -1 ? slot.length : end;
      out += slot.slice(i, stop);
      i = stop;
    } else if (isStepSpaceCode(slot.charCodeAt(i))) {
      i++;
    } else if (c === '#' && /\d/.test(slot[i + 1] ?? '')) {
      let j = i + 1;
      while (/\d/.test(slot[j] ?? '')) j++;
      out += `#${contentKey(ds, Number(slot.slice(i + 1, j)), depth + 1)}`;
      i = j;
    } else {
      NUMBER.lastIndex = i;
      const hit = /[\w]/.test(slot[i - 1] ?? '') ? null : NUMBER.exec(slot);
      if (hit === null) { out += c; i++; } else { out += String(Number(hit[0])); i += hit[0].length; }
    }
  }
  return out;
}

function sameShape(a: Owned | null, b: Owned | null): boolean {
  return a !== null && b !== null && unitScalesEqual(a.metres, b.metres) && contentKey(a.ds, a.id) === contentKey(b.ds, b.id);
}

export class SharedProductShapes {
  private readonly stores = new Map<string, IfcDataStore>();
  private readonly kept = new Map<number, Kept>();
  private readonly differing = new Set<string>();
  private readonly dropped = new Set<number>();

  constructor(models: ReadonlyArray<{ id: string; dataStore: IfcDataStore }>) {
    for (const model of models) this.stores.set(model.id, model.dataStore);
  }

  /** One line when repeated products' shape or placement went unused, or none. */
  warnings(details: ExportWarningDetail[] = []): string[] {
    if (this.differing.size === 0) return [];
    const named = [...this.differing].slice(0, NAMED_GUIDS), more = this.differing.size - named.length;
    return [codedLine(details, 'mergeShapesDiffer', {
      count: this.differing.size, listEn: `${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}`, guids: shortList(named, more),
    })];
  }

  /**
   * After every model is written: withhold the shapes and placements of the products dropped as repeats that no written record
   * still names (`withholdOrphanedShapes`), then the warnings.
   */
  finish(lines: string[], details?: ExportWarningDetail[]): string[] {
    withholdOrphanedShapes(lines, this.dropped);
    return this.warnings(details);
  }

  /** Whether a unified repeat's shape can be adopted onto `prior` without mutating state (for `planModel`, #13132). */
  wouldAdopt(model: { id: string; dataStore: IfcDataStore }, localId: number, sharedRemap: ReadonlyMap<number, number>, metres: number, prior: EmittedRecord): { placement: boolean } | null {
    return this.resolveAdoption(model, localId, sharedRemap, metres, prior)?.adoption ?? null;
  }

  /** Record an adoption for the drop planner where `reconcile` does not run (#13132). */
  noteAdoption(model: { id: string; dataStore: IfcDataStore }, localId: number, sharedRemap: ReadonlyMap<number, number>, metres: number, prior: EmittedRecord): { placement: boolean } | null {
    const resolved = this.resolveAdoption(model, localId, sharedRemap, metres, prior);
    if (resolved === null) return null;
    const { kept, rep, placement, adoption } = resolved;
    kept.repSet = true; kept.rep = rep;
    if (adoption.placement) { kept.placementSet = true; kept.placement = placement; }
    return adoption;
  }

  reconcile(input: ShapeReconcileInput): void {
    const { model, plan, mode, guidToFinalId } = input;
    const metres = mode.lengthFactor * mode.effectiveScale;
    const adopted: Array<{ finalId: number; rep: number; placement: number | null }> = [];
    for (const [id, guid] of plan.localGuids) {
      const prior = guidToFinalId.unifiedOnto(guid, plan.sharedRemap.get(id));
      if (prior === undefined || prior.modelId === undefined || prior.localId === undefined || prior.metres === undefined) continue;
      if (input.included !== null && !input.included.has(id)) continue; // not written, so nothing of it is unused
      const later = recordOf(model.dataStore, id);
      if (later === null || !getProductTypes().has(later.type) || later.slots.length <= REPRESENTATION_SLOT) continue;
      const kept = this.keptOf(prior as Required<EmittedRecord>);
      if (kept === null) continue;
      const lateRep = later.slots[REPRESENTATION_SLOT], latePlacement = later.slots[PLACEMENT_SLOT];
      const repOwned = this.owned(model.dataStore, lateRep, metres), placementOwned = this.owned(model.dataStore, latePlacement, metres);
      // Whether adopted or not: an adopted record is named by the kept product, which keeps it.
      if (repOwned !== null) this.dropped.add(repOwned.id + input.offset);
      if (placementOwned !== null) this.dropped.add(placementOwned.id + input.offset);
      if (repOwned !== null && !kept.repSet) {
        const adoption = this.canAdopt(model.dataStore, plan.sharedRemap, kept, repOwned, placementOwned, latePlacement);
        if (adoption !== null) {
          adopted.push({ finalId: prior.finalId, rep: repOwned.id, placement: adoption.placement ? placementOwned!.id : null });
          kept.repSet = true; kept.rep = repOwned;
          if (adoption.placement) { kept.placementSet = true; kept.placement = placementOwned; }
        }
      }
      // What was adopted now is the kept product's, so it compares equal to itself.
      if (lateRep !== '$' && !sameShape(kept.rep, repOwned)) this.differing.add(guid);
      if (latePlacement !== '$' && !this.samePlacement(kept, placementOwned)) this.differing.add(guid);
    }
    if (adopted.length > 0) this.patch(adopted, input);
  }

  private resolveAdoption(
    model: { id: string; dataStore: IfcDataStore },
    localId: number,
    sharedRemap: ReadonlyMap<number, number>,
    metres: number,
    prior: EmittedRecord,
  ): { kept: Kept; rep: Owned; placement: Owned | null; adoption: { placement: boolean } } | null {
    if (prior.modelId === undefined || prior.localId === undefined || prior.metres === undefined) return null;
    const later = recordOf(model.dataStore, localId);
    if (later === null || !getProductTypes().has(later.type) || later.slots.length <= REPRESENTATION_SLOT) return null;
    const kept = this.keptOf(prior as Required<EmittedRecord>);
    if (kept === null || kept.repSet) return null;
    const rep = this.owned(model.dataStore, later.slots[REPRESENTATION_SLOT], metres);
    if (rep === null) return null;
    const rawPlacement = later.slots[PLACEMENT_SLOT];
    const placement = this.owned(model.dataStore, rawPlacement, metres);
    const adoption = this.canAdopt(model.dataStore, sharedRemap, kept, rep, placement, rawPlacement);
    return adoption === null ? null : { kept, rep, placement, adoption };
  }

  /** The kept product's slots, from the model that wrote it; memoized so the first adopter's shape stands for later candidates. */
  private keptOf(prior: Required<EmittedRecord>): Kept | null {
    const known = this.kept.get(prior.finalId);
    if (known !== undefined) return known;
    const ds = this.stores.get(prior.modelId), record = ds === undefined ? null : recordOf(ds, prior.localId);
    if (ds === undefined || record === null || !getProductTypes().has(record.type) || record.slots.length <= REPRESENTATION_SLOT) return null;
    const kept: Kept = {
      repSet: record.slots[REPRESENTATION_SLOT] !== '$', placementSet: record.slots[PLACEMENT_SLOT] !== '$',
      rep: this.owned(ds, record.slots[REPRESENTATION_SLOT], prior.metres), placement: this.owned(ds, record.slots[PLACEMENT_SLOT], prior.metres),
    };
    this.kept.set(prior.finalId, kept);
    return kept;
  }

  private owned(ds: IfcDataStore, raw: string, metres: number): Owned | null {
    const id = refOf(raw);
    return id === null ? null : { ds, id, metres };
  }

  private samePlacement(kept: Kept, later: Owned | null): boolean {
    // The placement adopted from this repeat is its own record: equal even where no frame can be read (an IfcGridPlacement).
    if (kept.placement !== null && kept.placement === later) return true;
    const a = slotFrame(kept.placement), b = slotFrame(later);
    return a !== null && b !== null && sameFrame(a, b);
  }

  /**
   * Whether the repeat's shape can become the kept product's, and whether its placement comes with it.
   * Adopting by reference keeps the repeat's own placement records as written (nothing unifies a placement),
   * so a placement adopted along with the shape keeps its world frame.
   */
  private canAdopt(dataStore: IfcDataStore, sharedRemap: ReadonlyMap<number, number>, kept: Kept, rep: Owned, placement: Owned | null, rawPlacement: string): { placement: boolean } | null {
    // Only the unified contexts: a shape in a context the merge kept apart would sit in another frame.
    // Every item must be a reference and there must be one: an unread or empty list checks no context, so it is refused.
    const rawList = recordOf(dataStore, rep.id)?.slots[2];
    const list = rawList === undefined ? null : unwrapStepListSlot(rawList);
    const items = list === null ? [] : splitStepListBody(list.body);
    if (items.length === 0) return null;
    for (const item of items) {
      const n = refOf(item);
      const context = n === null ? null : refOf(recordOf(dataStore, n)?.slots[0]);
      if (context === null || !sharedRemap.has(context)) return null;
    }
    if (!kept.placementSet) return { placement: rawPlacement !== '$' };
    // The kept placement stays, so the shape keeps its place only where both resolve to one frame.
    const a = slotFrame(kept.placement), b = rawPlacement === '$' ? IDENTITY : slotFrame(placement);
    return a !== null && b !== null && sameFrame(a, b) ? { placement: false } : null;
  }

  /** Write the adopted slots into the kept products' already-emitted lines. */
  private patch(adopted: Array<{ finalId: number; rep: number; placement: number | null }>, { lines, offset }: ShapeReconcileInput): void {
    const wanted = new Map(adopted.map(entry => [entry.finalId, entry]));
    for (let index = 0; index < lines.length && wanted.size > 0; index++) {
      if (lines[index].charCodeAt(0) !== 35) continue;
      const id = stepRecordId(lines[index]);
      const entry = id === null ? undefined : wanted.get(id);
      if (entry === undefined) continue;
      wanted.delete(entry.finalId);
      const withShape = replaceStepArgument(lines[index], REPRESENTATION_SLOT, `#${entry.rep + offset}`);
      const patched = withShape !== null && entry.placement !== null ? replaceStepArgument(withShape, PLACEMENT_SLOT, `#${entry.placement + offset}`) : withShape;
      if (patched === null) throw new Error(`Internal error: the merged product #${entry.finalId} cannot take the shape it was given.`);
      lines[index] = patched;
    }
    if (wanted.size > 0) throw new Error(`Internal error: the merged product #${[...wanted.keys()][0]} is not among the lines written.`);
  }
}
