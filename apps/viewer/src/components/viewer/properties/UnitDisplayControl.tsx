/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Display-unit converter control (issue #1573 proposal 2) - lets the user
 * retarget the rendered unit for a unit-KIND (e.g. Flow rate: m³/s -> m³/h).
 * Purely a display preference: it never touches the model or any stored
 * value, only what `resolveMeasureDisplay`/`resolveQuantityDisplay` render.
 */

import { Ruler, RotateCcw } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useViewerStore } from '@/store';
import { UNIT_ALTERNATIVES, alternativesForUnitType } from '@/lib/units/alternatives';
import { useTranslation, type TranslationKey } from '@/i18n';

/** Translation key for each curated unit kind's label. Anything in
 *  `UNIT_ALTERNATIVES` without an entry here falls back to its raw token. */
const UNIT_KIND_LABEL_KEYS: Record<string, TranslationKey> = {
  LENGTHUNIT: 'properties.unitDisplay.kind.length',
  AREAUNIT: 'properties.unitDisplay.kind.area',
  VOLUMEUNIT: 'properties.unitDisplay.kind.volume',
  MASSUNIT: 'properties.unitDisplay.kind.mass',
  TIMEUNIT: 'properties.unitDisplay.kind.time',
  PLANEANGLEUNIT: 'properties.unitDisplay.kind.angle',
  VOLUMETRICFLOWRATEUNIT: 'properties.unitDisplay.kind.flowRate',
  MASSFLOWRATEUNIT: 'properties.unitDisplay.kind.massFlowRate',
  PRESSUREUNIT: 'properties.unitDisplay.kind.pressure',
  POWERUNIT: 'properties.unitDisplay.kind.power',
  ENERGYUNIT: 'properties.unitDisplay.kind.energy',
  LINEARVELOCITYUNIT: 'properties.unitDisplay.kind.velocity',
  FREQUENCYUNIT: 'properties.unitDisplay.kind.frequency',
  THERMODYNAMICTEMPERATUREUNIT: 'properties.unitDisplay.kind.temperature',
  MASSDENSITYUNIT: 'properties.unitDisplay.kind.density',
  FORCEUNIT: 'properties.unitDisplay.kind.force',
};

/** Sentinel radio value for "no override" (render the file's declared/SI
 *  default unit). An empty string is a valid Radix radio-group value too,
 *  but this reads unambiguously at call sites. */
const FILE_DEFAULT = '__file__';

/** The unit kinds worth surfacing: every curated kind with more than one
 *  alternative (a kind with a single option has nothing to switch to). */
const KINDS = Object.keys(UNIT_ALTERNATIVES).filter((k) => UNIT_ALTERNATIVES[k].length > 1);

export function useHasUnitOverrides(): boolean {
  return useViewerStore((s) => Object.keys(s.unitDisplayOverrides).length > 0);
}

export function UnitDisplayControl() {
  const { t } = useTranslation();
  const hasOverrides = useHasUnitOverrides();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          label={t('properties.unitDisplay.trigger')}
          size="icon-xs"
          className={hasOverrides ? 'text-primary' : undefined}
        >
          <Ruler className="h-3.5 w-3.5" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-2xs uppercase tracking-wide text-muted-foreground">
          {t('properties.unitDisplay.trigger')}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <UnitDisplayItems />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The same choice as a row of another menu. */
export function UnitDisplaySubmenu() {
  const { t } = useTranslation();
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Ruler className="mr-2 h-4 w-4" />
        {t('properties.unitDisplay.trigger')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-56">
        <UnitDisplayItems />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function UnitDisplayItems() {
  const { t } = useTranslation();
  const unitDisplayOverrides = useViewerStore((s) => s.unitDisplayOverrides);
  const setUnitDisplayOverride = useViewerStore((s) => s.setUnitDisplayOverride);
  const resetUnitDisplayOverrides = useViewerStore((s) => s.resetUnitDisplayOverrides);
  const hasOverrides = useHasUnitOverrides();

  return (
    <>
      {KINDS.map((unitType) => {
        const options = alternativesForUnitType(unitType);
        const overrideId = unitDisplayOverrides[unitType];
        const current = overrideId ? options.find((o) => o.id === overrideId) : undefined;
        return (
          <DropdownMenuSub key={unitType}>
            <DropdownMenuSubTrigger className="text-xs gap-2">
              <span className="flex-1 truncate">
                {UNIT_KIND_LABEL_KEYS[unitType] ? t(UNIT_KIND_LABEL_KEYS[unitType]) : unitType}
              </span>
              <span className="text-2xs font-mono text-muted-foreground">
                {current ? current.symbol : options[0].symbol}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={overrideId ?? FILE_DEFAULT}
                onValueChange={(v) => setUnitDisplayOverride(unitType, v === FILE_DEFAULT ? null : v)}
              >
                <DropdownMenuRadioItem value={FILE_DEFAULT} className="text-xs">
                  {t('properties.unitDisplay.fileUnit')}
                </DropdownMenuRadioItem>
                <DropdownMenuSeparator />
                {options.map((opt) => (
                  <DropdownMenuRadioItem key={opt.id} value={opt.id} className="text-xs">
                    {opt.symbol}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        );
      })}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onClick={() => resetUnitDisplayOverrides()}
        disabled={!hasOverrides}
        className="text-xs gap-2"
      >
        <RotateCcw className="h-3.5 w-3.5" />
        {t('properties.unitDisplay.resetToFileUnits')}
      </DropdownMenuItem>
    </>
  );
}
