/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "How much of this element is in each zone" for one straddler (issue #2508,
 * item 1), rendered inside the properties panel's existing Zones section rather
 * than in a new home.
 *
 * Computed ON DEMAND for the selected element only: the button is the "lazy"
 * in "lazy, straddlers only". Clipping one element costs tens of microseconds,
 * but the point is that nothing clips until someone asks.
 *
 * Every number carries the BASIS it was measured on, and the legend renders
 * beside the numbers rather than in a tooltip — #2199's convention, adopted
 * whole. A zone volume derived from a net wall and one derived from a gross
 * wall are not comparable, so the label is not decoration.
 */

import { coverageReason, type QuantityCoverage } from './properties/quantity-coverage';
import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Scissors, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { useZoneApportionment } from '@/hooks/useZoneApportionment';
import { isApportionmentDrainStale, sceneDrainRevision, subscribeSceneDrain } from '@/lib/zones/scene-drain-state';
import {
  allBasisBreakdowns,
  validEntry,
  volumeBasisLabel,
  volumeBasisRatioNote,
  VOLUME_BASIS_LEGEND,
  declaredVolumeBases,
  ZONE_QUANTITY_SET_NAME_PREFIX,
  type VolumeBasis,
  type BasisBreakdown,
  type QuantitySetLike,
} from '@/lib/zones';
import type { ZoneSet } from '@/lib/zones';
import { zoneSetRevision } from '@/lib/zones';

/** Refusal codes with a sentence of their own below. Anything else falls to
 *  the generic branch rather than to a blank panel. */
const KNOWN_REFUSALS: ReadonlySet<string> = new Set([
  'no-geometry',
  'unproved-solid',
  'rescaled-by-alignment',
]);
import { resolveQuantityDisplay, formatConverted, knownProjectUnit, QUANTITY_TYPE_UNIT } from '@/lib/units/display';
import { VOLUME_QUANTITY_TYPE } from '@/lib/zones';
import { ProjectUnits, projectUnitSiScale } from '@ifc-lite/parser';

interface Props {
  zoneSet: ZoneSet;
  /** Federated global id — the key `zoneAssignments` and the renderer share. */
  globalId: number;
  /** The selected element's declared quantity sets, for the net/gross bases. */
  quantitySets: readonly QuantitySetLike[];
  projectUnits: ProjectUnits;
  unitDisplayOverrides: Record<string, string>;
  inheritedQuantityCoverage?: QuantityCoverage;
  quantityUnitCoverage?: QuantityCoverage;
}

/** Render a cubic-metre value in the file's declared volume unit (or the user's
 *  override), through the canonical resolver. Never hand-rolled: a
 *  millimetre-length file can still declare cubic metres, so deriving one from
 *  the other is wrong by a factor of a billion. */
function useVolumeFormatter(projectUnits: ProjectUnits, overrides: Record<string, string>) {
  return useMemo(() => {
    const entry = QUANTITY_TYPE_UNIT[VOLUME_QUANTITY_TYPE];
    const fileScale = projectUnits.resolvedForUnitType(entry?.unitType ?? 'VOLUMEUNIT')?.siScale ?? 1;
    const scale = Number.isFinite(fileScale) && fileScale > 0 ? fileScale : 1;
    return {
      /** SI cubic metres -> the file's declared volume unit. */
      siScale: scale,
      format(valueM3: number): string {
        const inFileUnit = valueM3 / scale;
        // These numbers are measured, so they are cubic metres where the file's own unit is not known.
        const units = knownProjectUnit(projectUnits, { unitType: 'VOLUMEUNIT', defaultSymbol: 'm³' }) ? projectUnits : ProjectUnits.empty();
        const display = resolveQuantityDisplay(inFileUnit, VOLUME_QUANTITY_TYPE, units, overrides);
        const shown = display.converted ?? inFileUnit;
        return `${formatConverted(shown)}${display.unit ? ` ${display.unit}` : ''}`;
      },
    };
  }, [projectUnits, overrides]);
}

