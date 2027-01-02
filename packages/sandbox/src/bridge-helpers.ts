/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared helper functions used across bridge namespace modules.
 */

import type { EntityRef, EntityData } from '@ifc-lite/sdk';

/**
 * Expose entity data under both spellings, symmetrically: `e.Name` and
 * `e.name` are always present and always carry the same value.
 *
 * **PascalCase is the canonical spelling** — it is the EXPRESS attribute name
 * for `GlobalId`, `Name`, `Description` and `ObjectType`, it is what the
 * built-in templates and the assistant's system prompt write, and it is what
 * new scripts should use. (`ref` and `type`/`Type` have no EXPRESS counterpart
 * at all: `Type` is the entity's class name, not an attribute. The
 * `IfcTypeObject` is reached with `bim.query.typeProperties`.)
 *
 * The camelCase half is kept, not deprecated (#2422). Sandbox scripts are
 * user-authored and have no version channel, and the script editor is
 * CodeMirror with syntax highlighting only — no TypeScript service — so a
 * `@deprecated` tag would reach nobody while a removal would break saved
 * scripts silently at runtime. Symmetry is pinned by `bridge-helpers.test.ts`;
 * dropping a spelling here also makes `bim-globals.d.ts` wrong.
 */
export function withAliases(entity: EntityData): Record<string, unknown> {
  return {
    ref: entity.ref,
    globalId: entity.globalId, GlobalId: entity.globalId,
    name: entity.name, Name: entity.name,
    type: entity.type, Type: entity.type,
    description: entity.description, Description: entity.description,
    objectType: entity.objectType, ObjectType: entity.objectType,
  };
}

/**
 * An express id is a STEP entity's 1-based instance number: always a finite
 * positive integer. `typeof x === 'number'` alone is not a shape check — it
 * is also true of NaN, +/-Infinity, negative numbers and fractions, none of
 * which name a real entity. bridge-store.ts's `requireStoreyId` already
 * holds storey ids to `Number.isInteger(id) && id > 0`; this mirrors that.
 */
function isValidExpressId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id) && id > 0;
}

function isEntityRef(value: unknown): value is EntityRef {
  return (
    typeof value === 'object' &&
    value !== null &&
    'modelId' in value &&
    'expressId' in value &&
    typeof value.modelId === 'string' &&
    isValidExpressId(value.expressId)
  );
}

/**
 * Extract an EntityRef from a dumped entity object.
 * Accepts both { ref: { modelId, expressId } } and { modelId, expressId }.
 */
export function toRef(raw: unknown): EntityRef | null {
  if (typeof raw !== 'object' || raw === null) return null;
  if ('ref' in raw && isEntityRef(raw.ref)) {
    return raw.ref;
  }
  if (isEntityRef(raw)) {
    return raw;
  }
  return null;
}

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

export function mapNamedProperties(
  properties: Array<{
    name: string;
    value: unknown;
    type: string | number;
    explicitUnit?: string;
    explicitUnitSiScale?: number;
    explicitUnitUnresolved?: true;
  }>,
): Array<{
  name: string;
  Name: string;
  value: unknown;
  Value: unknown;
  NominalValue: unknown;
  type: string | number;
  Type: string | number;
  explicitUnit?: string;
  explicitUnitSiScale?: number;
  explicitUnitUnresolved?: true;
}> {
  return properties.map((property) => {
    const missing = Reflect.get(property, MISSING_MEASUREMENT_SYMBOL) === true;
    const value = missing ? null : property.value;
    const mapped = {
      name: property.name, Name: property.name,
      value, Value: value,
      NominalValue: value,
      type: property.type, Type: property.type,
      ...(property.explicitUnit !== undefined && { explicitUnit: property.explicitUnit }),
      ...(property.explicitUnitSiScale !== undefined && { explicitUnitSiScale: property.explicitUnitSiScale }),
      ...(property.explicitUnitUnresolved && { explicitUnitUnresolved: property.explicitUnitUnresolved }),
    };
    if (missing) {
      Object.defineProperty(mapped, MISSING_MEASUREMENT_SYMBOL, {
        value: true,
        enumerable: false,
        configurable: true,
      });
    }
    return mapped;
  });
}
