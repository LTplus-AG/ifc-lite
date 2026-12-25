/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Collapsible sections and alignment notices extracted from `GeoreferencingPanel`
 * so the panel orchestrator remains within the 400-line module budget.
 */

import { AlertTriangle, ChevronRight, Globe, Info, MapPin } from 'lucide-react';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { PlainButton } from '@/components/ui/plain-button';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import type { DoubleGeoreference } from '@/lib/geo/double-georeference';
import type { ScaleUnitMismatch } from '@/lib/geo/effective-georef';
import {
  localizedApproxDistance,
  localizedRawValuesNote,
  localizedScaleOverride,
  localizedSiteAnchorUnitNote,
} from './georeference-i18n';
import { WellKnownTextRow } from './georef-notices';
import { AngleRow, GeorefRow } from './georef-rows';
import { TerrainHeightButton } from './georef-terrain-height-button';

/** Human-readable IFC coordinate operation type shown in the section table. */
export function coordinateOperationTypeLabel(operation: MapConversion['operation']): string {
  return operation === 'rigidOperation' ? 'IfcRigidOperation' : 'IfcMapConversion';
}

export interface GeorefReloadBannerProps {
  loading: boolean;
  onReload: () => void;
  onDismiss: () => void;
}

/** Prompt offering to reload federated models after a georeferencing edit. */
export function GeorefReloadBanner({ loading, onReload, onDismiss }: GeorefReloadBannerProps) {
  const { t } = useTranslation();
  return (
    <div className="mx-2 my-2 border border-info-border bg-info-surface px-2.5 py-2">
      <div className="flex items-start gap-2">
        <MapPin className="h-3.5 w-3.5 text-info shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted-foreground">
            {t('properties.georef.reloadPrompt')}
          </p>
          <div className="mt-1.5 flex items-center gap-2">
            <Button type="button" size="sm" onClick={onReload} disabled={loading} className="h-6 px-2 text-xs">
              {t('properties.georef.reloadModels')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onDismiss} className="h-6 px-2 text-xs font-normal text-muted-foreground">
              {t('properties.georef.later')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface DoubleGeorefNoticeProps {
  doubleGeoref: DoubleGeoreference;
}

/** Informational banner explaining neutralised duplicate map coordinates (#2526). */
export function DoubleGeorefNotice({ doubleGeoref }: DoubleGeorefNoticeProps) {
  const { t, locale } = useTranslation();
  return (
    <div className="px-3 py-2 border-b border-border bg-info-surface">
      <div className="flex items-start gap-1.5 text-xs text-info">
        <Info className="h-3 w-3 mt-0.5 shrink-0" />
        <span className="leading-snug">
          <strong>{t('properties.georef.doubleGeorefHeading')}</strong>{' '}
          {t('properties.georef.doubleGeorefBody', {
            eastingValue: formatLocaleNumber(locale, doubleGeoref.worldCenter.x, { maximumFractionDigits: 0 }),
            northingValue: formatLocaleNumber(locale, doubleGeoref.worldCenter.y, { maximumFractionDigits: 0 }),
            displacement: localizedApproxDistance(t, locale, doubleGeoref.displacement),
          })}
          {/* The fingerprint matches on TRANSLATION, so when the file authors
              a rotation of its own we are choosing the orientation, not
              restating it. Say so rather than leaving it implicit. */}
          {doubleGeoref.overridesAuthoredRotation && <> {t('properties.georef.rotationOverrideNote')}</>}
          {' '}{localizedSiteAnchorUnitNote(t, locale, doubleGeoref)} {localizedScaleOverride(t, locale, doubleGeoref)}
          {' '}
          {/* Zeroing the offsets is NOT enough when Scale is being
              overridden: a spec-strict consumer reading the exported file
              back would still multiply the map-sized coordinates by it. */}
          {localizedRawValuesNote(t, locale, doubleGeoref)}
        </span>
      </div>
    </div>
  );
}

export interface ProjectedCrsSectionProps {
  mergedCRS: ProjectedCRS;
  open: boolean;
  onToggle: () => void;
  editable?: boolean;
  isMutated: (entity: 'projectedCRS' | 'mapConversion', field: string) => boolean;
  onSave: (entity: 'projectedCRS' | 'mapConversion', field: string, value: string | number) => void;
}

/** Collapsible `IfcProjectedCRS` attribute section. */
export function ProjectedCrsSection({ mergedCRS, open, onToggle, editable, isMutated, onSave }: ProjectedCrsSectionProps) {
  const { t } = useTranslation();
  return (
    <div>
      <PlainButton row
        onClick={onToggle}
        className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1.5 hover:bg-muted border-b border-border"
        aria-expanded={open}
      >
        <span className="flex grow shrink basis-24 min-w-0 items-center gap-2">
          <ChevronRight className={`h-3 w-3 text-muted-foreground shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
          <Globe className="h-3 w-3 text-muted-foreground shrink-0" />
          <span className="text-xs font-semibold text-foreground min-w-0 flex-1 break-words text-left">{t('properties.georef.projectedCrsHeading')}</span>
        </span>
        {!open && mergedCRS.name && (
          <span className="text-xs font-mono text-muted-foreground truncate max-w-1/2 @max-3xs/panel:max-w-full">{mergedCRS.name}</span>
        )}
      </PlainButton>
      {open && (
        <div className="divide-y divide-border">
          <GeorefRow label="Name" value={mergedCRS.name} editable={editable} isMutated={isMutated('projectedCRS', 'name')} fieldEntity="projectedCRS" fieldName="name" onSave={v => onSave('projectedCRS', 'name', v)} />
          <GeorefRow label="Description" value={mergedCRS.description} editable={editable} isMutated={isMutated('projectedCRS', 'description')} fieldEntity="projectedCRS" fieldName="description" onSave={v => onSave('projectedCRS', 'description', v)} />
          <GeorefRow label="GeodeticDatum" value={mergedCRS.geodeticDatum} editable={editable} isMutated={isMutated('projectedCRS', 'geodeticDatum')} fieldEntity="projectedCRS" fieldName="geodeticDatum" onSave={v => onSave('projectedCRS', 'geodeticDatum', v)} />
          <GeorefRow label="VerticalDatum" value={mergedCRS.verticalDatum} editable={editable} isMutated={isMutated('projectedCRS', 'verticalDatum')} fieldEntity="projectedCRS" fieldName="verticalDatum" onSave={v => onSave('projectedCRS', 'verticalDatum', v)} />
          <GeorefRow label="MapProjection" value={mergedCRS.mapProjection} editable={editable} isMutated={isMutated('projectedCRS', 'mapProjection')} fieldEntity="projectedCRS" fieldName="mapProjection" onSave={v => onSave('projectedCRS', 'mapProjection', v)} />
          <GeorefRow label="MapZone" value={mergedCRS.mapZone} editable={editable} isMutated={isMutated('projectedCRS', 'mapZone')} fieldEntity="projectedCRS" fieldName="mapZone" onSave={v => onSave('projectedCRS', 'mapZone', v)} />
          <GeorefRow label="MapUnit" value={mergedCRS.mapUnit} editable={editable} isMutated={isMutated('projectedCRS', 'mapUnit')} fieldEntity="projectedCRS" fieldName="mapUnit" onSave={v => onSave('projectedCRS', 'mapUnit', v)} />
          <WellKnownTextRow wkt={mergedCRS.wellKnownText} />
        </div>
      )}
    </div>
  );
}

export interface MapConversionSectionProps {
  mergedConversion: MapConversion;
  open: boolean;
  onToggle: () => void;
  modelId?: string;
  editable?: boolean;
  mapUnitSuffix: string;
  angleToGridNorth: number | null;
  scaleMismatch: ScaleUnitMismatch | null;
  isMutated: (entity: 'projectedCRS' | 'mapConversion', field: string) => boolean;
  onSave: (entity: 'projectedCRS' | 'mapConversion', field: string, value: string | number) => void;
  onAngleChange: (abscissa: number, ordinate: number) => void;
  onApplyTerrainHeight: (height: number) => void;
}

/** Collapsible `IfcMapConversion` / `IfcRigidOperation` coordinate operation section. */
export function MapConversionSection({
  mergedConversion,
  open,
  onToggle,
  modelId,
  editable,
  mapUnitSuffix,
  angleToGridNorth,
  scaleMismatch,
  isMutated,
  onSave,
  onAngleChange,
  onApplyTerrainHeight,
}: MapConversionSectionProps) {
  const { t, locale } = useTranslation();
  return (
    <div>
      <PlainButton row
        onClick={onToggle}
        className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1.5 hover:bg-muted border-b border-border"
        aria-expanded={open}
      >
        <span className="flex grow shrink basis-24 min-w-0 items-center gap-2">
          <ChevronRight className={`h-3 w-3 text-muted-foreground shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
          <MapPin className="h-3 w-3 text-muted-foreground shrink-0" />
          <span className="text-xs font-semibold text-foreground min-w-0 flex-1 break-words text-left">{t('properties.georef.coordinateOperationHeading')}</span>
        </span>
        {/* A COMPENSATED scale deviation gets no warning glyph: nothing is
            mis-sized here, and an amber flag on a non-problem is what made
            the real defect in #2526 easy to miss. */}
        {scaleMismatch && !scaleMismatch.compensated && (
          <Tooltip>
            <TooltipTrigger asChild>
              <AlertTriangle
                className="h-3 w-3 text-warn shrink-0"
                aria-label={t('properties.georef.scaleInconsistentAriaLabel')}
              />
            </TooltipTrigger>
            <TooltipContent>
              {t('properties.georef.scaleInconsistentTooltip')}
            </TooltipContent>
          </Tooltip>
        )}
        {!open && (
          <span className="text-xs font-mono text-muted-foreground max-w-full break-words">
            {t('properties.georef.eastingNorthingSummary', { easting: formatLocaleNumber(locale, mergedConversion.eastings, { maximumFractionDigits: 0 }), northing: formatLocaleNumber(locale, mergedConversion.northings, { maximumFractionDigits: 0 }) })}
          </span>
        )}
      </PlainButton>
      {open && (
        <div className="divide-y divide-border">
          <GeorefRow label="Type" value={coordinateOperationTypeLabel(mergedConversion.operation)} />
          <GeorefRow label="Eastings" value={mergedConversion.eastings} suffix={mapUnitSuffix} isNumber editable={editable} isMutated={isMutated('mapConversion', 'eastings')} unstated={mergedConversion.unstated?.includes('eastings')} fieldEntity="mapConversion" fieldName="eastings" onSave={v => onSave('mapConversion', 'eastings', v)} />
          <GeorefRow label="Northings" value={mergedConversion.northings} suffix={mapUnitSuffix} isNumber editable={editable} isMutated={isMutated('mapConversion', 'northings')} unstated={mergedConversion.unstated?.includes('northings')} fieldEntity="mapConversion" fieldName="northings" onSave={v => onSave('mapConversion', 'northings', v)} />
          <GeorefRow label="OrthogonalHeight" value={mergedConversion.orthogonalHeight} suffix={mapUnitSuffix} isNumber editable={editable} isMutated={isMutated('mapConversion', 'orthogonalHeight')} unstated={mergedConversion.unstated?.includes('orthogonalHeight')} fieldEntity="mapConversion" fieldName="orthogonalHeight" onSave={v => onSave('mapConversion', 'orthogonalHeight', v)}>
            <TerrainHeightButton modelId={modelId} editable={editable} onApply={onApplyTerrainHeight} />
          </GeorefRow>
          <GeorefRow label="XAxisAbscissa" value={mergedConversion.xAxisAbscissa} isNumber editable={editable} isMutated={isMutated('mapConversion', 'xAxisAbscissa')} fieldEntity="mapConversion" fieldName="xAxisAbscissa" onSave={v => onSave('mapConversion', 'xAxisAbscissa', v)} />
          <GeorefRow label="XAxisOrdinate" value={mergedConversion.xAxisOrdinate} isNumber editable={editable} isMutated={isMutated('mapConversion', 'xAxisOrdinate')} fieldEntity="mapConversion" fieldName="xAxisOrdinate" onSave={v => onSave('mapConversion', 'xAxisOrdinate', v)} />
          <AngleRow angle={angleToGridNorth} editable={editable} onAngleChange={onAngleChange} />
          <GeorefRow label="Scale" value={mergedConversion.scale} defaultValue={1} isNumber editable={editable} isMutated={isMutated('mapConversion', 'scale')} fieldEntity="mapConversion" fieldName="scale" onSave={v => onSave('mapConversion', 'scale', v)} />
          {scaleMismatch && (
            <div className={`px-3 py-2 flex items-start gap-1.5 text-xs leading-snug ${
              scaleMismatch.compensated
                ? 'text-muted-foreground bg-muted/40'
                : 'text-warn bg-warn-surface'
            }`}>
              <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
              <span>
                <strong>{t('properties.georef.scaleAttributeInconsistent', { attribute: scaleMismatch.attribute })}</strong>{' '}
                {t('properties.georef.scaleCompensatedNote', {
                  attribute: scaleMismatch.attribute,
                  authoredValue: formatLocaleNumber(locale, scaleMismatch.authoredValue, { maximumSignificantDigits: 4 }),
                  expectedValue: formatLocaleNumber(locale, scaleMismatch.expectedValue, { maximumSignificantDigits: 4 }),
                })}{' '}
                {scaleMismatch.compensated
                  ? t('properties.georef.scaleCompensatedDetail', { specEffectiveScale: formatLocaleNumber(locale, scaleMismatch.specEffectiveScale, { maximumSignificantDigits: 4 }) })
                  : t('properties.georef.scaleUncompensatedDetail', {
                      effectiveScale: formatLocaleNumber(locale, scaleMismatch.effectiveScale, { maximumSignificantDigits: 4 }),
                      fixAttribute: scaleMismatch.attribute === 'Scale' ? t('properties.georef.scaleFixAttributeScale') : scaleMismatch.attribute,
                    })}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
