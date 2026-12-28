/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tracks populated attributes lost when upgrading IFC2X3 schedule and order
 * records (`IfcScheduleTimeControl`, `IfcMove`, `IfcOrderAction`,
 * `IfcTimeSeriesSchedule`, `IfcProjectOrderRecord`) to IFC4 / IFC4X3.
 *
 * Follows #11326: an unset (`$`, `*`, or comment-only) slot lost nothing and
 * is never counted or named in a warning. Twin of Rust `schema_legacy_losses.rs`.
 */

import { warningDetail, type ExportWarningDetail } from './export-warning-details.js';
import { schemaAttributeNames } from './schema-attribute-names.js';
import { holdsValue } from './step-comment-skip.js';

interface LegacyTypeSpec {
  readonly type: string;
  readonly name: string;
  readonly code: 'scheduleNotConverted' | 'scheduleAsTask';
  /** The slots of each attribute group. Group `k` is bit `k` of a mask. */
  readonly groups: readonly (readonly number[])[];
  readonly describe: (mask: number) => readonly [phrase: string, plural: boolean];
}

function joinList(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

const SPECS: readonly LegacyTypeSpec[] = [
  {
    type: 'IFCSCHEDULETIMECONTROL',
    name: 'IfcScheduleTimeControl',
    code: 'scheduleNotConverted',
    groups: [[5, 6, 7, 8, 9, 10, 11, 12, 19], [13, 14, 15, 16, 17, 20, 21], [18], [22]],
    describe: (mask) => {
      const parts: string[] = [];
      if (mask & 1) parts.push('dates');
      if (mask & 2) parts.push('durations');
      if (mask & 4) parts.push('criticality');
      if (mask & 8) parts.push('progress');
      const plural = parts.length > 1 || (mask & (1 | 2)) !== 0;
      return [`the ${joinList(parts)} of their tasks`, plural];
    },
  },
  {
    type: 'IFCMOVE',
    name: 'IfcMove',
    code: 'scheduleAsTask',
    groups: [[10], [11], [12]],
    describe: (mask) => {
      const parts: string[] = [];
      if ((mask & 3) === 3) parts.push('the places they move from and to');
      else if (mask & 1) parts.push('the place they move from');
      else if (mask & 2) parts.push('the place they move to');
      if (mask & 4) parts.push('their punch lists');
      const plural = parts.length > 1 || (mask & 3) === 3 || (mask & 4) !== 0;
      return [joinList(parts), plural];
    },
  },
  {
    type: 'IFCORDERACTION',
    name: 'IfcOrderAction',
    code: 'scheduleAsTask',
    groups: [[10]],
    describe: () => ['their action IDs', true],
  },
  {
    type: 'IFCTIMESERIESSCHEDULE',
    name: 'IfcTimeSeriesSchedule',
    code: 'scheduleNotConverted',
    groups: [[5], [6], [7]],
    describe: (mask) => {
      const parts: string[] = [];
      if (mask & 1) parts.push('their dates');
      if (mask & 2) parts.push('their type');
      if (mask & 4) parts.push('the link to their time series');
      const plural = parts.length > 1 || (mask & 1) !== 0;
      return [joinList(parts), plural];
    },
  },
  {
    type: 'IFCPROJECTORDERRECORD',
    name: 'IfcProjectOrderRecord',
    code: 'scheduleNotConverted',
    groups: [[6], [5]],
    describe: (mask) => {
      const parts: string[] = [];
      if (mask & 1) parts.push('their type');
      if (mask & 2) parts.push('the list of their orders');
      return [joinList(parts), parts.length > 1];
    },
  },
];

const SPEC_BY_TYPE = new Map(SPECS.map((spec, index) => [spec.type, { spec, index }] as const));

export class LegacyScheduleLosses {
  /** The populated own attributes, before a merge turns the diagnostics into a Set of strings. */
  private readonly populated = new Map<string, Set<number>>();

  mergedLosses() {
    const lines = this.warnings();
    let line = 0;
    return SPECS.flatMap(({ type }, i) => {
      const indices = this.populated.get(type);
      return indices ? [{
        type, lineEn: lines[line++], total: this.counts[i], indices: [...indices].sort((a, b) => a - b),
      }] : [];
    });
  }

  private readonly counts = new Array<number>(SPECS.length).fill(0);
  private readonly masks = new Array<number>(SPECS.length).fill(0);
  /** The slots that held a value, by type. */
  private readonly slots = SPECS.map(() => new Set<number>());

  /** Record an upgraded IFC2X3 entity if any of its target-less own slots holds a value. */
  record(type: string, args: readonly string[]): void {
    const found = SPEC_BY_TYPE.get(type);
    if (!found) return;
    let mask = 0;
    found.spec.groups.forEach((slots, group) => {
      for (const slot of slots) if (slot < args.length && holdsValue(args[slot])) {
        mask |= 1 << group;
        this.slots[found.index].add(slot);
      }
    });
    if (mask === 0) return;
    this.counts[found.index] += 1;
    // IfcMove and IfcOrderAction inherit IfcTask's ten fields, the other records five.
    const slots = this.populated.get(type) ?? new Set<number>();
    for (let i = type === 'IFCMOVE' || type === 'IFCORDERACTION' ? 10 : 5; i < args.length; i++) {
      if (holdsValue(args[i])) slots.add(i);
    }
    this.populated.set(type, slots);
    this.masks[found.index] |= mask;
  }

  /**
   * One line per affected legacy type, naming only the attribute groups populated in the source.
   * Which warnings they are is {@link legacyLossDetails} of the returned list.
   */
  warnings(): string[] {
    const details = SPECS.flatMap((spec, i): ExportWarningDetail[] => {
      const count = this.counts[i];
      if (count === 0) return [];
      const [phrase, plural] = spec.describe(this.masks[i]);
      const names = schemaAttributeNames(spec.type, 'IFC2X3');
      const attributes = [...this.slots[i]].sort((a, b) => a - b).map((slot) => names[slot] ?? String(slot)).join(', ');
      return [warningDetail(spec.code, { count, type: spec.name, lostEn: `${phrase} ${plural ? 'are' : 'is'}`, attributes })];
    });
    const lines = details.map(({ message }) => message);
    detailsOfLines.set(lines, details);
    return lines;
  }
}

/** Kept beside the list of lines: the conversion hands only that list on. */
const detailsOfLines = new WeakMap<readonly string[], ExportWarningDetail[]>();

/** Which warnings `lines` are, for a list that {@link LegacyScheduleLosses.warnings} returned (#14777). */
export const legacyLossDetails = (lines: readonly string[]): readonly ExportWarningDetail[] => detailsOfLines.get(lines) ?? [];
