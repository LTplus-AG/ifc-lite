/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `NewPropertyDialog`, extracted out of `PropertyEditor.tsx` (#5812) so that
 * file does not grow past its size while its fields gain real labels via
 * `SchemaSetMemberDialog`.
 */

import { useState, useCallback, useMemo } from 'react';
import { BookOpen, Plus } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { useViewerStore } from '@/store';
import { PropertyValueType } from '@ifc-lite/data';
import { getPsetDefinitionsForType, getPropertiesForPset, type PsetPropertyDef } from '@/lib/ifc4-pset-definitions';
import { useTranslation } from '@/i18n';
import { hasActiveTranslation } from '@/i18n/registry';
import { addToPropertySet, isInheritedOnly, type InheritedSets } from '@/lib/properties/add-to-property-set';
import { getTypeNameKey, parseValue, PARSE_INVALID } from './PropertyEditor';
import { SchemaSetMemberDialog } from './property-editor-set-member-dialog';
import type { DialogControl } from './useDialogOpen';

interface NewPropertyDialogProps {
  modelId: string;
  entityId: number;
  entityType: string;
  existingPsets: string[];
  schemaVersion?: string;
  /** Sets the element only inherits from its type (#5966). */
  inheritedFrom?: InheritedSets | null;
  control?: DialogControl;
}

/** Schema-aware dialog for adding new properties: filters available property
 *  sets by IFC entity type and suggests correctly-typed IFC4 properties. */
export function NewPropertyDialog({ modelId, entityId, entityType, existingPsets, schemaVersion, inheritedFrom, control }: NewPropertyDialogProps) {
  const { t, locale } = useTranslation();
  const bumpMutationVersion = useViewerStore((s) => s.bumpMutationVersion);
  const [valueType, setValueType] = useState<PropertyValueType>(PropertyValueType.String);

  const validPsetDefs = useMemo(
    () => getPsetDefinitionsForType(entityType, schemaVersion),
    [entityType, schemaVersion],
  );

  const handleSelectProperty = useCallback((prop: PsetPropertyDef, setValue: (next: string) => void) => {
    setValueType(prop.type);
    if (prop.type === PropertyValueType.Boolean) setValue('false');
  }, []);

  const handleReset = useCallback(() => setValueType(PropertyValueType.String), []);

  const handleSubmit = useCallback(
    ({ effectiveSetName, effectiveMemberName, value }: { effectiveSetName: string; effectiveMemberName: string; value: string }) => {
      const parsedValue = parseValue(value, valueType);
      if (parsedValue === PARSE_INVALID) {
        toast.error(t('propertyEditor.property.invalid', { value, type: t(getTypeNameKey(valueType)) }));
        return false;
      }
      const normalizedModelId = modelId === 'legacy' ? '__legacy__' : modelId;
      const added = addToPropertySet(
        useViewerStore.getState(),
        { modelId: normalizedModelId, entityId, existingPsets, inheritedFrom },
        effectiveSetName,
        [{ name: effectiveMemberName, value: parsedValue, type: valueType }],
      );
      if (!added.ok) {
        toast.error(t('propertyEditor.property.inheritedNotCopyable', {
          psetName: effectiveSetName,
          typeName: inheritedFrom?.typeName ?? '',
          names: added.uncopyable.join(', '),
        }));
        return false;
      }
      bumpMutationVersion();
      return true;
    },
    [modelId, entityId, valueType, existingPsets, inheritedFrom, bumpMutationVersion, t],
  );

  return (
    <SchemaSetMemberDialog
      control={control}
      triggerLabel={t('propertyEditor.property.trigger')}
      triggerIcon={<Plus className="h-3.5 w-3.5" />}
      titleIcon={<BookOpen className="h-4 w-4" />}
      title={t('propertyEditor.property.title')}
      description={t('propertyEditor.property.description', { entityType })}
      availableHint={
        validPsetDefs.length > 0
          ? t('propertyEditor.property.available', { schema: schemaVersion || 'IFC4', count: validPsetDefs.length })
          : undefined
      }
      setLabel={t('propertyEditor.property.setLabel')}
      customSetPlaceholder={t('propertyEditor.property.customSetPlaceholder')}
      selectSetPlaceholder={t('propertyEditor.property.selectSet')}
      standardGroupLabel={t('propertyEditor.property.standardGroup', { schema: schemaVersion || 'IFC4', entityType })}
      memberLabel={t('common.property')}
      selectMemberPlaceholder={t('propertyEditor.property.select')}
      customMemberPlaceholder={t('propertyEditor.property.customPlaceholder')}
      exampleMemberPlaceholder={t('propertyEditor.property.examplePlaceholder')}
      validSets={validPsetDefs}
      existingSets={existingPsets}
      getMembersForSet={getPropertiesForPset}
      formatSetDescription={(def) =>
        locale === 'en' || !hasActiveTranslation('propertyEditor.property.standardSetDescription')
          ? def.description
          : t('propertyEditor.property.standardSetDescription', { name: def.name })
      }
      formatMemberBadge={(prop) => t(getTypeNameKey(prop.type))}
      formatMemberDescription={(prop) =>
        locale === 'en' || !hasActiveTranslation('propertyEditor.property.standardPropertyDescription')
          ? prop.description
          : t('propertyEditor.property.standardPropertyDescription', { name: prop.name })
      }
      onSelectMember={handleSelectProperty}
      onReset={handleReset}
      onSubmit={handleSubmit}
      afterSetField={(effectiveSetName) =>
        inheritedFrom && isInheritedOnly({ inheritedFrom }, effectiveSetName) ? (
          <p className="text-2xs text-info">
            {t('propertyEditor.property.inheritedOverride', { psetName: effectiveSetName, typeName: inheritedFrom.typeName })}
          </p>
        ) : null
      }
      extraFields={
        <Field label={t('propertyEditor.shared.type')}>
          <Select value={valueType.toString()} onValueChange={(v) => setValueType(parseInt(v) as PropertyValueType)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={PropertyValueType.String.toString()}>{t('propertyEditor.valueType.string')}</SelectItem>
              <SelectItem value={PropertyValueType.Real.toString()}>{t('propertyEditor.valueType.real')}</SelectItem>
              <SelectItem value={PropertyValueType.Integer.toString()}>{t('propertyEditor.valueType.integer')}</SelectItem>
              <SelectItem value={PropertyValueType.Boolean.toString()}>{t('propertyEditor.valueType.boolean')}</SelectItem>
              <SelectItem value={PropertyValueType.Label.toString()}>{t('propertyEditor.valueType.label')}</SelectItem>
              <SelectItem value={PropertyValueType.Identifier.toString()}>{t('propertyEditor.valueType.identifier')}</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      }
      renderValueField={({ value, setValue }) =>
        valueType === PropertyValueType.Boolean ? (
          <Field
            label={t('common.value')}
            hint={value === 'true' ? t('propertyEditor.inline.true') : t('propertyEditor.inline.false')}
          >
            <Switch checked={value === 'true'} onCheckedChange={(checked) => setValue(checked ? 'true' : 'false')} />
          </Field>
        ) : (
          <Field label={t('common.value')}>
            <Input
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={t('propertyEditor.property.valuePlaceholder')}
              type={valueType === PropertyValueType.Real || valueType === PropertyValueType.Integer ? 'number' : 'text'}
              className="font-mono text-sm"
            />
          </Field>
        )
      }
    />
  );
}
