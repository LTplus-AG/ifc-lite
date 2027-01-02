/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The unit of the project an entity belongs to, with the edits of the session (#14990). An IFCX export states a unit
 * next to each number, so a unit that is not certain is `null` here and never SI.
 */

import { iterateEffectiveEntities, RelationshipType } from '@ifc-lite/data';
import { declaredProjectUnits, extractProjectUnits, projectUnitSiScale, readCurrentProjectUnits, type IfcDataStore, type ProjectUnits, type ResolvedUnit } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { currentRelations } from './ifc5-current-relations.js';

/** `symbol` is missing where the file names no unit of this kind. */
export type ProjectUnit = Omit<ResolvedUnit, 'symbol'> & { symbol?: string };

const TYPE_RECORDS: ReadonlySet<string> = new Set(['IFCRELDEFINESBYTYPE']);
const TYPE_EDGES: ReadonlySet<RelationshipType> = new Set([RelationshipType.DefinesByType]);
const LENGTH_POWER: Readonly<Record<string, number>> = { AREAUNIT: 2, VOLUMEUNIT: 3 };
const UNIT_RECORDS: ReadonlySet<string> = new Set(['IFCUNITASSIGNMENT', 'IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET',
  'IFCCONTEXTDEPENDENTUNIT', 'IFCDERIVEDUNIT', 'IFCDERIVEDUNITELEMENT', 'IFCMEASUREWITHUNIT', 'IFCMONETARYUNIT', 'IFCPROPERTYENUMERATION']);

/** The projects of the model as it was opened. One without records of its own, such as one from a server, has them only as rows of its table. */
export const projectsAsOpened = (store: IfcDataStore): number[] =>
  [...iterateEffectiveEntities(store, undefined, ['IfcProject'])].map(({ expressId }) => expressId);

export class Ifc5ProjectUnits {
  /** Whether the session changed anything that can say a unit. */
  readonly edited: boolean;
  /** Whether it changed which projects there are, or which units one of them names. */
  readonly projectsEdited: boolean;
  /** Whether it changed the record of a property, which may point at another unit now. */
  readonly propertiesEdited: boolean;
  /** The projects there were before any edit. */
  readonly opened: readonly number[];
  private readonly projects: readonly number[];
  private readonly declared = new Map<number | undefined, ProjectUnits>();
  private readonly answers = new Map<string, unknown>();
  private occurrencesOf?: Map<number, number[]>;

  /** `parentOf` is the tree of the export, so an element the session moved belongs to the project it is in now. */
  constructor(private readonly store: IfcDataStore, private readonly view: MutablePropertyView | null, private readonly parentOf: ReadonlyMap<number, number>) {
    this.opened = projectsAsOpened(store);
    this.projects = [...iterateEffectiveEntities(store, view ?? undefined, ['IfcProject'])].map(({ expressId }) => expressId);
    const changed = view ? this.changedClasses(view) : [];
    this.projectsEdited = view !== null && this.editsProjects(view);
    this.edited = this.projectsEdited || changed.some((type) => UNIT_RECORDS.has(type));
    this.propertiesEdited = changed.some((type) => type.startsWith('IFCPROPERTY') || type === 'IFCCOMPLEXPROPERTY');
  }

  /**
   * The unit of one kind for the numbers of an entity; `null` where it is not known. `conversionOf` says what a unit does
   * to a number: m² may be declared by one project and follow from the metres of another, and is the same unit.
   * `asInFile` reads the unit without its edits, for one that no edit touched. The project is the one of the session.
   */
  unitOf(entityId: number, unitType: string, conversionOf: (unit: ProjectUnit) => unknown, asInFile = false): ProjectUnit | null {
    return this.ofOwner(entityId, (project) => this.readOnce(project, unitType, asInFile), (unit) => unit && conversionOf(unit));
  }

  /** The unit of a project itself, `undefined` for a model without one; `null` too where the session has it no more. */
  unitOfProject(project: number | undefined, unitType: string, asInFile = false): ProjectUnit | null {
    const isThere = project === undefined ? this.projects.length === 0 : this.projects.includes(project);
    return isThere || asInFile ? this.readOnce(project, unitType, asInFile) : null;
  }

  private readOnce(project: number | undefined, unitType: string, asInFile: boolean): ProjectUnit | null {
    return this.once(`${project}|${unitType}|${asInFile}`, () => this.read(project, unitType, this.edited && !asInFile));
  }

  private once<T>(key: string, read: () => T): T {
    if (!this.answers.has(key)) this.answers.set(key, read());
    return this.answers.get(key) as T;
  }

  /** The currency of the project; `undefined` where the file declares none, `null` where it is not known. */
  currencyOf(entityId: number): string | undefined | null {
    // Units that were stated for a model without its source say nothing about a currency.
    if (!this.store.source?.length) return null;
    return this.ofOwner<string | undefined>(entityId, (project) => this.once(`${project}|currency`, () => {
      const units = this.edited ? readCurrentProjectUnits(this.store, this.view ?? undefined, project, new Set(['MONETARYUNIT'])).value : this.unitsOf(project);
      if (!units) return null;
      const currency = units.monetary();
      // An unnamed currency is declared too, and a part of the units that cannot be read may be one.
      return currency ? currency.symbol || null : units.isOmitted('MONETARYUNIT') ? undefined : null;
    }));
  }

  /** `meaningOf` is what two projects have to agree on. */
  private ofOwner<T>(entityId: number, answer: (project: number | undefined) => T | null, meaningOf: (answer: T | null) => unknown = (given) => given): T | null {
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

  /**
   * A later project that leaves out its length unit does not say that its numbers are metres. The kinds it leaves out
   * are those of the first project, as in the geometry (#15690) and in IDS checks (#14634). One that is deleted since
   * then leaves them unknown.
   */
  private get fileProject(): number | undefined {
    return this.opened[0] ?? this.projects[0];
  }

  private read(project: number | undefined, unitType: string, edited: boolean): ProjectUnit | null {
    const { store, view } = this;
    // Without its source a model knows only the size of its length unit, and `default` or nothing means that none was read.
    if (!this.statesUnits(edited)) {
      return unitType === 'LENGTHUNIT' && this.projects.length < 2 && !edited && store.lengthUnitSource === 'declared' && store.lengthUnitScale !== undefined
        ? { siScale: store.lengthUnitScale } : null;
    }
    const current = (...types: string[]): ProjectUnits | null => readCurrentProjectUnits(store, view ?? undefined, project, new Set(types)).value;
    let units = edited ? current(unitType) : this.unitsOf(project);
    // The length unit stands in only where the file leaves this one out. It may be unreadable, which is no reason to
    // refuse areas that have a unit of their own.
    if (edited && LENGTH_POWER[unitType] && units?.isOmitted(unitType)) units = current(unitType, 'LENGTHUNIT');
    if (!units) return null;
    if (project !== this.fileProject && units.isOmitted(unitType) && (edited ? current('LENGTHUNIT') : units)?.isOmitted('LENGTHUNIT')) {
      return this.readOnce(this.fileProject, unitType, !edited);
    }
    const siScale = projectUnitSiScale(units, unitType);
    return Number.isFinite(siScale) ? { ...units.resolvedForUnitType(unitType), siScale } : null;
  }

  /**
   * Whether there are records of units to read. Without them, only units that were stated for the model count, as a shared
   * one has them. They say nothing about an edit, nor about which of several projects they are of.
   */
  private statesUnits(edited: boolean): boolean {
    return Boolean(this.store.source?.length)
      || (this.projects.length < 2 && !edited && declaredProjectUnits(this.store.entityIndex) !== undefined);
  }

  private unitsOf(project: number | undefined): ProjectUnits | null {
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

  private editsProjects(view: MutablePropertyView): boolean {
    return this.opened.length !== this.projects.length || this.opened.some((id) => !this.projects.includes(id)
      || view.getPositionalMutationsForEntity?.(id)?.has(8)
      || view.getAttributeMutationsForEntity?.(id).some(({ name }) => name === 'UnitsInContext'));
  }
}

/** Written numbers have 15 digits, so a factor of 0.001³ is the same as one of 1e-9. */
const textOf = (meaning: unknown): string | undefined =>
  JSON.stringify(meaning, (_, value: unknown) => typeof value === 'number' ? Number(value.toPrecision(15)) : value);
