/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The PredefinedType of a published layer (#15380).
 *
 * A change set can choose a value before it changes the class. The value is
 * therefore only collected during the fold, and checked once against the class
 * the element has at the end, as the STEP, IFCX and IFC5 writers do.
 */

import { resolvePredefinedTypeChoice } from './predefined-type-domain.js';
import { resolveAttributeNames, type ModelSchema } from './schema-attribute-names.js';
import type { Mutation, PropertyValue } from './types.js';

/** What the fold needs to know about the base. */
export interface PredefinedSource {
  ifcTypeOf?(expressId: number): string | undefined;
  /** Source choice before this change set. */
  predefinedTypeOf?(expressId: number): string | undefined;
  /** Earlier session layers outside the base stack (#15380). null means cleared, undefined means untouched. */
  publishedPredefinedTypeOf?(expressId: number): string | null | undefined;
  /** Base text (null if absent) to restore when this session supersedes a published class label. */
  classLabelFallbackOf?(expressId: number, label: 'ObjectType' | 'ElementType'): string | null | undefined;
  /** Model schema for validation and positional slots (default IFC4). */
  schemaVersion?: ModelSchema;
}

interface Choice {
  value: string | null;
  kind: 'class' | 'named' | 'positional';
  mutation: Mutation;
}

interface EntityChoice {
  expressId: number;
  /** The class after the mutations folded so far. */
  className: string | undefined;
  retyped: boolean;
  choice?: Choice;
}

type CoreValues = Record<string, PropertyValue | null>;

export class PredefinedTypeFold {
  private readonly entities = new Map<string, EntityChoice>();

  constructor(private readonly source: PredefinedSource) {}

  private entity(entity: string, expressId: number): EntityChoice {
    let state = this.entities.get(entity);
    if (!state) {
      state = { expressId, className: this.source.ifcTypeOf?.(expressId), retyped: false };
      this.entities.set(entity, state);
    }
    return state;
  }

  /** A named or bound positional edit of the attribute itself. */
  choose(entity: string, mutation: Mutation, kind: 'named' | 'positional'): void {
    const raw = mutation.newValue;
    this.entity(entity, mutation.entityId).choice = {
      value: raw === null || raw === undefined ? null : typeof raw === 'string' ? raw : String(raw), kind, mutation,
    };
  }

  /** A class change, with or without a choice of its own. */
  retype(entity: string, mutation: Mutation, className: string): void {
    const state = this.entity(entity, mutation.entityId);
    if (mutation.predefinedType) {
      state.choice = { value: mutation.predefinedType, kind: 'class', mutation };
    } else if (state.choice?.kind === 'class' && state.className?.toUpperCase() !== className.toUpperCase()) {
      // Carried to another class, it must be a value of that class. Free text is only for the class it was chosen with.
      state.choice = { ...state.choice, kind: 'named' };
    }
    state.className = className;
    state.retyped = true;
  }

  /** The element was created, with the class the source reports for it. */
  create(entity: string, expressId: number, className: string | undefined): void {
    if (className) this.entity(entity, expressId).className = className;
  }

  /** Whether slot `index` is the PredefinedType of the class the element has now. */
  isPredefinedSlot(entity: string, expressId: number, index: number): boolean {
    const type = this.entities.get(entity)?.className ?? this.source.ifcTypeOf?.(expressId);
    return type !== undefined && resolveAttributeNames(type, this.source.schemaVersion)?.[index] === 'PredefinedType';
  }

  /**
   * Write each last choice that the final class can hold. `coreOf` gives the
   * root attributes the change set edits. A choice that does not fit is
   * reported through `skipped`, and clears any source or earlier published
   * value that does not fit either while preserving a valid source fallback.
   */
  finish(coreOf: (entity: string) => Readonly<CoreValues> | null | undefined, set: (entity: string, member: string, value: PropertyValue | null) => void, skipped: Mutation[]): void {
    const { schemaVersion } = this.source;
    for (const [entity, { expressId, className = '', retyped, choice }] of this.entities) {
      if (!choice && !retyped) continue;
      const found = choice && resolvePredefinedTypeChoice(className, choice.value, choice.kind, schemaVersion);
      // Opinions compose per key. A new enum alone cannot retract an earlier free-text label.
      for (const label of ['ObjectType', 'ElementType'] as const) {
        const value = found?.objectTypeAttribute === label ? found.objectType : this.source.classLabelFallbackOf?.(expressId, label);
        if (value !== undefined && !this.editsLabel(coreOf(entity), className, label)) set(entity, label, value);
      }
      if (found && !found.warning) {
        set(entity, 'PredefinedType', found.predefinedType ?? null);
        continue;
      }
      if (choice) skipped.push(choice.mutation);
      const base = this.source.predefinedTypeOf?.(expressId);
      const baseValue = base ? resolvePredefinedTypeChoice(className, base, 'source', schemaVersion).predefinedType : undefined;
      const published = this.source.publishedPredefinedTypeOf?.(expressId);
      // A rejected last choice supersedes even a *legal* earlier choice. A bare
      // class change alone can carry a compatible value forward.
      const superseded = published !== undefined && published !== (baseValue ?? null)
        && (choice !== undefined || (
          published !== null && resolvePredefinedTypeChoice(className, published, 'source', schemaVersion).predefinedType === null
        ));
      if ((retyped && baseValue === null) || superseded) {
        set(entity, 'PredefinedType', baseValue ?? null);
      }
    }
  }

  /** An edit of the label itself wins over the free text of a class choice in any order, as in STEP. */
  private editsLabel(core: Readonly<CoreValues> | null | undefined, className: string, label: string): boolean {
    if (!core) return false;
    const slot = resolveAttributeNames(className, this.source.schemaVersion)?.indexOf(label) ?? -1;
    return Object.hasOwn(core, label) || (slot >= 0 && Object.hasOwn(core, `@${slot}`));
  }
}