function BasisRows({ breakdown, format }: { breakdown: BasisBreakdown; format: (v: number) => string }) {
  const { t } = useTranslation();
  const note = volumeBasisRatioNote(breakdown.basis);
  return (
    <div className="px-3 py-2">
      <div className="flex items-baseline gap-2 pb-1">
        <span className="text-2xs uppercase tracking-wide font-medium">{volumeBasisLabel(breakdown.basis)}</span>
        {breakdown.quantityName && (
          <span className="text-2xs text-muted-foreground truncate">{breakdown.quantityName}</span>
        )}
        <span className="text-xs font-mono ml-auto">{format(breakdown.totalM3)}</span>
      </div>
      <div className="divide-y">
        {breakdown.shares.map((share) => (
          <div key={share.zoneId} className="grid grid-cols-[minmax(70px,1fr)_auto_auto] gap-2 py-1 text-sm items-baseline">
            <span className="text-muted-foreground truncate" title={share.zoneName}>{share.zoneName}</span>
            <span className="font-mono text-xs text-muted-foreground">{(share.fraction * 100).toFixed(1)}%</span>
            <span className="font-medium font-mono">{format(share.valueM3)}</span>
          </div>
        ))}
        {breakdown.outsideM3 > 0 && (
          <div className="grid grid-cols-[minmax(70px,1fr)_auto_auto] gap-2 py-1 text-sm items-baseline">
            <span className="text-muted-foreground italic truncate">{t('zonesPanel.volumeBreakdown.outsideZoneLabel')}</span>
            <span className="font-mono text-xs text-muted-foreground" />
            <span className="font-medium font-mono">{format(breakdown.outsideM3)}</span>
          </div>
        )}
      </div>
      {note && <p className="pt-1 text-2xs text-muted-foreground">{note}</p>}
    </div>
  );
}

