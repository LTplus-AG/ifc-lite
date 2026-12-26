/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Check, ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { IconButton } from '@/components/ui/icon-button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatLocaleNumber, localeCount, useTranslation } from '@/i18n';
import { bsddDataTypeLabel, type BsddClassProperty } from '@/services/bsdd';
import { BsddQuantityAdd } from './BsddQuantityAdd.js';
import { memberKey } from './memberKey.js';

interface BsddPropertySetProps {
  psetName: string;
  props: BsddClassProperty[];
  isExpanded: boolean;
  isAttrGroup: boolean;
  isQto: boolean;
  existingSet: ReadonlySet<string>;
  addedKeys: ReadonlySet<string>;
  canEdit: boolean;
  onToggle: () => void;
  onAdd: (property: BsddClassProperty, quantityValue?: number) => void;
  onAddAll: () => void;
}

export function BsddPropertySet({
  psetName,
  props,
  isExpanded,
  isAttrGroup,
  isQto,
  existingSet,
  addedKeys,
  canEdit,
  onToggle,
  onAdd,
  onAddAll,
}: BsddPropertySetProps) {
  const { t, locale } = useTranslation();
  const makeKey = (p: BsddClassProperty) => isAttrGroup ? p.name : memberKey(psetName, p.name);
  const allAlreadyExist = props.every(
    (p) =>
      existingSet.has(makeKey(p)) ||
      addedKeys.has(memberKey(psetName, p.name)),
  );
  const addableCount = props.filter(
    (p) =>
      !existingSet.has(makeKey(p)) &&
      !addedKeys.has(memberKey(psetName, p.name)),
  ).length;

  return (
    <div
      className="border-2 border-line-strong bg-muted w-full overflow-hidden"
    >
      {/* Pset header */}
      <PlainButton row
        className="flex items-center gap-1.5 p-2 hover:bg-accent overflow-hidden"
        aria-expanded={isExpanded}
        onClick={onToggle}
      >
        {isExpanded ? (
          <ChevronDown className="h-3 w-3 text-foreground shrink-0" />
        ) : (
          <ChevronRight className="h-3 w-3 text-foreground shrink-0" />
        )}
        <span className="font-bold text-xs text-foreground truncate flex-1 min-w-0">
          {psetName}
        </span>
        <span className="text-2xs font-mono bg-muted px-1 py-0.5 border border-line-strong text-foreground shrink-0">
          {formatLocaleNumber(locale, props.length)}
        </span>
        {/* A quantity needs its own value, so a Qto_* set has no bulk add (#8407). */}
        {canEdit && addableCount > 0 && !isQto && (
          <IconButton
            label={t('properties.bsdd.addAllTooltip', localeCount(locale, addableCount))}
            className="h-5 w-5 p-0 shrink-0 hover:bg-accent"
            onClick={(e) => {
              e.stopPropagation();
              onAddAll();
            }}
          >
            <Plus className="h-3 w-3 text-foreground " />
          </IconButton>
        )}
        {allAlreadyExist && (
          <Check className="h-3 w-3 text-ok shrink-0" />
        )}
      </PlainButton>

      {/* Properties */}
      {isExpanded && (
        <div className="border-t-2 border-line-strong divide-y divide-line-strong">
          {props.map((prop) => {
            const existKey = makeKey(prop);
            const addedKey = memberKey(psetName, prop.name);
            const alreadyExists = existingSet.has(existKey) || addedKeys.has(addedKey);

            return (
              <div
                key={prop.name}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs overflow-hidden ${
                  alreadyExists
                    ? 'bg-ok-surface'
                    : 'hover:bg-accent'
                }`}
              >
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="font-medium text-muted-foreground cursor-help truncate flex-1 min-w-0">
                      {prop.name}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top" className="max-w-xs text-2xs">
                    {/* TooltipContent uses the neutral popover surface (#4767);
                        secondary lines use the plain semantic muted token instead
                        of hardcoded primary-foreground opacity tiers. */}
                    <p className="font-medium">{prop.name}</p>
                    {prop.description && <p className="mt-0.5 text-muted-foreground">{prop.description}</p>}
                    {prop.dataType && <p className="mt-0.5 text-muted-foreground">{bsddDataTypeLabel(prop.dataType)}</p>}
                  </TooltipContent>
                </Tooltip>
                {/* Add button - always visible on right. The property is
                    created with its correct bSDD data type; the value is
                    edited afterwards in the Properties tab (issue #1107). */}
                {alreadyExists ? (
                  <Check className="h-3.5 w-3.5 text-ok shrink-0" />
                ) : !canEdit ? null : isQto ? (
                  <BsddQuantityAdd name={prop.name} onAdd={(value) => onAdd(prop, value)} />
                ) : (
                  <IconButton
                    label={t('properties.bsdd.addToElementTooltip')}
                    className="h-5 w-5 p-0 shrink-0 hover:bg-accent"
                    onClick={() => onAdd(prop)}
                  >
                    <Plus className="h-3 w-3 text-foreground " />
                  </IconButton>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
