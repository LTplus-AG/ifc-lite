/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ColumnDefinition } from '@ifc-lite/lists';
import type { UseTranslationResult } from '@/i18n/useTranslation';

// Imported IDs are arbitrary. Mode changes and picker chips must agree on
// which material field owns an ID before a toggle can remove that column.
export function createMaterialIdResolver(columns: readonly ColumnDefinition[], occupied: ReadonlySet<string>) {
  const byField = new Map(columns.filter(c => c.source === 'material').map(c => [c.propertyName, c.id]));
  return (defaultId: string, propertyName: string): string => {
    const existing = byField.get(propertyName);
    if (existing !== undefined) return existing;
    let id = defaultId;
    for (let suffix = 2; occupied.has(id); suffix++) id = `${defaultId}-${suffix}`;
    return id;
  };
}

export function canSumMaterialColumn(column: ColumnDefinition): boolean {
  return column.source === 'material' && ['LayerThickness', 'LayerIndex', 'Fraction'].includes(column.propertyName);
}

export function materialColumns(components: boolean, t: UseTranslationResult['t']): ColumnDefinition[] {
  const column = (id: string, propertyName: string, label: string): ColumnDefinition =>
    ({ id, source: 'material', propertyName, label });
  const fields = [
    column('layer-index', 'LayerIndex', t(components ? 'lists.builder.memberIndex' : 'lists.builder.layerIndex')),
    column('layer-name', 'LayerName', t(components ? 'lists.builder.memberName' : 'lists.builder.layerName')),
    column('layer-thickness', 'LayerThickness', t('lists.builder.layerThickness')),
  ];
  return components ? [
    column('component-kind', 'MaterialKind', t('lists.builder.componentKind')),
    column('component-set', 'LayerSetName', t('lists.builder.componentSet')),
    ...fields,
    column('component-fraction', 'Fraction', t('lists.builder.fraction')),
    column('profile-name', 'ProfileName', t('lists.builder.profileName')),
    column('profile-type', 'ProfileType', t('lists.builder.profileType')),
    column('profile-position', 'ProfilePosition', t('lists.builder.profilePosition')),
    column('material-category', 'MaterialCategory', t('lists.builder.materialCategory')),
  ] : fields;
}

const LAYER_MODE_FIELDS = new Set(materialColumns(true, (key => key) as UseTranslationResult['t']).map(field => field.propertyName));
/** Fields that only layer rows populate. Ordinary material columns such as Name stay when the mode changes. */
export function isLayerModeField(propertyName: string): boolean { return LAYER_MODE_FIELDS.has(propertyName); }