export function ZoneVolumeBreakdown({ zoneSet, globalId, quantitySets, projectUnits, unitDisplayOverrides, inheritedQuantityCoverage, quantityUnitCoverage }: Props) {
  const { t } = useTranslation();
  const cache = useViewerStore((s) => s.zoneApportionment);
  const { computeElement } = useZoneApportionment();
  // The refusal is keyed by WHAT it is about. A bare `useState<string | null>`
  // survives a change of `globalId` or a zone edit, so selecting a refused
  // element and then a fresh straddler showed the first one's refusal and hid
  // the second one's Split button — a dead control with an explanation for
  // somebody else's element.
  const identity = `${globalId}|${zoneSetRevision(zoneSet)}`;
  const [local, setLocal] = useState<{ key: string; refusal: string | null; error: string | null }>({ key: identity, refusal: null, error: null });
  const runningRef = useRef(false);
  const [running, setRunning] = useState(false);
  const refusal = local.key === identity ? local.refusal : null;
  const errorMessage = local.key === identity ? local.error : null;
  const volume = useVolumeFormatter(projectUnits, unitDisplayOverrides);
  // A quantity without a unit of its own is in the project's, so nothing is known of it where that cannot be read (#14926).
  const volumeUnitUnknown = Number.isNaN(projectUnitSiScale(projectUnits, 'VOLUMEUNIT'));

  const drainRev = useSyncExternalStore(subscribeSceneDrain, sceneDrainRevision);
  void drainRev;
  const rawEntry = validEntry(cache, zoneSet);
  const entry = rawEntry && !isApportionmentDrainStale(rawEntry) ? rawEntry : null;
  const apportionment = entry?.byElement.get(globalId) ?? null;
  const cachedRefusal = entry?.refused.get(globalId) ?? null;

  const { breakdowns, unresolvedMemberUnit } = useMemo(() => {
    const unresolvedBasisNames = new Set<Exclude<VolumeBasis, 'mesh'>>();
    // The same canonical traversal chooses physical rows and unavailable-unit
    // notices. Previous zone output never claims a native declared basis.
    const declared = declaredVolumeBases(quantitySets.filter(set => !set.name.startsWith(ZONE_QUANTITY_SET_NAME_PREFIX)),
      quantityUnitCoverage?.status === 'unavailable' || volumeUnitUnknown ? null : volume.siScale, unresolvedBasisNames);
    return { breakdowns: apportionment ? allBasisBreakdowns(apportionment, declared) : null,
      unresolvedMemberUnit: unresolvedBasisNames.size > 0 };
  }, [apportionment, quantitySets, volume.siScale, volumeUnitUnknown, quantityUnitCoverage?.status]);

  const reason = cachedRefusal ?? refusal;
  const inheritedUnavailable = inheritedQuantityCoverage?.status === 'unavailable'
    ? <output className="block px-3 py-2 text-xs text-muted-foreground">{t('zonesPanel.volumeBreakdown.inheritedUnavailable', { reason: coverageReason(t, inheritedQuantityCoverage) })}</output> : null;

  const unitsUnavailable = quantityUnitCoverage?.status === 'unavailable' || unresolvedMemberUnit || volumeUnitUnknown
    ? <output className="block px-3 py-2 text-xs text-muted-foreground">{t('zonesPanel.volumeBreakdown.quantityUnitsUnavailable', { reason: unresolvedMemberUnit ? t('zonesPanel.volumeBreakdown.reason.unitUnresolved')
      : quantityUnitCoverage?.status === 'unavailable' ? coverageReason(t, quantityUnitCoverage)
        : t('zonesPanel.volumeBreakdown.reason.projectUnitUnresolved') })}</output> : null;

  if (!apportionment) {
    return (
      <div className="px-3 py-2 space-y-1">
        {inheritedUnavailable}
        {unitsUnavailable}
        {reason === 'no-geometry' && (
          <p className="text-xs text-muted-foreground flex items-center gap-1.5">
            <TriangleAlert className="h-3.5 w-3.5" /> {t('zonesPanel.volumeBreakdown.noGeometryMessage')}
          </p>
        )}
        {reason === 'unproved-solid' && (
          <p className="text-xs text-muted-foreground flex items-center gap-1.5">
            <TriangleAlert className="h-3.5 w-3.5" />
            {t('zonesPanel.volumeBreakdown.unprovedSolidMessage')}
          </p>
        )}
        {reason === 'rescaled-by-alignment' && (
          <p className="text-xs text-muted-foreground flex items-center gap-1.5">
            <TriangleAlert className="h-3.5 w-3.5" />
            {t('zonesPanel.volumeBreakdown.rescaledMessage')}
          </p>
        )}
        {/* A reason with no branch of its own must still SAY something: the
            Split button is suppressed by `reason` being truthy, so an
            unhandled one would render an empty box with no way forward. */}
        {reason !== null && !KNOWN_REFUSALS.has(reason) && (
          <p className="text-xs text-muted-foreground flex items-center gap-1.5">
            <TriangleAlert className="h-3.5 w-3.5" />
            {t('zonesPanel.volumeBreakdown.unknownReasonMessage', { reason })}
          </p>
        )}
        {errorMessage && (
          <p className="text-xs text-muted-foreground flex items-center gap-1.5">
            <TriangleAlert className="h-3.5 w-3.5" />
            {errorMessage}
          </p>
        )}
        {!reason && (
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            disabled={running}
            onClick={() => {
              if (runningRef.current) return;
              runningRef.current = true;
              setRunning(true);
              void computeElement(zoneSet, globalId).then(
                (result) => { setLocal({ key: identity, refusal: result.refusal, error: null }); },
                (error: unknown) => {
                  console.error('[zones] element apportionment failed', error);
                  setLocal({ key: identity, refusal: null, error: error instanceof Error ? error.message : String(error) });
                },
              ).finally(() => {
                runningRef.current = false;
                setRunning(false);
              });
            }}
          >
            <Scissors className="h-3.5 w-3.5 mr-1.5" /> {t('zonesPanel.volumeBreakdown.splitButton')}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="border-t">
      {inheritedUnavailable}
      {unitsUnavailable}
      {apportionment.overlapping && (
        <p className="px-3 pt-2 text-2xs text-warn flex items-center gap-1.5">
          <TriangleAlert className="h-3.5 w-3.5" />
          {t('zonesPanel.volumeBreakdown.overlapWarning')}
        </p>
      )}
      {breakdowns?.map((breakdown) => (
        <BasisRows key={breakdown.basis} breakdown={breakdown} format={volume.format} />
      ))}
      <p className="px-3 pb-2 text-2xs text-muted-foreground">{VOLUME_BASIS_LEGEND}</p>
    </div>
  );
}
