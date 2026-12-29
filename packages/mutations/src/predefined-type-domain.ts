// SPDX-License-Identifier: MPL-2.0
/**
 * Shared PredefinedType normalization and schema-domain validation across
 * STEP, IFCX, IFC5, and published layer writers (#15380).
 */
import {
  getEntitiesIfc2x3,
  getEntitiesIfc4Express,
  getEntitiesIfc4x3,
  type IfcEntityInfo,
} from '@ifc-lite/data';
import type { ModelSchema } from './schema-attribute-names.js';

export type PredefinedTypeSourceKind = 'class' | 'named' | 'positional' | 'source';

export interface PredefinedTypeResolution {
  /** Normalized enum symbol (`'ROOF'`, `'USERDEFINED'`), `null` when cleared/rejected, or `undefined` when untouched. */
  predefinedType: string | null | undefined;
  /** Free-text literal carried onto `ObjectType` / `ElementType` when a class choice falls back to `USERDEFINED`. */
  objectType?: string;
  /** Target attribute holding the `USERDEFINED` free-text fallback. */
  objectTypeAttribute?: 'ObjectType' | 'ElementType';
  /** Diagnostic when an explicit choice cannot be represented by `targetClass` in `schema`. */
  warning?: string;
  /** False when `targetClass` is known in `schema` and declares no `PredefinedType` attribute. */
  hasSlot: boolean;
}

interface DomainInfo {
  readonly name: string;
  readonly attributes: readonly string[];
  readonly predefinedTypes: readonly string[];
}

type SchemaTableKey = 'IFC2X3' | 'IFC4' | 'IFC4X3';
let domainMaps: Record<SchemaTableKey, Map<string, DomainInfo>> | undefined;

function buildMap(entities: readonly IfcEntityInfo[]): Map<string, DomainInfo> {
  const map = new Map<string, DomainInfo>();
  for (const entity of entities) {
    map.set(entity.name.toUpperCase(), {
      name: entity.name,
      attributes: entity.attributes,
      predefinedTypes: entity.predefinedTypes,
    });
  }
  return map;
}

function getDomainMaps(): Record<SchemaTableKey, Map<string, DomainInfo>> {
  if (domainMaps === undefined) {
    domainMaps = {
      IFC2X3: buildMap(getEntitiesIfc2x3()),
      IFC4: buildMap(getEntitiesIfc4Express()),
      IFC4X3: buildMap(getEntitiesIfc4x3()),
    };
  }
  return domainMaps;
}

function tableKeyFor(schema: ModelSchema | undefined): SchemaTableKey {
  if (schema === 'IFC2X3') return 'IFC2X3';
  if (schema === 'IFC4X3' || schema === 'IFC5') return 'IFC4X3';
  return 'IFC4';
}

function lookupDomain(schema: ModelSchema | undefined, targetClass: string): DomainInfo | null {
  const upper = targetClass.trim().toUpperCase();
  if (!upper) return null;
  const maps = getDomainMaps();
  return maps[tableKeyFor(schema)].get(upper) ?? maps.IFC4.get(upper) ?? null;
}

/** Normalize a PredefinedType token to a bare uppercase enum symbol, or `null` when empty/unset (`$`, `*`). */
function normalizeSymbol(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed === '$' || trimmed === '*') return null;
  const unwrapped = trimmed.length >= 2 && trimmed.startsWith('.') && trimmed.endsWith('.')
    ? trimmed.slice(1, -1).trim()
    : trimmed;
  if (!unwrapped || unwrapped === '$' || unwrapped === '*') return null;
  return unwrapped.toUpperCase();
}

/**
 * Validate and normalize a `PredefinedType` value for `targetClass` in `schema`.
 *
 * - `'class'` (explicit choice on `setEntityType`): unknown enum values map to
 *   `USERDEFINED` + `ObjectType`/`ElementType` (matching IfcOpenShell `reassign_class`),
 *   while a target class with no `PredefinedType` slot warns and drops the choice.
 * - `'named'` / `'positional'` (named edit, positional edit, or choice carried across
 *   a class-only retype): unknown enum values or missing slots warn and drop.
 * - `'source'` (base file value carried across a class-only retype): incompatible
 *   values silently clear to `null` without warning.
 */
export function resolvePredefinedTypeChoice(
  targetClass: string,
  value: string | null | undefined,
  sourceKind: PredefinedTypeSourceKind,
  schema?: ModelSchema,
): PredefinedTypeResolution {
  const info = lookupDomain(schema, targetClass);
  const hasSlot = info === null ? true : info.attributes.includes('PredefinedType');
  if (value === undefined) return { predefinedType: undefined, hasSlot };
  if (value === null) return { predefinedType: null, hasSlot };

  const symbol = normalizeSymbol(value);
  if (symbol === null) return { predefinedType: null, hasSlot };
  if (info === null) return { predefinedType: symbol, hasSlot: true };

  const schemaLabel = schema ?? 'IFC4';
  if (!hasSlot) {
    return sourceKind === 'source'
      ? { predefinedType: null, hasSlot: false }
      : {
          predefinedType: null,
          hasSlot: false,
          warning: `${JSON.stringify(value)} cannot be written — ${info.name} has no PredefinedType attribute in ${schemaLabel}`,
        };
  }

  if (info.predefinedTypes.length === 0 || info.predefinedTypes.includes(symbol)) {
    return { predefinedType: symbol, hasSlot: true };
  }

  if (sourceKind === 'class') {
    const objectTypeAttribute = info.attributes.includes('ObjectType')
      ? 'ObjectType'
      : info.attributes.includes('ElementType')
        ? 'ElementType'
        : undefined;
    return {
      predefinedType: 'USERDEFINED',
      ...(objectTypeAttribute ? { objectType: value, objectTypeAttribute } : {}),
      hasSlot: true,
    };
  }

  if (sourceKind === 'source') {
    return { predefinedType: null, hasSlot: true };
  }

  return {
    predefinedType: null,
    hasSlot: true,
    warning: `${JSON.stringify(value)} is not a PredefinedType of ${info.name} in ${schemaLabel}`,
  };
}

/**
 * An entity's named edits as the saved file has them after its class change
 * `target`, for a reader that lays them over the source attributes. The class's
 * own choice is no named edit: it comes first here, as `USERDEFINED` with its
 * label when the class does not know it. A carried value that the class cannot
 * hold is left out.
 */
export function namedEditsAfterClassChange(
  edits: ReadonlyArray<{ name: string; value: string }>,
  target: { newType: string; predefinedType?: string | null } | null | undefined,
  schema?: ModelSchema,
): ReadonlyArray<{ name: string; value: string }> {
  if (!target) return edits;
  const { newType, predefinedType } = target;
  if (!predefinedType) {
    return edits.filter(({ name, value }) => name !== 'PredefinedType'
      || !resolvePredefinedTypeChoice(newType, value, 'named', schema).warning);
  }
  const others = edits.filter(({ name }) => name !== 'PredefinedType');
  const choice = resolvePredefinedTypeChoice(newType, predefinedType, 'class', schema);
  if (choice.warning) return others;
  const { objectType, objectTypeAttribute } = choice;
  return [
    { name: 'PredefinedType', value: choice.predefinedType ?? '$' },
    // An edit of the label itself wins, as in STEP.
    ...(objectType !== undefined && objectTypeAttribute && !others.some(({ name }) => name === objectTypeAttribute) ? [{ name: objectTypeAttribute, value: objectType }] : []),
    ...others,
  ];
}
