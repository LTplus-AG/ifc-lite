/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Chooses the point to show and follows its references: from an element of the building down to one of its points, and
 * up through the relationships to IfcProject. Every step is a reference the file states.
 */
import { argumentsOf } from '../field.js';
import type { Records } from './scan.js';
import { Refusal } from './scan.js';
import type { Shelf } from './shelf.js';
import { BEST_SCORE, pointScore, refsOf } from './step.js';

export interface Path {
  /** Ids from the point up, relationships included. */
  chain: number[];
  /** The element among them, 0 when the point belongs to none. */
  element: number;
}

/** What hangs on nearly everything and says nothing about shape. */
const ASIDE = /CONTEXT|UNIT|STYLE|COLOUR|OWNERHISTORY|PERSON|ORGANIZATION|APPLICATION|MATERIAL|PRESENTATION|PROPERTY|DIRECTION|SHAPEASPECT/;
/** Relations that say where something belongs: argument of the whole, argument of its parts. */
const WHOLES: Record<string, [number, number]> = {
  IFCRELAGGREGATES: [4, 5],
  IFCRELNESTS: [4, 5],
  IFCRELCONTAINEDINSPATIALSTRUCTURE: [5, 4],
};
const SPATIAL = /^IFC(PROJECT|SITE|BUILDING|BUILDINGSTOREY|SPACE|FACILITY|FACILITYPART|BRIDGE|BRIDGEPART|ROAD|ROADPART|RAILWAY|RAILWAYPART|MARINEFACILITY|MARINEPART|SPATIALZONE)$/;
/** Longest relation that is read, and time given to the search in milliseconds. */
const RELATION = 1 << 25;
const PATIENCE = 2500;
const TRIES = 160;

const evenly = (count: number, wanted: number): number[] => {
  const n = Math.min(count, wanted);
  return Array.from({ length: n }, (_, i) => Math.floor(((i + 0.5) / n) * count));
};

