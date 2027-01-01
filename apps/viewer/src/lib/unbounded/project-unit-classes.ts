/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The unit each element of a streamed file is written in, when its projects do
 * not share one (#14634). Class 0 is the first project, whose units are those of
 * the frame. A file with one project, or with equal ones, has no classes.
 */

import type { OwnedEntities } from './project-ownership-scan.js';
import { pick, type ProductColumns } from './unbounded-late-placements.js';

export interface UnitScales { lengthScale: number; planeAngleToRadians: number }

/** From `starts[i]` on, up to the next start, an id is in the units `scales[classes[i]]`. */
export interface ProjectUnitClasses { scales: UnitScales[]; starts: Uint32Array; classes: Uint16Array }
export type SavedUnitClasses = { scales: UnitScales[]; starts: number[]; classes: number[] };
export type UnitFrame = UnitScales & { projectUnits?: ProjectUnitClasses };

/** Changes between projects along the ids. A merged file has about one for each project. */
export const MAX_UNIT_RUNS = 2 ** 18;
/** Products that no relation names, between the ids of another project than the first. */
const MAX_UNOWNED = 2 ** 17;

/** The last index whose value is at most `id`, or -1. */
function lastUpTo(sorted: Uint32Array, id: number): number {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid]! <= id) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

const classAt = ({ starts, classes }: Pick<ProjectUnitClasses, 'starts' | 'classes'>, id: number): number => classes[lastUpTo(starts, id)] ?? 0;

/** The units an element is written in. */
export function unitsOfElement(frame: UnitFrame, id: number): UnitScales {
  return frame.projectUnits?.scales[classAt(frame.projectUnits, id)] ?? frame;
}

/** The products of a tile by the unit they are written in. One group, the given array itself, unless projects meet in it. */
export function groupByUnits(productIds: Uint32Array, frame: UnitFrame): Array<UnitScales & { productIds: Uint32Array }> {
  const { projectUnits } = frame;
  const { lengthScale, planeAngleToRadians } = frame;
  if (!projectUnits) return [{ productIds, lengthScale, planeAngleToRadians }];
  const groups = new Map<number, number[]>();
  for (const id of productIds) {
    const unit = classAt(projectUnits, id), group = groups.get(unit);
    if (group) group.push(id);
    else groups.set(unit, [id]);
  }
  return [...groups].map(([unit, ids]) => ({ ...projectUnits.scales[unit]!, productIds: Uint32Array.from(ids) }));
}

class Runs {
  readonly starts: number[] = [];
  readonly classes: number[] = [];
  add(start: number, unit: number): void {
    if (this.starts.at(-1) === start) {
      this.starts.pop();
      this.classes.pop();
    }
    if ((this.classes.at(-1) ?? 0) !== unit) {
      this.starts.push(start);
      this.classes.push(unit);
    }
  }
}

/** Tells the unit of each product while the file is scanned, and remembers the products that no relation names. */
export class ProductUnits {
  private readonly runs: Pick<ProjectUnitClasses, 'starts' | 'classes'>;
  private readonly unowned = new Set<number>();

  private constructor(private readonly owned: OwnedEntities, private readonly scales: UnitScales[], runs: Runs) {
    this.runs = { starts: Uint32Array.from(runs.starts), classes: Uint16Array.from(runs.classes) };
  }

  /** `null` when the projects change so often along the ids that the table would be too long. */
  static of(owned: OwnedEntities, scales: UnitScales[], maxRuns = MAX_UNIT_RUNS): ProductUnits | null {
    const runs = new Runs();
    for (let i = 0; i < owned.ids.length; i++) {
      runs.add(owned.ids[i]!, owned.classes[i]!);
      if (runs.starts.length > maxRuns) return null;
    }
    return new ProductUnits(owned, scales, runs);
  }

  /** Whether a relation says to which project this one belongs. */
  isOwned(id: number): boolean { return this.owned.ids[lastUpTo(this.owned.ids, id)] === id; }

  classOf(id: number): number {
    const at = lastUpTo(this.owned.ids, id);
    if (this.owned.ids[at] === id) return this.owned.classes[at]!;
    const around = classAt(this.runs, id);
    if (!around || this.unowned.has(id)) return 0;
    // Beyond the limit, one without any relation keeps the unit of its neighbours, here and in its tile alike.
    if (this.unowned.size >= MAX_UNOWNED) return around;
    this.unowned.add(id);
    return 0;
  }

  /** Metres per length unit of a product, relative to those of the frame. */
  private ratio(id: number): number { return this.scales[this.classOf(id)]!.lengthScale / this.scales[0]!.lengthScale; }

  /** The same products with every length in the unit of the frame, so that what follows needs to know only that one. */
  inFrameUnits(products: ProductColumns): ProductColumns {
    let out: ProductColumns | undefined;
    for (let row = 0; row < products.prodIds.length; row++) {
      const ratio = this.ratio(products.prodIds[row]!);
      if (ratio === 1) continue;
      out ??= pick(products, Array.from(products.prodIds.keys()), 0);
      for (let i = 3 * row; i < 3 * row + 3; i++) out.prodWorldXyz[i]! *= ratio;
      if (out.prodPoints) for (let i = 9 * row; i < 9 * row + 9; i++) out.prodPoints[i]! *= ratio;
    }
    return out ?? products;
  }

  /** For the tiles and the storeys, once every product has been seen. */
  table(): ProjectUnitClasses {
    const { starts, classes } = this.runs, all = new Runs(), unowned = Uint32Array.from(this.unowned).sort();
    for (let i = 0, next = 0; i < starts.length; i++) {
      const end = starts[i + 1] ?? 2 ** 32;
      all.add(starts[i]!, classes[i]!);
      for (; next < unowned.length && unowned[next]! < end; next++) {
        all.add(unowned[next]!, 0);
        if (unowned[next]! + 1 < end) all.add(unowned[next]! + 1, classes[i]!);
      }
    }
    return { scales: this.scales, starts: Uint32Array.from(all.starts), classes: Uint16Array.from(all.classes) };
  }
}

export function saveUnitClasses({ scales, starts, classes }: ProjectUnitClasses): SavedUnitClasses {
  return { scales, starts: Array.from(starts), classes: Array.from(classes) };
}

/** `null` when a saved index holds something else here. Class 0 has the units of its `frame`. */
export function restoreUnitClasses(saved: unknown, frame: UnitScales): ProjectUnitClasses | null {
  if (typeof saved !== 'object' || saved === null) return null;
  const { scales, starts, classes } = saved as Partial<SavedUnitClasses>;
  if (!Array.isArray(scales) || !Array.isArray(starts) || !Array.isArray(classes) || starts.length !== classes.length ||
    starts.length > MAX_UNIT_RUNS + 2 * MAX_UNOWNED || !scales.length || scales.length > 2 ** 16 ||
    !scales.every(unit => [unit?.lengthScale, unit?.planeAngleToRadians].every(x => typeof x === 'number' && x > 0 && Number.isFinite(x))) ||
    scales[0]!.lengthScale !== frame.lengthScale || scales[0]!.planeAngleToRadians !== frame.planeAngleToRadians ||
    !starts.every((id, i) => id === (id >>> 0) && (i === 0 || id > starts[i - 1]!)) ||
    !classes.every(unit => Number.isInteger(unit) && unit >= 0 && unit < scales.length)) return null;
  return { scales, starts: Uint32Array.from(starts), classes: Uint16Array.from(classes) };
}
