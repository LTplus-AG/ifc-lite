/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Project unit resolution for `bim.model.units()` and multi-project quantity reads.
 *
 * Single-project files resolve that project's units directly. Multi-project files
 * never silently apply the first project's units to the whole model: `bim.model.units()`
 * returns a dimension only when every live `IfcProject` agrees on it, and
 * `createOwningProjectResolver` resolves each entity's owning project via the shared
 * `resolveOwningIfcProjectId` walk (with live relationship edits when mutated).
 */

import { edgeSurvives, iterateEffectiveEntities, RelationshipType } from '@ifc-lite/data';
import {
  declaredProjectUnits,
  extractProjectUnits,
  ProjectUnits,
  projectUnitSiScale,
  readCurrentProjectUnits,
  resolveEffectiveRelationshipOverlay,
  resolveOwningIfcProjectId,
  type IfcDataStore,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { ProjectUnitData, ProjectUnitsData } from '../types.js';

type RelatedLookup = NonNullable<Parameters<typeof resolveOwningIfcProjectId>[1]>;

export type DimensionUnitType = 'LENGTHUNIT' | 'AREAUNIT' | 'VOLUMEUNIT' | 'MASSUNIT' | 'TIMEUNIT';

const MAX_PROJECTS = 64;

const UNIT_TYPE_SETS: Readonly<Record<DimensionUnitType, ReadonlySet<string>>> = {
  LENGTHUNIT: new Set(['LENGTHUNIT']),
  AREAUNIT: new Set(['AREAUNIT']),
  VOLUMEUNIT: new Set(['VOLUMEUNIT']),
  MASSUNIT: new Set(['MASSUNIT']),
  TIMEUNIT: new Set(['TIMEUNIT']),
};

const SI_DEFAULT_SYMBOL: Readonly<Record<DimensionUnitType, string>> = {
  LENGTHUNIT: 'm',
  AREAUNIT: 'm²',
  VOLUMEUNIT: 'm³',
  MASSUNIT: 'kg',
  TIMEUNIT: 's',
};

const OWNERSHIP_RECORDS: ReadonlySet<string> = new Set([
  'IFCRELCONTAINEDINSPATIALSTRUCTURE',
  'IFCRELAGGREGATES',
  'IFCRELNESTS',
  'IFCRELVOIDSELEMENT',
  'IFCRELFILLSELEMENT',
  'IFCRELDECLARES',
  'IFCRELDEFINESBYTYPE',
]);

const OWNERSHIP_REL_TYPE: Readonly<Record<string, RelationshipType>> = {
  IFCRELCONTAINEDINSPATIALSTRUCTURE: RelationshipType.ContainsElements,
  IFCRELAGGREGATES: RelationshipType.Aggregates,
  IFCRELNESTS: RelationshipType.Aggregates,
  IFCRELVOIDSELEMENT: RelationshipType.VoidsElement,
  IFCRELFILLSELEMENT: RelationshipType.FillsElement,
  IFCRELDECLARES: RelationshipType.Declares,
  IFCRELDEFINESBYTYPE: RelationshipType.DefinesByType,
};

function allUnresolved(): ProjectUnitsData {
  return {
    length: { unresolved: true },
    area: { unresolved: true },
    volume: { unresolved: true },
  };
}

export function sameResolvedUnit(a: ProjectUnitData, b: ProjectUnitData): boolean {
  if (a.unresolved || b.unresolved) return false;
  return Math.abs(a.siScale - b.siScale) <= 1e-9 * Math.max(a.siScale, b.siScale);
}

/** Live `IfcProject` express IDs, or `null` when inventory exceeds the walk cap. */
export function effectiveProjectIds(
  store: IfcDataStore,
  view?: MutablePropertyView | null,
): number[] | null {
  const ids: number[] = [];
  for (const row of iterateEffectiveEntities(store, view ?? undefined, ['IfcProject'])) {
    ids.push(row.expressId);
    if (ids.length > MAX_PROJECTS) return null;
  }
  return ids;
}

function resolveDimensionFromUnits(
  units: ProjectUnits,
  unitType: DimensionUnitType,
  allowOmittedDefault: boolean,
): ProjectUnitData {
  const siScale = projectUnitSiScale(units, unitType);
  if (!Number.isFinite(siScale) || siScale <= 0) return { unresolved: true };
  const declared = units.resolvedForUnitType(unitType);
  if (declared) return { symbol: declared.symbol, siScale: declared.siScale };
  if (!units.isOmitted(unitType)) return { unresolved: true };
  if (unitType === 'AREAUNIT' || unitType === 'VOLUMEUNIT') {
    const length = units.resolvedForUnitType('LENGTHUNIT');
    if (length) {
      const symbol = length.siScale !== 1 && length.symbol
        ? `${length.symbol}${unitType === 'AREAUNIT' ? '²' : '³'}`
        : SI_DEFAULT_SYMBOL[unitType];
      return { symbol, siScale };
    }
    if (!units.isOmitted('LENGTHUNIT') || !allowOmittedDefault) {
      return { unresolved: true };
    }
    return { symbol: SI_DEFAULT_SYMBOL[unitType], siScale: 1 };
  }
  if (!allowOmittedDefault) return { unresolved: true };
  return { symbol: SI_DEFAULT_SYMBOL[unitType], siScale: 1 };
}

/** Whether `units` explicitly declares or fails to read `unitType` (not merely omitted). */
function hasExplicitOrUnreadableUnit(units: ProjectUnits | null, unitType: DimensionUnitType): boolean {
  if (!units) return true;
  if (units.resolvedForUnitType(unitType) !== undefined) return true;
  return !units.isOmitted(unitType);
}

/** Per-request cached reader for project unit dimensions across 1 or N live projects. */
export class ProjectUnitResolver {
  readonly projects: number[] | null;
  private readonly hasEdits: boolean;
  private readonly stated: ProjectUnits | undefined;
  private readonly sourceUnits = new Map<number | undefined, ProjectUnits | null>();
  private readonly liveUnits = new Map<string, ProjectUnits | null>();
  private readonly anyExplicit = new Map<DimensionUnitType, boolean>();
  private readonly dimCache = new Map<string, ProjectUnitData>();
  private readonly agreedCache = new Map<DimensionUnitType, ProjectUnitData>();

  constructor(
    private readonly store: IfcDataStore,
    private readonly view?: MutablePropertyView | null,
  ) {
    this.projects = effectiveProjectIds(store, view);
    this.hasEdits = Boolean(view?.hasPendingChanges());
    this.stated = store.entityIndex ? declaredProjectUnits(store.entityIndex) : undefined;
  }

  private readSourceProjectUnits(projectId: number | undefined): ProjectUnits | null {
    if (!this.sourceUnits.has(projectId)) {
      if (!this.store.source?.length) {
        this.sourceUnits.set(projectId, null);
      } else {
        try {
          this.sourceUnits.set(projectId, extractProjectUnits(this.store.source, this.store.entityIndex, projectId));
        } catch {
          // swallow-ok: unreadable project units are surfaced as `{ unresolved: true }`
          this.sourceUnits.set(projectId, null);
        }
      }
    }
    return this.sourceUnits.get(projectId) ?? null;
  }

  private readLiveProjectUnits(projectId: number | undefined, unitType: DimensionUnitType): ProjectUnits | null {
    const key = `${projectId ?? ''}|${unitType}`;
    if (!this.liveUnits.has(key)) {
      const current = readCurrentProjectUnits(
        this.store,
        this.view ?? undefined,
        projectId,
        UNIT_TYPE_SETS[unitType],
      );
      this.liveUnits.set(key, current.status === 'available' ? current.value : null);
    }
    return this.liveUnits.get(key) ?? null;
  }

  private readUnits(projectId: number | undefined, unitType: DimensionUnitType): ProjectUnits | null {
    return this.hasEdits
      ? this.readLiveProjectUnits(projectId, unitType)
      : this.readSourceProjectUnits(projectId);
  }

  /**
   * In a multi-project file, a project that omits `UnitsInContext` (or omits a
   * dimension) must not silently default to SI `1` if another project declares
   * a unit for that dimension (or `LENGTHUNIT` for derived area/volume).
   */
  private allowsOmittedDefault(unitType: DimensionUnitType): boolean {
    if (!this.projects || this.projects.length <= 1) return true;
    let explicit = this.anyExplicit.get(unitType);
    if (explicit === undefined) {
      explicit = this.projects.some((id) => {
        if (hasExplicitOrUnreadableUnit(this.readUnits(id, unitType), unitType)) return true;
        if (unitType === 'AREAUNIT' || unitType === 'VOLUMEUNIT') {
          return hasExplicitOrUnreadableUnit(this.readUnits(id, 'LENGTHUNIT'), 'LENGTHUNIT');
        }
        return false;
      });
      this.anyExplicit.set(unitType, explicit);
    }
    return !explicit;
  }

  /** Resolve one dimension for a specific project (or single/implicit project). */
  dimensionForProject(projectId: number | undefined, unitType: DimensionUnitType): ProjectUnitData {
    const key = `${projectId ?? ''}|${unitType}`;
    const cached = this.dimCache.get(key);
    if (cached) return cached;
    const resolved = this.computeDimensionForProject(projectId, unitType);
    this.dimCache.set(key, resolved);
    return resolved;
  }

  private computeDimensionForProject(projectId: number | undefined, unitType: DimensionUnitType): ProjectUnitData {
    if (this.projects === null) return { unresolved: true };
    const multiProject = this.projects.length > 1;
    if (this.stated) {
      if (multiProject && !this.store.source?.length) return { unresolved: true };
      if (this.hasEdits) {
        const current = readCurrentProjectUnits(this.store, this.view ?? undefined, projectId);
        return current.status === 'available' && current.value
          ? resolveDimensionFromUnits(current.value, unitType, !multiProject)
          : { unresolved: true };
      }
      return resolveDimensionFromUnits(this.stated, unitType, !multiProject);
    }
    if (this.store.schemaVersion === 'IFC5') {
      return resolveDimensionFromUnits(ProjectUnits.empty(), unitType, true);
    }
    const allowDefault = this.allowsOmittedDefault(unitType);
    if (!this.hasEdits) {
      const units = this.readSourceProjectUnits(projectId);
      if (!units) return { unresolved: true };
      return resolveDimensionFromUnits(units, unitType, allowDefault);
    }
    const own = this.readLiveProjectUnits(projectId, unitType);
    if (!own) return { unresolved: true };
    if (own.resolvedForUnitType(unitType) !== undefined || (unitType !== 'AREAUNIT' && unitType !== 'VOLUMEUNIT')) {
      return resolveDimensionFromUnits(own, unitType, allowDefault);
    }
    if (!own.isOmitted(unitType)) return { unresolved: true };
    const lengthUnits = this.readLiveProjectUnits(projectId, 'LENGTHUNIT');
    if (!lengthUnits) return { unresolved: true };
    return resolveDimensionFromUnits(lengthUnits, unitType, allowDefault);
  }

  /** Dimension agreed on by every live project (or `{ unresolved: true }` if they disagree). */
  agreedDimension(unitType: DimensionUnitType): ProjectUnitData {
    const cached = this.agreedCache.get(unitType);
    if (cached) return cached;
    const resolved = this.computeAgreedDimension(unitType);
    this.agreedCache.set(unitType, resolved);
    return resolved;
  }

  private computeAgreedDimension(unitType: DimensionUnitType): ProjectUnitData {
    if (this.projects === null) return { unresolved: true };
    if (this.projects.length <= 1) {
      return this.dimensionForProject(this.projects[0], unitType);
    }
    const first = this.dimensionForProject(this.projects[0], unitType);
    if (first.unresolved) return first;
    for (let i = 1; i < this.projects.length; i++) {
      const other = this.dimensionForProject(this.projects[i], unitType);
      if (!sameResolvedUnit(first, other)) return { unresolved: true };
    }
    return first;
  }

  /** Original file's dimension for `projectId` (before session edits), for derived-unit drift checks. */
  originalDimensionForProject(projectId: number | undefined, unitType: DimensionUnitType): ProjectUnitData {
    if (this.stated) return resolveDimensionFromUnits(this.stated, unitType, true);
    if (this.store.schemaVersion === 'IFC5') return resolveDimensionFromUnits(ProjectUnits.empty(), unitType, true);
    const units = this.readSourceProjectUnits(projectId);
    return units ? resolveDimensionFromUnits(units, unitType, true) : { unresolved: true };
  }
}

/** Resolve the model's length, area and volume units (single project, or agreed across all projects). */
export function resolveModelProjectUnits(
  store: IfcDataStore,
  view?: MutablePropertyView | null,
): ProjectUnitsData {
  const resolver = new ProjectUnitResolver(store, view);
  if (resolver.projects === null) return allUnresolved();
  return {
    length: resolver.agreedDimension('LENGTHUNIT'),
    area: resolver.agreedDimension('AREAUNIT'),
    volume: resolver.agreedDimension('VOLUMEUNIT'),
  };
}

function buildLiveOwnershipLookup(store: IfcDataStore, view: MutablePropertyView): RelatedLookup {
  const isDeleted = (id: number) => view.isDeleted(id);
  const readable = store.source?.byteLength ? store : { ...store, getEntity: () => null };
  // @raw-entity-enumeration-ok source class of a mutated record; the live class is checked right next to it
  const sourceType = (id: number): string | undefined => store.entityIndex.byId.get(id)?.type;
  const isOwnershipRecord = (id: number, type?: string): boolean =>
    [type, view.getEntityTypeMutation?.(id)?.newType].some((name) => OWNERSHIP_RECORDS.has(name?.toUpperCase() ?? ''));

  const overlay = resolveEffectiveRelationshipOverlay(readable, {
    createdEntities: () => view.getNewEntities().filter(({ expressId, type }) => isOwnershipRecord(expressId, type)),
    mutatedEntityIds: () => {
      const editedIds = view.getEditedEntityIds?.();
      if (editedIds) return [...editedIds].filter((id) => isOwnershipRecord(id, sourceType(id)));
      // @raw-entity-enumeration-ok fallback when a mock view does not expose edited ids
      return [...OWNERSHIP_RECORDS].flatMap((type) => store.entityIndex.byType.get(type) ?? []);
    },
    namedAttributes: (id) => view.getAttributeMutationsForEntity(id).map(({ name, value }) => [name, value] as const),
    positionalAttributes: (id) => view.getPositionalMutationsForEntity(id) ?? [],
    entityType: (id) => view.getEntityTypeMutation?.(id)?.newType,
    isDeleted,
  });

  const superseded = (id: number) => isDeleted(id) || overlay.supersededSourceIds.has(id);
  const edited = new Map<string, number[]>();
  const add = (key: string, target: number) => {
    const list = edited.get(key);
    if (list) list.push(target);
    else edited.set(key, [target]);
  };
  for (const rel of overlay.relationships) {
    const type = OWNERSHIP_REL_TYPE[rel.relationshipType.toUpperCase()];
    if (type === undefined) continue;
    for (const relating of rel.relating) {
      for (const related of rel.related) {
        if (!isDeleted(relating) && !isDeleted(related)) {
          add(`${relating}|${type}|forward`, related);
          add(`${related}|${type}|inverse`, relating);
        }
      }
    }
  }

  return {
    getRelated(id, type, direction) {
      const saved = store.relationships
        ? store.relationships[direction].getEdges(id, type)
            .filter((edge) => !isDeleted(edge.target) && edgeSurvives(edge, superseded))
            .map((edge) => edge.target)
        : [];
      const current = edited.get(`${id}|${type}|${direction}`) ?? [];
      return current.length === 0 ? saved : saved.concat(current.filter((target) => !isDeleted(target)));
    },
  };
}

/**
 * Resolve each entity's owning `IfcProject` in a multi-project store using the
 * shared `resolveOwningIfcProjectId` walk (with live relationship edits when
 * `view` has pending changes).
 */
export function createOwningProjectResolver(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  projects: readonly number[],
): (entityId: number, baseId: number) => number | undefined {
  let graph: RelatedLookup | undefined;
  let graphBuilt = false;
  const index = {
    // The ownership walk needs only the live IfcProject ids from effectiveProjectIds
    // and the relationship graph. Session-created projects have no STEP byte ranges.
    byId: new Map<number, never>(),
    byType: new Map([['IFCPROJECT', [...projects]]]),
  };
  const ownerCache = new Map<number, number | undefined>();

  const getGraph = (): RelatedLookup | undefined => {
    if (!graphBuilt) {
      graphBuilt = true;
      graph = view?.hasPendingChanges() ? buildLiveOwnershipLookup(store, view) : store.relationships;
    }
    return graph;
  };

  return (entityId: number, baseId: number): number | undefined => {
    if (ownerCache.has(entityId)) return ownerCache.get(entityId);
    const lookup = getGraph();
    let owner = resolveOwningIfcProjectId(index, lookup, entityId);
    // An unplaced copy/alias inherits its source entity's project.
    if (
      owner === undefined
      && entityId !== baseId
      && !lookup?.getRelated(entityId, RelationshipType.ContainsElements, 'inverse').length
      && !lookup?.getRelated(entityId, RelationshipType.Aggregates, 'inverse').length
    ) {
      owner = resolveOwningIfcProjectId(index, lookup, baseId);
    }
    ownerCache.set(entityId, owner);
    return owner;
  };
}