const refOf = (argument: string | undefined): number => Number(/^\s*#(\d+)\s*$/.exec(argument ?? '')?.[1] ?? 0);

export class Follower {
  private readonly started = performance.now();

  constructor(private readonly records: Records, private readonly shelf: Shelf, private readonly rowOf: (id: number) => number) {}

  private typeOf(row: number): string {
    return this.records.typeNames[this.records.types[row]] ?? '';
  }

  private get late(): boolean {
    return performance.now() - this.started > PATIENCE;
  }

  private rows(wanted: (type: string) => boolean): number[] {
    const { typeNames, types, count } = this.records;
    const yes = typeNames.map(wanted);
    const out: number[] = [];
    if (yes.includes(true)) for (let row = 0; row < count; row += 1) if (yes[types[row]]) out.push(row);
    return out;
  }

  async find(): Promise<Path> {
    const wholes = await this.wholes();
    const best = await this.throughElements(wholes) ?? await this.anyPoint();
    if (!best) throw new Refusal('This file has no point with coordinates to show. It was read, but there is nothing to stand on.');
    return best;
  }

  /** For every part: the relation that places it, and the whole it belongs to. */
  private async wholes(): Promise<Map<number, [number, number]>> {
    const out = new Map<number, [number, number]>();
    for (const row of this.rows((type) => type in WHOLES)) {
      const line = await this.shelf.line(row, RELATION);
      const [whole, parts] = WHOLES[this.typeOf(row)];
      const given = argumentsOf(line);
      const above = refOf(given[whole]);
      if (!above) continue;
      for (const match of (given[parts] ?? '').matchAll(/#(\d+)/g)) {
        const part = Number(match[1]);
        if (!out.has(part)) out.set(part, [this.records.ids[row], above]);
      }
    }
    return out;
  }

  /** From an element up to the project, or as far as the file goes. */
  private up(element: number, wholes: Map<number, [number, number]>): number[] {
    const out = [element];
    for (let step = wholes.get(element); step && out.length < 24; step = wholes.get(step[1])) {
      if (out.includes(step[1])) break;
      out.push(...step);
    }
    return out;
  }

  private async throughElements(wholes: Map<number, [number, number]>): Promise<Path | null> {
    const parts = [...wholes.keys()].filter((id) => {
      const row = this.rowOf(id);
      return row >= 0 && !SPATIAL.test(this.typeOf(row));
    });
    // Files without a structure still have elements; their type names end in a handful of ways.
    const elements = parts.length ? parts
      : this.rows((type) => /^IFC(WALL|SLAB|BEAM|COLUMN|DOOR|WINDOW|PLATE|MEMBER|ROOF|STAIR|FOOTING|PILE|RAILING|COVERING|CURTAINWALL|BUILDINGELEMENTPROXY|FLOW|FURNI|PIPE|DUCT|MECHANICALFASTENER)/.test(type)
        && !type.endsWith('TYPE')).map((row) => this.records.ids[row]);
    let best: { path: Path; score: number } | null = null;
    for (const n of evenly(elements.length, TRIES)) {
      const id = elements[n];
      const line = await this.shelf.line(this.rowOf(id));
      const given = argumentsOf(line);
      const above = this.up(id, wholes);
      for (const [start, bonus] of [[refOf(given[6]), 2], [refOf(given[5]), 0]]) {
        const found = start ? await this.down(start) : null;
        if (!found) continue;
        const named = /^'.*\S.*'$/.test(given[2] ?? '') ? 1 : 0;
        const score = found.score + bonus + named + (above.length > 1 ? 2 : 0);
        if (!best || score > best.score) best = { path: { chain: [...found.chain, ...above], element: id }, score };
      }
      if (best && (best.score >= BEST_SCORE + 4 || this.late)) break;
    }
    return best?.path ?? null;
  }

  /** The best point a record leads to, with the way back up: point first, `start` last. */
  private async down(start: number): Promise<{ chain: number[]; score: number } | null> {
    const from = new Map([[start, 0]]);
    const queue = [start];
    let best: { id: number; score: number } | null = null;
    for (let i = 0; i < queue.length && i < 140; i += 1) {
      const row = this.rowOf(queue[i]);
      if (row < 0) continue;
      const line = await this.shelf.line(row);
      if (this.typeOf(row) === 'IFCCARTESIANPOINT') {
        const score = pointScore(line);
        if (score >= 0 && (!best || score > best.score)) best = { id: queue[i], score };
        if (score >= BEST_SCORE) break;
        continue;
      }
      for (const id of refsOf(line).slice(0, 24)) {
        const next = this.rowOf(id);
        if (next < 0 || from.has(id) || ASIDE.test(this.typeOf(next))) continue;
        from.set(id, queue[i]);
        queue.push(id);
      }
    }
    if (!best) return null;
    const chain: number[] = [];
    for (let id = best.id; id; id = from.get(id) ?? 0) chain.push(id);
    return { chain, score: best.score };
  }

  /** No element leads to a point: take one from anywhere, and whoever names it nearby. */
  private async anyPoint(): Promise<Path | null> {
    const points = this.rows((type) => type === 'IFCCARTESIANPOINT');
    let best: { row: number; score: number } | null = null;
    for (const n of evenly(points.length, 400)) {
      const score = pointScore(await this.shelf.line(points[n]));
      if (score >= 0 && (!best || score > best.score)) best = { row: points[n], score };
      if (best && best.score >= BEST_SCORE) break;
    }
    if (!best) return null;
    const { ids, count } = this.records;
    const chain = [ids[best.row]];
    for (let row = best.row + 1; row < Math.min(count, best.row + 400) && chain.length < 5; row += 1) {
      if (refsOf(await this.shelf.line(row)).includes(chain[chain.length - 1])) chain.push(ids[row]);
    }
    return { chain, element: 0 };
  }
}
