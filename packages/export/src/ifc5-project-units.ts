/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The unit of the project an entity belongs to, with the edits of the session (#14990). An IFCX export states a unit
 * next to each number, so a unit that is not certain is `null` here and never SI.
 */

import { iterateEffectiveEntities, RelationshipType } from '@ifc-lite/data';
import { extractProjectUnits, projectUnitSiScale, readCurrentProjectUnits, type IfcDataStore, type ProjectUnits, type ResolvedUnit } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { currentRelations } from './ifc5-current-relations.js';

/** `symbol` is missing where the file names no unit of this kind. */
export type ProjectUnit = Omit<ResolvedUnit, 'symbol'> & { symbol?: string };

const TYPE_RECORDS: ReadonlySet<string> = new Set(['IFCRELDEFINESBYTYPE']);
const TYPE_EDGES: ReadonlySet<RelationshipType> = new Set([RelationshipType.DefinesByType]);
const LENGTH_POWER: Readonly<Record<string, number>> = { AREAUNIT: 2, VOLUMEUNIT: 3 };
const UNIT_RECORDS: ReadonlySet<string> = new Set(['IFCUNITASSIGNMENT', 'IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET',
  'IFCCONTEXTDEPENDENTUNIT', 'IFCDERIVEDUNIT', 'IFCDERIVEDUNITELEMENT', 'IFCMEASUREWITHUNIT', 'IFCMONETARYUNIT', 'IFCPROPERTYENUMERATION']);

export class Ifc5ProjectUnits {
  /** Whether the session changed anything that can say a unit. */
  readonly edited: boolean;
  /** Whether it changed the record of a property, which may point at another unit now. */
  readonly propertiesEdited: boolean;
  private readonly projects: readonly number[];
  private readonly declared = new Map<number | undefined, ProjectUnits>();
  private readonly answers = new Map<string, unknown>();
  private occurrencesOf?: Map<number, number[]>;

  /** `parentOf` is the tree of the export, so an element the session moved belongs to the project it is in now. */
  constructor(private readonly store: IfcDataStore, private readonly view: MutablePropertyView | null, private readonly parentOf: ReadonlyMap<number, number>) {
    this.projects = [...iterateEffectiveEntities(store, view ?? undefined, ['IfcProject'])].map(({ expressId }) => expressId);
    const changed = view ? this.changedClasses(view) : [];
    this.edited = view !== null && (changed.some((type) => UNIT_RECORDS.has(type)) || this.projectsEdited(view));
    this.propertiesEdited = changed.some((type) => type.startsWith('IFCPROPERTY') || type === 'IFCCOMPLEXPROPERTY');
  }

  /**
   * The unit of one kind for the numbers of an entity; `null` where it is not known. `conversionOf` says what a unit does
   * to a number: m² may be declared by one project and follow from the metres of another, and is the same unit.
   */
  unitOf(entityId: number, unitType: string, conversionOf: (unit: ProjectUnit) => unknown): ProjectUnit | null {
    return this.ofOwner(entityId, unitType, (project) => this.read(project, unitType), (unit) => unit && conversionOf(unit));
  }

  /** The currency of the project; `undefined` where the file declares none, `null` where it is not known. */
  currencyOf(entityId: number): string | undefined | null {
    return this.ofOwner<string | undefined>(entityId, 'currency', (project) => {
      const units = this.edited ? readCurrentProjectUnits(this.store, this.view ?? undefined, project, new Set(['MONETARYUNIT'])).value : this.unitsOf(project);
      if (!units) return null;
      const currency = units.monetary();
      // An unnamed currency is declared too, and a part of the units that cannot be read may be one.
      return currency ? currency.symbol || null : units.isOmitted('MONETARYUNIT') ? undefined : null;
    });
  }

  /** `meaningOf` is what two projects have to agree on. */
  private ofOwner<T>(entityId: number, kind: string, read: (project: number | undefined) => T | null, meaningOf: (answer: T | null) => unknown = (answer) => answer): T | null {
    const answer = (project: number | undefined): T | null => {
      const key = `${project}|${kind}`;
      if (!this.answers.has(key)) this.answers.set(key, read(project));
      return this.answers.get(key) as T | null;
    };
    if (this.projects.length < 2) return answer(this.projects[0]);
    const owner = this.ownerOf(entityId);
    if (owner !== undefined) return answer(owner);
    // Without a project of its own, only what all projects say the same is certain.
    const [first, ...others] = this.projects.map(answer);
    return others.every((other) => textOf(meaningOf(other)) === textOf(meaningOf(first))) ? first : null;
  }

  private ownerOf(entityId: number): number | undefined {
    const above = (id: number): number | undefined => {
      const seen = new Set<number>();
      for (let at: number | undefined = id; at !== undefined && !seen.has(at); at = this.parentOf.get(at)) {
        if (this.projects.includes(at)) return at;
        seen.add(at);
      }
      return undefined;
    };
    if (this.parentOf.has(entityId)) return above(entityId);
    // A type hangs nowhere itself, but its elements do.
    const owners = new Set((this.occurrences().get(entityId) ?? []).map(above));
    return owners.size === 1 ? [...owners][0] : above(entityId);
  }

  /** The elements of each type, as the session assigns them now. */
  private occurrences(): ReadonlyMap<number, number[]> {
    if (!this.occurrencesOf) {
      this.occurrencesOf = new Map();
      for (const [type, element] of currentRelations(this.store, this.view, TYPE_RECORDS, TYPE_EDGES)) {
        const elements = this.occurrencesOf.get(type);
        if (elements) elements.push(element);
        else this.occurrencesOf.set(type, [element]);
      }
    }
    return this.occurrencesOf;
  }

  private read(project: number | undefined, unitType: string): ProjectUnit | null {
    // Without its source a model knows only the size of its length unit, and `default` or nothing means that none was read.
    if (!this.store.source?.length) {
      return unitType === 'LENGTHUNIT' && this.projects.length < 2 && !this.edited && this.store.lengthUnitSource === 'declared' && this.store.lengthUnitScale !== undefined
        ? { siScale: this.store.lengthUnitScale } : null;
    }
    const units = this.edited
      ? readCurrentProjectUnits(this.store, this.view ?? undefined, project, new Set([unitType, 'LENGTHUNIT'].slice(0, LENGTH_POWER[unitType] ? 2 : 1))).value
      : this.unitsOf(project);
    if (!units) return null;
    const siScale = projectUnitSiScale(units, unitType);
    return Number.isFinite(siScale) ? { ...units.resolvedForUnitType(unitType), siScale } : null;
  }

  private unitsOf(project: number | undefined): ProjectUnits | null {
    if (!this.store.source?.length) return null;
    let units = this.declared.get(project);
    if (!units) this.declared.set(project, units = extractProjectUnits(this.store.source, this.store.entityIndex, project));
    return units;
  }

  /** The classes, before and now, of the records the session changed or deleted. */
  private changedClasses(view: MutablePropertyView): string[] {
    const changed = [...view.getAttributeOverrideEntityIds?.() ?? [], ...view.getTombstones?.() ?? [], ...view.getTypeMutations?.().keys() ?? []];
    return changed.flatMap((id) => {
      // @raw-entity-enumeration-ok the class a changed record had in the source; the one it has now is asked next to it
      const before = this.store.entityIndex.byId.get(id)?.type, now = view.getEntityTypeMutation?.(id)?.newType;
      return [before, now].flatMap((type) => type === undefined ? [] : [type.toUpperCase()]);
    });
  }

  private projectsEdited(view: MutablePropertyView): boolean {
    // @raw-entity-enumeration-ok asks which projects the source has, to notice those the session added or deleted
    const saved = this.store.entityIndex.byType.get('IFCPROJECT') ?? [];
    return saved.length !== this.projects.length || saved.some((id) => !this.projects.includes(id)
      || view.getPositionalMutationsForEntity?.(id)?.has(8)
      || view.getAttributeMutationsForEntity?.(id).some(({ name }) => name === 'UnitsInContext'));
  }
}

/** Written numbers have 15 digits, so a factor of 0.001³ is the same as one of 1e-9. */
const textOf = (meaning: unknown): string | undefined =>
  JSON.stringify(meaning, (_, value: unknown) => typeof value === 'number' ? Number(value.toPrecision(15)) : value);
