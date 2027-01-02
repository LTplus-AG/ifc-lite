/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Names the cause of each placement refusal. `ifc-place` decides that a chain
 * is invalid and reports the placement it started from. The walk below only
 * finds which ancestor record to show, so many affected chains become one finding.
 */

import type { NotEvaluated } from '../engine/findings.js';
import type { ResolvedEntity } from '../runtime/schema-runtime.js';
import { Ref, StepInteger, StepReal, type Value } from '../runtime/values.js';
import { readPlacements } from './protocol.js';
import { RattleExecutionError } from './run.js';
import type { RattleFinding, SourceIndex } from './source-index.js';

export interface PlacementCounts {
  total: number;
  /** World frames composed exactly. */
  rational: number;
  /** Valid chains with an axis whose length is not rational, so no exact normalised frame exists. */
  irrational: number;
  errors: number;
  irrationalIds: number[];
  errorIds: number[];
}

type Cause = Pick<RattleFinding, 'category' | 'rule' | 'message'> & { instance: number; attribute?: string };

const CODES: Record<number, string> = {
  3: 'PlacementRelTo forms a cycle',
  4: 'the PlacementRelTo chain is deeper than the 64 steps the engine follows',
  5: 'a referenced record has the wrong entity type',
  6: 'an attribute or dimension is invalid',
  7: 'a direction has zero length',
  8: 'Axis and RefDirection are parallel',
  9: 'the coordinates exceed the exact arithmetic budget',
};
/** Limits of the engine, not defects of the model. */
const ENGINE_LIMITS = new Set([4, 9]);

const MAX_DEPTH = 64;

const refId = (value: Value): number | undefined => (value instanceof Ref ? value.id : undefined);

function ruleCause(entity: ResolvedEntity, instance: number, source: RegExp): Cause | undefined {
  const found = entity.rules.find(({ rule }) => source.test(rule.source));
  return found && { category: 'entity_rule', rule: `${found.declaredBy}.${found.rule.label}`, instance, message: found.rule.source };
}

function numbers(value: Value): number[] {
  if (!Array.isArray(value)) return [];
  return value.map(item => (item instanceof StepReal || item instanceof StepInteger ? item.value : typeof item === 'number' ? item : NaN));
}

function parallel(a: number[], b: number[]): boolean {
  const cross = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  return Math.hypot(...cross) <= 1e-9 * Math.hypot(...a) * Math.hypot(...b);
}

class PlacementCauses {
  constructor(private readonly index: SourceIndex) {}

  private isKind(id: number, name: string): boolean {
    return this.index.entityOf(this.index.record(id))?.isA(name) ?? false;
  }

  /** The placements from `id` to its root, to the first repeated one, or as far as the engine follows. */
  chain(id: number): { ids: number[]; cycle: number[] } {
    const ids: number[] = [];
    const seen = new Map<number, number>();
    for (let next: number | undefined = id; next !== undefined && ids.length <= MAX_DEPTH && this.isKind(next, 'IFCOBJECTPLACEMENT');) {
      const repeated = seen.get(next);
      if (repeated !== undefined) return { ids, cycle: ids.slice(repeated) };
      seen.set(next, ids.length);
      ids.push(next);
      if (!this.isKind(next, 'IFCLOCALPLACEMENT')) break;
      next = refId(this.index.attributes(next)[0]);
    }
    return { ids, cycle: [] };
  }

  private wrongType(owner: number, position: number, expected: string): Cause | undefined {
    const target = refId(this.index.attributes(owner)[position]);
    if (target === undefined || expected.split(' or ').some(name => this.isKind(target, name.toUpperCase()))) return undefined;
    const entity = this.index.entity(owner);
    return {
      category: 'schema', rule: 'invalid-type', instance: owner, attribute: `${entity.name}.${entity.attributes[position].name}`,
      message: `#${target} ${this.index.text(this.index.record(target).keyword)} is not ${expected}`,
    };
  }

