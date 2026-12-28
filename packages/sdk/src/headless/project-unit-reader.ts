/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The units one `IfcProject` declares, as its file means them: a later project
 * that declares no length unit has the units of the first project for every kind
 * it leaves out (#14634), the rule of `ProjectUnits.withFileUnits`. One with a
 * length unit, also one that cannot be read, stands for itself.
 */

import {
  extractProjectUnits,
  readCurrentProjectUnits,
  type IfcDataStore,
  type ProjectUnits,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';

export type DimensionUnitType = 'LENGTHUNIT' | 'AREAUNIT' | 'VOLUMEUNIT' | 'MASSUNIT' | 'TIMEUNIT';

const UNIT_TYPE_SETS: Readonly<Record<DimensionUnitType, ReadonlySet<string>>> = {
  LENGTHUNIT: new Set(['LENGTHUNIT']),
  AREAUNIT: new Set(['AREAUNIT']),
  VOLUMEUNIT: new Set(['VOLUMEUNIT']),
  MASSUNIT: new Set(['MASSUNIT']),
  TIMEUNIT: new Set(['TIMEUNIT']),
};

/** Cached reads of project units; `null` where they cannot be read. */
export class ProjectUnitReader {
  private readonly sourceUnits = new Map<number | undefined, ProjectUnits | null>();
  private readonly liveUnits = new Map<string, ProjectUnits | null>();

  /** `projects` are the live `IfcProject` ids in file order, or `null` when there are too many to look at. */
  constructor(
    private readonly store: IfcDataStore,
    private readonly view: MutablePropertyView | null | undefined,
    private readonly projects: readonly number[] | null,
  ) {}

  /** The first project of the file, when `projectId` is a later one. */
  private firstProjectBefore(projectId: number | undefined): number | undefined {
    const first = this.projects?.[0];
    return projectId === undefined || projectId === first ? undefined : first;
  }

  /** The units of a project in the file as it was loaded. */
  source(projectId: number | undefined): ProjectUnits | null {
    if (!this.sourceUnits.has(projectId)) this.sourceUnits.set(projectId, this.readSource(projectId));
    return this.sourceUnits.get(projectId) ?? null;
  }

  private readSource(projectId: number | undefined): ProjectUnits | null {
    if (!this.store.source?.length) return null;
    try {
      const own = extractProjectUnits(this.store.source, this.store.entityIndex, projectId);
      const first = this.firstProjectBefore(projectId);
      const file = first === undefined ? null : this.source(first);
      return file ? own.withFileUnits(file) : own;
    } catch {
      // swallow-ok: unreadable project units are surfaced as `{ unresolved: true }`
      return null;
    }
  }

  /** The unit of one kind of a project, with the edits of the session. */
  live(projectId: number | undefined, unitType: DimensionUnitType): ProjectUnits | null {
    const key = `${projectId ?? ''}|${unitType}`;
    if (!this.liveUnits.has(key)) this.liveUnits.set(key, this.readLive(projectId, unitType));
    return this.liveUnits.get(key) ?? null;
  }

  private readLive(projectId: number | undefined, unitType: DimensionUnitType): ProjectUnits | null {
    const own = this.readCurrent(projectId, unitType);
    const first = this.firstProjectBefore(projectId);
    if (first === undefined || !own?.isOmitted(unitType)) return own;
    // A read of one kind says nothing about the others, so `withFileUnits` cannot decide here. The length is asked
    // for by itself: one that cannot be read is no reason to refuse a kind the project declares.
    const length = unitType === 'LENGTHUNIT' ? own : this.readCurrent(projectId, 'LENGTHUNIT');
    return length?.isOmitted('LENGTHUNIT') ? this.live(first, unitType) : own;
  }

  private readCurrent(projectId: number | undefined, unitType: DimensionUnitType): ProjectUnits | null {
    const current = readCurrentProjectUnits(this.store, this.view ?? undefined, projectId, UNIT_TYPE_SETS[unitType]);
    return current.status === 'available' ? current.value : null;
  }
}
