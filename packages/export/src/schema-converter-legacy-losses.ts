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

import { holdsValue } from './step-comment-skip.js';

interface LegacyTypeSpec {
  readonly type: string;
  readonly intro: string;
  readonly suffix: string;
  readonly masks: (args: readonly string[]) => number;
  readonly describe: (mask: number) => readonly [phrase: string, plural: boolean];
}

const anySet = (args: readonly string[], indices: readonly number[]): boolean =>
  indices.some((i) => i < args.length && holdsValue(args[i]));

function joinList(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

const SPECS: readonly LegacyTypeSpec[] = [
  {
    type: 'IFCSCHEDULETIMECONTROL',
    intro: 'IfcScheduleTimeControl record(s) were not converted: the ',
    suffix: ' of their tasks',
    masks: (args) =>
      (anySet(args, [5, 6, 7, 8, 9, 10, 11, 12, 19]) ? 1 : 0) |
      (anySet(args, [13, 14, 15, 16, 17, 20, 21]) ? 2 : 0) |
      (anySet(args, [18]) ? 4 : 0) |
      (anySet(args, [22]) ? 8 : 0),
    describe: (mask) => {
      const parts: string[] = [];
      if (mask & 1) parts.push('dates');
      if (mask & 2) parts.push('durations');
      if (mask & 4) parts.push('criticality');
      if (mask & 8) parts.push('progress');
      const plural = parts.length > 1 || (mask & (1 | 2)) !== 0;
      return [joinList(parts), plural];
    },
  },
  {
    type: 'IFCMOVE',
    intro: 'IfcMove record(s) were written as IfcTask: ',
    suffix: '',
    masks: (args) =>
      (anySet(args, [10]) ? 1 : 0) |
      (anySet(args, [11]) ? 2 : 0) |
      (anySet(args, [12]) ? 4 : 0),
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
    intro: 'IfcOrderAction record(s) were written as IfcTask: ',
    suffix: '',
    masks: (args) => (anySet(args, [10]) ? 1 : 0),
    describe: () => ['their action IDs', true],
  },
  {
    type: 'IFCTIMESERIESSCHEDULE',
    intro: 'IfcTimeSeriesSchedule record(s) were not converted: ',
    suffix: '',
    masks: (args) =>
      (anySet(args, [5]) ? 1 : 0) |
      (anySet(args, [6]) ? 2 : 0) |
      (anySet(args, [7]) ? 4 : 0),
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
    intro: 'IfcProjectOrderRecord record(s) were not converted: ',
    suffix: '',
    masks: (args) =>
      (anySet(args, [6]) ? 1 : 0) |
      (anySet(args, [5]) ? 2 : 0),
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

  /** Record an upgraded IFC2X3 entity if any of its target-less own slots holds a value. */
  record(type: string, args: readonly string[]): void {
    const found = SPEC_BY_TYPE.get(type);
    if (!found) return;
    const mask = found.spec.masks(args);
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

  /** One line per affected legacy type, naming only the attribute groups populated in the source. */
  warnings(): string[] {
    const out: string[] = [];
    for (let i = 0; i < SPECS.length; i++) {
      const count = this.counts[i];
      if (count === 0) continue;
      const spec = SPECS[i];
      const [phrase, plural] = spec.describe(this.masks[i]);
      out.push(`${count} ${spec.intro}${phrase}${spec.suffix} ${plural ? 'are' : 'is'} missing from the exported file.`);
    }
    return out;
  }
}