  /** The defect behind `code` in one placement's own records, if it is there. */
  private local(id: number, code: number): Cause | undefined {
    const [parent, relative] = this.index.attributes(id).map(refId);
    if (code === 5) {
      const own = this.wrongType(id, 0, 'IfcObjectPlacement') ?? this.wrongType(id, 1, 'IfcAxis2Placement3D or IfcAxis2Placement2D');
      if (own) return own;
    }
    if (relative === undefined) return undefined;
    const spatial = this.isKind(relative, 'IFCAXIS2PLACEMENT3D');
    if (!spatial && !this.isKind(relative, 'IFCAXIS2PLACEMENT2D')) return undefined;
    const axes = this.index.entity(relative);
    const values = this.index.attributes(relative);
    const directionSlots = spatial ? [1, 2] : [1];
    if (code === 5) {
      const point = this.wrongType(relative, 0, 'IfcCartesianPoint');
      // IFC4X3 widened Location to IfcPoint and restricts it with a rule instead.
      if (point) return ruleCause(axes, relative, /IFCCARTESIANPOINT' IN TYPEOF/) ?? point;
      return directionSlots.map(slot => this.wrongType(relative, slot, 'IfcDirection')).find(cause => cause !== undefined);
    }
    const ratios = (slot: number) => {
      const target = refId(values[slot]);
      return target !== undefined && this.isKind(target, 'IFCDIRECTION') ? { target, values: numbers(this.index.attributes(target)[0]) } : undefined;
    };
    if (code === 7) {
      const zero = directionSlots.map(ratios).find(direction => direction?.values.length && direction.values.every(n => n === 0));
      if (!zero) return undefined;
      return ruleCause(this.index.entity(zero.target), zero.target, /DirectionRatios\s*\|/)
        ?? { category: 'schema', rule: 'placement-chain', instance: zero.target, message: 'DirectionRatios are all zero' };
    }
    if (code === 8) {
      const axis = ratios(1), direction = ratios(2);
      return spatial && axis && direction && parallel(axis.values, direction.values) ? ruleCause(axes, relative, /IfcCrossProduct/) : undefined;
    }
    if (code !== 6) return undefined;
    if (spatial && (values[1] === undefined) !== (values[2] === undefined)) return ruleCause(axes, relative, /XOR/);
    const dimension = spatial ? 3 : 2;
    const point = refId(values[0]);
    if (point !== undefined && this.isKind(point, 'IFCCARTESIANPOINT') && numbers(this.index.attributes(point)[0]).length !== dimension) {
      return ruleCause(axes, relative, /Location\.Dim\s*=/);
    }
    const names = spatial ? ['Axis', 'RefDirection'] : ['RefDirection'];
    for (const [i, slot] of directionSlots.entries()) {
      const direction = ratios(slot);
      if (direction && direction.values.length !== dimension) return ruleCause(axes, relative, new RegExp(`\\b${names[i]}\\.Dim\\s*=`));
    }
    const parentAxes = parent === undefined || !this.isKind(parent, 'IFCLOCALPLACEMENT') ? undefined : refId(this.index.attributes(parent)[1]);
    if (spatial && parentAxes !== undefined && this.isKind(parentAxes, 'IFCAXIS2PLACEMENT2D')) {
      return ruleCause(this.index.entity(id), id, /IfcCorrectLocalPlacement/);
    }
    return undefined;
  }

  /** `undefined` when no record of the chain shows the defect the engine reported. */
  cause(id: number, code: number): Cause | undefined {
    const { ids, cycle } = this.chain(id);
    if (code === 3 && cycle.length) {
      const first = cycle.reduce((a, b) => Math.min(a, b));
      return { category: 'schema', rule: 'placement-cycle', instance: first, message: `${CODES[3]}: ${cycle.slice(0, 20).map(n => `#${n}`).join(', ')}` };
    }
    for (const step of ids) {
      const found = this.isKind(step, 'IFCLOCALPLACEMENT') ? this.local(step, code) : undefined;
      if (found) return found;
    }
    return undefined;
  }
}

export function placementFindings(index: SourceIndex, report: Buffer, out: RattleFinding[], notEvaluated: NotEvaluated[]): PlacementCounts {
  const counts: PlacementCounts = { total: 0, rational: 0, irrational: 0, errors: 0, irrationalIds: [], errorIds: [] };
  const causes = new PlacementCauses(index);
  const found = new Map<string, { cause: Cause; affected: number[] }>();
  const undecided = new Map<string, number[]>();
  for (const row of readPlacements(report)) {
    counts.total++;
    if (row.kind !== 'error') {
      counts[row.kind]++;
      if (row.kind === 'irrational') counts.irrationalIds.push(row.id);
      continue;
    }
    counts.errors++;
    counts.errorIds.push(row.id);
    if (!CODES[row.code]) throw new RattleExecutionError(`ifc-place gave #${row.id} the unexpected code ${row.code}`);
    let limit = ENGINE_LIMITS.has(row.code) ? CODES[row.code] : undefined;
    let cause = limit ? undefined : causes.cause(row.id, row.code);
    if (!cause && row.code === 5) {
      // PlacementRelTo may legally name a grid or linear placement, which the engine does not compose.
      const foreign = causes.chain(row.id).ids.map(id => index.entity(id)).find(entity => !entity.isA('IFCLOCALPLACEMENT'));
      if (foreign) limit = `PlacementRelTo reaches an ${foreign.name}, which the engine does not compose`;
    }
    if (limit) {
      const ids = undecided.get(limit);
      if (ids) ids.push(row.id);
      else undecided.set(limit, [row.id]);
      continue;
    }
    cause ??= { category: 'schema', rule: 'placement-chain', instance: row.id, message: `The placement chain is invalid: ${CODES[row.code]}` };
    const key = `${cause.rule}|${cause.instance}|${cause.attribute ?? ''}`;
    const known = found.get(key);
    if (known) known.affected.push(row.id);
    else found.set(key, { cause, affected: [row.id] });
  }
  for (const { cause, affected } of found.values()) {
    const shown = affected.slice(0, 5).map(id => `#${id}`).join(', ');
    out.push({
      ...cause, entity: index.entity(cause.instance).name, check: 'placement', span: index.record(cause.instance).record,
      message: `${cause.message} (invalidates ${affected.length} placement chain${affected.length === 1 ? '' : 's'}: ${shown}${affected.length > 5 ? ', ...' : ''})`,
    });
  }
  for (const [reason, ids] of undecided) {
    notEvaluated.push({ scope: 'entity', owner: 'IfcLocalPlacement', label: ids.length === 1 ? `#${ids[0]}` : `#${ids[0]} and ${ids.length - 1} more`, reason });
  }
  return counts;
}
