/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `AddQuantityDialog`, extracted out of `PropertyEditor.tsx` (#5812) so that
 * file does not grow past its size while its fields gain real labels via
 * `SchemaSetMemberDialog`.
 */

import { useState, useCallback, useMemo } from 'react';
import { Ruler } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';
import { useViewerStore } from '@/store';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { getQtoDefinitionsForType, getQuantitiesForQto, getQuantityUnit, type QtoQuantityDef } from '@/lib/ifc4-qto-definitions';
import { useTranslation } from '@/i18n';
import { hasActiveTranslation } from '@/i18n/registry';
import { SchemaSetMemberDialog } from './property-editor-set-member-dialog';
import type { DialogControl } from './useDialogOpen';

interface AddQuantityDialogProps {
  modelId: string;
  entityId: number;
  entityType: string;
  existingQtos: string[];
  control?: DialogControl;
}

/** Schema-aware dialog for adding quantities: filters available quantity
 *  sets by IFC entity type and suggests correctly-typed IFC4 quantities. */
export function AddQuantityDialog({ modelId, entityId, entityType, existingQtos, control }: AddQuantityDialogProps) {
  const { t, locale } = useTranslation();
  const createPropertySet = useViewerStore((s) => s.createPropertySet);
  const setProperty = useViewerStore((s) => s.setProperty);
  const bumpMutationVersion = useViewerStore((s) => s.bumpMutationVersion);
  const [quantityType, setQuantityType] = useState<QuantityType>(QuantityType.Length);

  const validQtoDefs = useMemo(() => getQtoDefinitionsForType(entityType), [entityType]);

  const handleSelectQuantity = useCallback((qty: QtoQuantityDef) => setQuantityType(qty.type), []);
  const handleReset = useCallback(() => setQuantityType(QuantityType.Length), []);

  const handleSubmit = useCallback(
    ({ effectiveSetName, effectiveMemberName, value }: { effectiveSetName: string; effectiveMemberName: string; value: string }) => {
      const parsedValue = parseFloat(value);
      if (Number.isNaN(parsedValue)) {
        toast.error(t('propertyEditor.quantity.invalid', { value }));
        return false;
      }
      const normalizedModelId = modelId === 'legacy' ? '__legacy__' : modelId;
      // Store quantity as a property set (mutation system uses property sets).
      if (!existingQtos.includes(effectiveSetName)) {
        createPropertySet(normalizedModelId, entityId, effectiveSetName, [
          { name: effectiveMemberName, value: parsedValue, type: PropertyValueType.Real },
        ]);
      } else {
        setProperty(normalizedModelId, entityId, effectiveSetName, effectiveMemberName, parsedValue, PropertyValueType.Real);
      }
      bumpMutationVersion();
      return true;
    },
    [modelId, entityId, existingQtos, setProperty, createPropertySet, bumpMutationVersion, t],
  );

  return (
    <SchemaSetMemberDialog
      control={control}
      triggerLabel={t('propertyEditor.quantity.trigger')}
      triggerIcon={<Ruler className="h-3.5 w-3.5" />}
      titleIcon={<Ruler className="h-4 w-4" />}
      title={t('propertyEditor.quantity.title')}
      description={t('propertyEditor.quantity.description', { entityType })}
      availableHint={
        validQtoDefs.length > 0 ? t('propertyEditor.quantity.available', { count: validQtoDefs.length }) : undefined
      }
      setLabel={t('propertyEditor.quantity.setLabel')}
      customSetPlaceholder={t('propertyEditor.quantity.customSetPlaceholder')}
      selectSetPlaceholder={t('propertyEditor.quantity.selectSet')}
      standardGroupLabel={t('propertyEditor.quantity.standardGroup', { entityType })}
      memberLabel={t('common.quantity')}
      selectMemberPlaceholder={t('propertyEditor.quantity.select')}
      customMemberPlaceholder={t('propertyEditor.quantity.customPlaceholder')}
      exampleMemberPlaceholder={t('propertyEditor.quantity.examplePlaceholder')}
      validSets={validQtoDefs}
      existingSets={existingQtos}
      getMembersForSet={getQuantitiesForQto}
      formatSetDescription={(def) =>
        locale === 'en' || !hasActiveTranslation('propertyEditor.quantity.standardSetDescription')
          ? def.description
          : t('propertyEditor.quantity.standardSetDescription', { name: def.name })
      }
      formatMemberBadge={(qty) => qty.unit}
      formatMemberDescription={(qty) =>
        locale === 'en' || !hasActiveTranslation('propertyEditor.quantity.standardQuantityDescription')
          ? qty.description
          : t('propertyEditor.quantity.standardQuantityDescription', { name: qty.name })
      }
      onSelectMember={handleSelectQuantity}
      onReset={handleReset}
      onSubmit={handleSubmit}
      renderValueField={({ value, setValue, memberName }) => (
        <Field
          label={
            <>
              {t('common.value')}
              {memberName && (
                <span className="ml-2 text-xs text-muted-foreground font-normal">({getQuantityUnit(quantityType)})</span>
              )}
            </>
          }
        >
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={t('propertyEditor.quantity.numericPlaceholder')}
            type="number"
            step="any"
            className="font-mono text-sm"
          />
        </Field>
      )}
    />
  );
}
