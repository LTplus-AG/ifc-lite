/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared quantity-to-`QuantityData` unit resolution for both headless SDK and viewer.
 *
 * Resolves:
 * 1. In-session unit-edit uncertainty on derived/refreshed base quantities (cached
 *    against the file's original units in `base-quantities-units.ts`).
 * 2. Named units (`q.unit`) on IFCX and STEP stores, both with and without a
 *    mutation view (and without requiring an `IfcProject` for IFCX).
 * 3. Per-entity owning-project units in multi-project STEP files, leaving
 *    quantities with uncertain units marked `explicitUnitUnresolved: true`.
 */

import { iterateEffectiveEntities, QuantityType, type Quantity } from '@ifc-lite/data';
import {
  OccurrenceQuantityReadError,
  quantityUnitNeed,
  readFileUnits,
  standardUnit,
  unitChoices,
  type IfcDataStore,
  type UnitChoices,
} from '@ifc-lite/parser';
import type { MutablePropertyView, QuantityBaseRevision } from '@ifc-lite/mutations';
import type { ProjectUnitsData, QuantityData } from '../types.js';
import {
  createOwningProjectResolver,
  ProjectUnitResolver,
  sameResolvedUnit,
  type DimensionUnitType,
} from './project-units-data.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

const QUANTITY_IFC_TYPE: Readonly<Record<number, string>> = {
  [QuantityType.Length]: 'IFCQUANTITYLENGTH',
  [QuantityType.Area]: 'IFCQUANTITYAREA',
  [QuantityType.Volume]: 'IFCQUANTITYVOLUME',
  [QuantityType.Count]: 'IFCQUANTITYCOUNT',
  [QuantityType.Weight]: 'IFCQUANTITYWEIGHT',
  [QuantityType.Time]: 'IFCQUANTITYTIME',
  [QuantityType.Number]: 'IFCQUANTITYNUMBER',
};

const DIMENSION_UNIT_TYPE: Readonly<Record<number, DimensionUnitType | undefined>> = {
  [QuantityType.Length]: 'LENGTHUNIT',
  [QuantityType.Area]: 'AREAUNIT',
  [QuantityType.Volume]: 'VOLUMEUNIT',
  [QuantityType.Weight]: 'MASSUNIT',
  [QuantityType.Time]: 'TIMEUNIT',
};

export type StoreQuantityMapper = (q: Quantity, entityId: number, setName: string) => QuantityData;
export type EntityUnitsResolver = (entityId: number) => ProjectUnitsData;

interface CachedMapper {
  source: IfcDataStore['source'];
  revision: number | undefined;
  mapper: StoreQuantityMapper;
  entityUnits: EntityUnitsResolver;
}

const mapperCaches = new WeakMap<IfcDataStore, WeakMap<object, CachedMapper>>();

function getCachedResolvers(
  store: IfcDataStore,
  view?: MutablePropertyView | null,
): { mapper: StoreQuantityMapper; entityUnits: EntityUnitsResolver } {
  const revision = view?.getMutationRevision?.();
  if (!view || revision !== undefined) {
    let byView = mapperCaches.get(store);
    if (!byView) {
      byView = new WeakMap();
      mapperCaches.set(store, byView);
    }
    const key: object = view ?? store;
    const cached = byView.get(key);
    if (cached && cached.revision === revision && cached.source === store.source) {
      return cached;
    }
    const built = buildStoreUnitResolvers(store, view);
    byView.set(key, { source: store.source, revision, ...built });
    return built;
  }
  return buildStoreUnitResolvers(store, view);
}

/**
 * Map a store or overlay `Quantity` into `QuantityData`, resolving `q.unit`,
 * multi-project owning-project units, and derived-quantity unit-edit uncertainty.
 */
export function createStoreQuantityMapper(
  store: IfcDataStore,
  view?: MutablePropertyView | null,
): StoreQuantityMapper {
  return getCachedResolvers(store, view).mapper;
}

/**
 * Resolve length, area and volume units for a specific entity (via its owning
 * `IfcProject` in multi-project STEP files, failing closed when unowned and
 * projects disagree).
 */
export function createEntityUnitsResolver(
  store: IfcDataStore,
  view?: MutablePropertyView | null,
): EntityUnitsResolver {
  return getCachedResolvers(store, view).entityUnits;
}

function buildStoreUnitResolvers(
  store: IfcDataStore,
  view?: MutablePropertyView | null,
): { mapper: StoreQuantityMapper; entityUnits: EntityUnitsResolver } {
  const hasEdits = Boolean(view?.hasPendingChanges());
  const isIfc5 = store.schemaVersion === 'IFC5';

  let resolver: ProjectUnitResolver | undefined;
  let ownerResolver: ((entityId: number, baseId: number) => number | undefined) | undefined;
  let choices: UnitChoices | undefined;
  let revisionsByEntity: Map<number, QuantityBaseRevision[]> | null | undefined;
  const derivedUncertainCache = new Map<QuantityType, boolean>();

  const getResolver = (): ProjectUnitResolver => (resolver ??= new ProjectUnitResolver(store, view));

  const getOrigProjectId = (): number | undefined => {
    // @raw-entity-enumeration-ok original file's first IfcProject, which base-quantities-units.ts measured against
    return store.entityIndex?.byType.get('IFCPROJECT')?.[0];
  };

  const getOwner = (entityId: number, baseId: number): number | undefined => {
    const r = getResolver();
    if (!r.projects || r.projects.length <= 1) return r.projects?.[0];
    ownerResolver ??= createOwningProjectResolver(store, view, r.projects);
    return ownerResolver(entityId, baseId);
  };

  const getChoices = (): UnitChoices => {
    if (choices) return choices;
    let projectIds: number[] | undefined;
    choices = unitChoices({
      store,
      view: view ?? undefined,
      projectIds: () => {
        projectIds ??= Array.from(
          iterateEffectiveEntities(store, view ?? undefined, ['IfcProject']),
          (row) => row.expressId,
        );
        return projectIds;
      },
      idsOf: (types) => types.flatMap((type) =>
        Array.from(iterateEffectiveEntities(store, view ?? undefined, [type]), (row) => row.expressId),
      ),
      isDeleted: (id) => view?.isDeleted(id) ?? false,
      canName: (id) => !(view?.isDeleted(id) ?? false),
    });
    return choices;
  };

  const getRevisions = (): Map<number, QuantityBaseRevision[]> | null => {
    if (revisionsByEntity !== undefined) return revisionsByEntity;
    if (!view || typeof view.getQuantityBaseRevisions !== 'function') {
      revisionsByEntity = new Map();
      return revisionsByEntity;
    }
    const map = new Map<number, QuantityBaseRevision[]>();
    try {
      for (const rev of view.getQuantityBaseRevisions()) {
        const list = map.get(rev.entityId);
        if (list) list.push(rev);
        else map.set(rev.entityId, [rev]);
      }
      revisionsByEntity = map;
    } catch (error) {
      if (!(error instanceof OccurrenceQuantityReadError)) throw error;
      revisionsByEntity = null;
    }
    return revisionsByEntity;
  };

  const isDerivedQuantity = (entityId: number, setName: string, quantityName: string): boolean => {
    if (!view || !hasEdits) return false;
    if (typeof view.getQuantityMutation === 'function' && view.getQuantityMutation(entityId, setName, quantityName)) {
      return false;
    }
    const baseId = view.resolveBaseEntityId?.(entityId) ?? entityId;
    if (view.getNewEntity?.(baseId)) return true;
    const revisions = getRevisions();
    if (revisions === null) return true;
    const list = revisions.get(entityId);
    if (!list) return false;
    return list.some((rev) => rev.setName === setName && (!rev.measured || rev.measured.includes(quantityName)));
  };

  const isDerivedUnitUncertain = (qType: QuantityType): boolean => {
    const cached = derivedUncertainCache.get(qType);
    if (cached !== undefined) return cached;
    const r = getResolver();
    const origProjectId = getOrigProjectId();
    let uncertain = false;
    if (r.projects === null) {
      uncertain = true;
    } else if (origProjectId !== undefined && !r.projects.includes(origProjectId)) {
      uncertain = true;
    } else if (qType === QuantityType.Length) {
      // toQuantitySet writes lengths in the same native units as the placement.
      // Both follow a change to the project's length unit.
      uncertain = r.dimensionForProject(origProjectId, 'LENGTHUNIT').unresolved === true;
    } else if (qType === QuantityType.Area || qType === QuantityType.Volume) {
      // Areas and volumes use the original length and measure scales.
      const dim = DIMENSION_UNIT_TYPE[qType]!;
      const origLength = r.originalDimensionForProject(origProjectId, 'LENGTHUNIT');
      const liveLength = r.dimensionForProject(origProjectId, 'LENGTHUNIT');
      const origDim = r.originalDimensionForProject(origProjectId, dim);
      const liveDim = r.dimensionForProject(origProjectId, dim);
      uncertain = !sameResolvedUnit(origLength, liveLength) || !sameResolvedUnit(origDim, liveDim);
    }
    derivedUncertainCache.set(qType, uncertain);
    return uncertain;
  };

  const entityUnits: EntityUnitsResolver = (entityId: number): ProjectUnitsData => {
    const r = getResolver();
    if (r.projects === null || r.projects.length <= 1) {
      return {
        length: r.agreedDimension('LENGTHUNIT'),
        area: r.agreedDimension('AREAUNIT'),
        volume: r.agreedDimension('VOLUMEUNIT'),
      };
    }
    const baseId = view?.resolveBaseEntityId?.(entityId) ?? entityId;
    const ownerId = getOwner(entityId, baseId);
    if (ownerId !== undefined) {
      return {
        length: r.dimensionForProject(ownerId, 'LENGTHUNIT'),
        area: r.dimensionForProject(ownerId, 'AREAUNIT'),
        volume: r.dimensionForProject(ownerId, 'VOLUMEUNIT'),
      };
    }
    return {
      length: r.agreedDimension('LENGTHUNIT'),
      area: r.agreedDimension('AREAUNIT'),
      volume: r.agreedDimension('VOLUMEUNIT'),
    };
  };

  const mapQuantity: StoreQuantityMapper = (q: Quantity, entityId: number, setName: string): QuantityData => {
    const base: QuantityData = { name: q.name, type: q.type, value: q.value };

    // 1. Already resolved explicit unit (or explicit refusal) from the parser.
    if (q.explicitUnitUnresolved) {
      return { ...base, explicitUnitUnresolved: true };
    }
    if (q.explicitUnit !== undefined || q.explicitUnitSiScale !== undefined) {
      if (q.explicitUnitSiScale !== undefined && (!Number.isFinite(q.explicitUnitSiScale) || q.explicitUnitSiScale <= 0)) {
        return { ...base, explicitUnitUnresolved: true };
      }
      return {
        ...base,
        ...(q.explicitUnit !== undefined && { explicitUnit: q.explicitUnit }),
        ...(q.explicitUnitSiScale !== undefined && { explicitUnitSiScale: q.explicitUnitSiScale }),
      };
    }

    // 2. Named unit on IFCX quantities (`QuantityTable.unitId`) or session quantity edits (`q.unit`).
    if (q.unit !== undefined) {
      const text = q.unit.trim();
      if (text !== '') {
        if (isIfc5) {
          const unitType = DIMENSION_UNIT_TYPE[q.type];
          if (!unitType) return { ...base, explicitUnitUnresolved: true };
          const std = standardUnit(text, unitType);
          if (std && Number.isFinite(std.siScale) && std.siScale > 0) {
            return { ...base, explicitUnit: std.symbol, explicitUnitSiScale: std.siScale };
          }
          return { ...base, explicitUnitUnresolved: true };
        }
        const ifcType = QUANTITY_IFC_TYPE[q.type];
        if (!ifcType) return { ...base, explicitUnitUnresolved: true };
        const choice = getChoices().choose(text, quantityUnitNeed(ifcType, store.schemaVersion));
        if (choice.kind === 'standard') {
          return { ...base, explicitUnit: choice.unit.symbol, explicitUnitSiScale: choice.unit.siScale };
        }
        if (choice.kind === 'record') {
          const resolved = readFileUnits(store, [choice.id], view ?? undefined)[0];
          if (resolved && Number.isFinite(resolved.siScale) && resolved.siScale > 0 && resolved.siOffset === undefined) {
            return { ...base, explicitUnit: resolved.symbol, explicitUnitSiScale: resolved.siScale };
          }
          return { ...base, explicitUnitUnresolved: true };
        }
        if (choice.kind !== 'project') {
          return { ...base, explicitUnitUnresolved: true };
        }
      }
    }

    const isMassOrTime = q.type === QuantityType.Weight || q.type === QuantityType.Time;

    if (isIfc5) {
      if (!isMassOrTime) return base;
      const unitType = DIMENSION_UNIT_TYPE[q.type]!;
      const unit = getResolver().agreedDimension(unitType);
      return unit.unresolved
        ? { ...base, explicitUnitUnresolved: true }
        : { ...base, explicitUnit: unit.symbol, explicitUnitSiScale: unit.siScale };
    }

    // 3. Derived/refreshed base quantities become uncertain when project units are edited in-session.
    const derived = (q.type === QuantityType.Length || q.type === QuantityType.Area || q.type === QuantityType.Volume)
      && isDerivedQuantity(entityId, setName, q.name);
    if (derived && isDerivedUnitUncertain(q.type)) {
      return { ...base, explicitUnitUnresolved: true };
    }

    // 4. Resolve project-level units for multi-project STEP stores (all dimensions)
    //    and for mass/time quantities on single-project stores too (since
    //    `bim.model.units()` exposes only length/area/volume).
    const r = getResolver();
    const unitType = DIMENSION_UNIT_TYPE[q.type];
    if (!unitType) return base;
    if (!isMassOrTime && r.projects !== null && r.projects.length <= 1) return base;
    if (r.projects === null) return { ...base, explicitUnitUnresolved: true };

    if (r.projects.length <= 1) {
      const unit = r.dimensionForProject(r.projects[0], unitType);
      return unit.unresolved
        ? { ...base, explicitUnitUnresolved: true }
        : { ...base, explicitUnit: unit.symbol, explicitUnitSiScale: unit.siScale };
    }

    if (derived) {
      const origProjectId = getOrigProjectId();
      if (origProjectId === undefined || !r.projects.includes(origProjectId)) {
        return { ...base, explicitUnitUnresolved: true };
      }
      const unit = r.dimensionForProject(origProjectId, unitType);
      return unit.unresolved
        ? { ...base, explicitUnitUnresolved: true }
        : { ...base, explicitUnit: unit.symbol, explicitUnitSiScale: unit.siScale };
    }

    const baseId = view?.resolveBaseEntityId?.(entityId) ?? entityId;
    const ownerId = getOwner(entityId, baseId);
    const unit = ownerId !== undefined
      ? r.dimensionForProject(ownerId, unitType)
      : r.agreedDimension(unitType);
    return unit.unresolved
      ? { ...base, explicitUnitUnresolved: true }
      : { ...base, explicitUnit: unit.symbol, explicitUnitSiScale: unit.siScale };
  };

  const mapper: StoreQuantityMapper = (q: Quantity, entityId: number, setName: string): QuantityData => {
    const mapped = mapQuantity(q, entityId, setName);
    if (Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) === true) {
      Object.defineProperty(mapped, MISSING_MEASUREMENT_SYMBOL, {
        value: true,
        enumerable: false,
        configurable: true,
      });
    }
    return mapped;
  };

  return { mapper, entityUnits };
}
