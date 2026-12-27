/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hydrate property sets and report un-applied extra data (`quantities`,
 * `classifications`, `materials`, invalid/untyped properties) that arrive on a
 * newly created entity inside a single Yjs `path.length === 0` update (#14903).
 */

import { validatePropertyDataType } from '@ifc-lite/export';
import type { IfcDataStore } from '@ifc-lite/parser';
import { collabNotice } from './collab-notices';
import { entityForPath } from './entity-paths';
import { propertyValueTypeFor } from './property-type';
import { attemptNewElement } from './remote-write-guard';
import type { RemoteApplyHandlers, ScalarValue } from './mutation-bridge';

type MapLike = { get?(key: string): unknown; forEach?(fn: (v: unknown, k: string) => void): void; size?: number };
type ListLike = { length?: number };

function hasMapEntries(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const map = value as MapLike;
  if (typeof map.size === 'number') return map.size > 0;
  let found = false;
  map.forEach?.(() => { found = true; });
  return found;
}

function hasNestedMapEntries(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  let found = false;
  (value as MapLike).forEach?.((inner) => { if (hasMapEntries(inner)) found = true; });
  return found;
}

function hasListEntries(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const len = (value as ListLike).length;
  return typeof len === 'number' && len > 0;
}

function isScalarOrNull(value: unknown): value is ScalarValue {
  return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

const MAX_SKIPPED_LABELS = 5;

function formatSkipped(skipped: ReadonlySet<string>): string {
  const items = [...skipped];
  return items.length <= MAX_SKIPPED_LABELS
    ? items.join(', ')
    : `${items.slice(0, MAX_SKIPPED_LABELS).join(', ')} (+${items.length - MAX_SKIPPED_LABELS})`;
}

export function applyCreatedEntityData(
  entities: { get(key: string): unknown },
  created: ReadonlyArray<readonly [string, { modelId: string; store: IfcDataStore }]>,
  handlers: RemoteApplyHandlers,
  skipped = new Set<string>(),
): void {
  for (const [entityPath, hit] of created) {
    attemptNewElement(handlers, entityPath, () => {
      const node = entities.get(entityPath) as MapLike | undefined;
      if (!node?.get) return;
      const psets = node.get('psets') as MapLike | undefined;
      if (hasNestedMapEntries(psets)) {
        const entityId = entityForPath(hit.store, entityPath);
        if (entityId !== null) {
          psets?.forEach?.((pset, psetName) => {
            (pset as MapLike | undefined)?.forEach?.((raw, prop) => {
              if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                skipped.add(`${psetName}.${prop}`);
                return;
              }
              const pv = raw as { type?: unknown; value?: unknown };
              const rawValue = pv.value === undefined ? null : pv.value;
              const missingTypeForNonText = pv.type === undefined && rawValue !== null && typeof rawValue !== 'string';
              if ((pv.type !== undefined && typeof pv.type !== 'string') || missingTypeForNonText || !isScalarOrNull(rawValue)) {
                skipped.add(`${psetName}.${prop}`);
                return;
              }
              const dataType = typeof pv.type === 'string' ? pv.type : 'IfcLabel';
              let declaration: ReturnType<typeof validatePropertyDataType>;
              try { declaration = validatePropertyDataType(rawValue, dataType); }
              catch { skipped.add(`${psetName}.${prop}`); return; }
              handlers.onProperty(
                hit.modelId,
                entityId,
                psetName,
                prop,
                rawValue,
                dataType === 'IfcLogical' ? declaration.valueType : propertyValueTypeFor(dataType),
                declaration.dataType,
              );
            });
          });
        }
      }
      if (hasNestedMapEntries(node.get('quantities'))) skipped.add('quantities');
      if (hasListEntries(node.get('classifications'))) skipped.add('classifications');
      if (hasListEntries(node.get('materials'))) skipped.add('materials');
    });
  }
  if (skipped.size > 0) {
    handlers.onRejectedWrite(collabNotice.newElementDataSkipped(formatSkipped(skipped)));
  }
}
