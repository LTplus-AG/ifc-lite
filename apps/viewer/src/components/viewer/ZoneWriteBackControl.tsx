/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Get zone data out of the viewer" (issue #2508, item 3), in the panel that
 * authored the zones.
 *
 * Writes the set's assignment onto the elements as an IFC property set plus a
 * quantity set, so an export carries it. The names it writes are shown here
 * rather than only in a doc: whoever runs this is about to go looking for them
 * in another tool.
 *
 * The basis is a deliberate CHOICE, not a default that hides: a `net` breakdown
 * reconciles with the file's own NetVolume by construction, while `mesh` is the
 * one that was measured. #2199's convention says the tool labels rather than
 * decides, so both are offered and the name of the chosen one ends up in the
 * quantity set's name.
 */

import { useId, useMemo, useRef, useState } from 'react';
import { Box, FileOutput, Sheet, Undo2 } from 'lucide-react';
import { OccurrenceQuantityReadError } from '@ifc-lite/parser';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { useTranslation } from '@/i18n';
import { useMutationDenialReason } from '@/hooks/useMutationDenialReason';
import { useViewerStore, type ViewerState } from '@/store';
import { isMutationDenialReason, mutationDenialKey, mutationPermission, type MutationDenialReason } from '@/store/mutation-permission';
import { resolveEntityRef } from '@/store/resolveEntityRef';
import type { TranslationKey } from '@/i18n';
import { useZoneWriteBack, zonePropertySetNamesOnElement } from '@/hooks/useZoneWriteBack';
import { ensureZoneApportionmentAsync } from '@/hooks/zoneFacts';
import { recomputeZoneAssignmentsNow } from '@/hooks/useZoneAssignmentSync';
import { ModelShapesChangedError, ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { awaitZoneSceneReady } from '@/lib/zones/zone-stored-meshes';
import { useZoneSpatialZones } from '@/hooks/useZoneSpatialZones';
import { useZoneTableExport, type ZoneTableFormat } from '@/hooks/useZoneTableExport';
import { emitRefusalText } from '@/lib/zones/emit-spatial-zones';
import {
  zonePropertySetName,
  zoneQuantitySetName,
  zoneSetRevision,
  volumeBasisLabel,
  type VolumeBasis,
  type ZoneSet,
} from '@/lib/zones';

const BASES: readonly VolumeBasis[] = ['mesh', 'net', 'gross', 'unqualified'];

function denialForTargets(state: ViewerState, modelIds: ReadonlySet<string>): MutationDenialReason | null {
  let denial: MutationDenialReason | null = null;
  for (const modelId of modelIds) {
    const permission = mutationPermission(state, modelId);
    // A federated operation can still act on the writable models.
    if (permission.allowed) return null;
    denial ??= permission.reason;
  }
  return denial;
}

export function ZoneWriteBackControl({ zoneSet }: { zoneSet: ZoneSet }) {
  const { t } = useTranslation();
  const globalDenial = useMutationDenialReason();
  const assignments = useViewerStore(state => state.zoneAssignments);
  const views = useViewerStore(state => state.mutationViews);
  const models = useViewerStore(state => state.models);
  const targets = useMemo(() => {
    const assigned = new Set<string>(), write = new Set<string>(), members = new Set<string>();
    for (const [globalId, record] of assignments) {
      const { modelId, expressId } = resolveEntityRef(globalId);
      assigned.add(modelId);
      if (record[zoneSet.id]?.touchedZoneIds.length) {
        write.add(modelId);
        members.add(modelId);
      } else {
        const view = views.get(modelId);
        if (view?.hasChanges(expressId) && zonePropertySetNamesOnElement(view, expressId, zoneSet.id).length > 0) {
          // A member that left this set may still need its prior write swept.
          write.add(modelId);
        }
      }
    }
    const withViews = (ids: ReadonlySet<string>) => new Set([...ids, ...views.keys()]);
    return { write, removeProperties: withViews(assigned), emit: withViews(members), removeZones: new Set(views.keys()) };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- resolveEntityRef maps a global id through the live models, so loading or removing one changes the targets
  }, [assignments, views, models, zoneSet.id]);
  const writeDenial = useViewerStore(state => globalDenial ?? denialForTargets(state, targets.write));
  const removePropertiesDenial = useViewerStore(state => globalDenial ?? denialForTargets(state, targets.removeProperties));
  const emitDenial = useViewerStore(state => globalDenial ?? denialForTargets(state, targets.emit));
  const removeZonesDenial = useViewerStore(state => globalDenial ?? denialForTargets(state, targets.removeZones));
  const messageFor = (reason: MutationDenialReason | null) => reason ? t(mutationDenialKey(reason)) : undefined;
  const reportMutationDenial = (reason: string | null, roleMessage: TranslationKey): boolean => {
    if (!reason || !isMutationDenialReason(reason)) return false;
    toast.error(t(reason === 'collab-role' ? roleMessage : mutationDenialKey(reason)));
    return true;
  };
  const denialMessage = messageFor(globalDenial ?? writeDenial ?? removePropertiesDenial ?? emitDenial ?? removeZonesDenial);
  const denialId = useId();
  const [basis, setBasis] = useState<VolumeBasis>('mesh');
  const { write, remove } = useZoneWriteBack();
  const { emit: emitZones, remove: removeZones } = useZoneSpatialZones();
  const { exportTable } = useZoneTableExport();
  // A table export gathers every element and may recompute the apportionment,
  // so a second click while the first runs pays for two full gathers and
  // downloads the same file twice.
  //
  // A REF as well as the state, and the ref is what guards: state has not
  // re-rendered yet in the tick the first click starts, so a double click would
  // pass a state-only check and disable a button that is already too late. The
  // state exists only to say so in the UI. Same pairing, for the same reason,
  // as the geometry export in `ZonesPanel`.
  const exportingTableRef = useRef(false);
  const [exportingTable, setExportingTable] = useState<ZoneTableFormat | null>(null);
  const writingRef = useRef(false);
  const [writing, setWriting] = useState(false);

  const runTableExport = async (format: ZoneTableFormat) => {
    if (exportingTableRef.current) return;
    exportingTableRef.current = true;
    setExportingTable(format);
    try {
      const result = await exportTable(zoneSet, basis, format);
      if (result.blocked === 'no-members') {
        toast.info(t('zonesPanel.writeBack.noMembersTableMessage'));
        return;
      }
      // Said rather than left to be discovered by summing a column.
      toast.success(
        result.unmeasured > 0
          ? t('zonesPanel.writeBack.tableExportSuccessUnmeasured', {
              rows: result.rows.toLocaleString(),
              elements: result.elements.toLocaleString(),
              unmeasured: result.unmeasured.toLocaleString(),
            })
          : t('zonesPanel.writeBack.tableExportSuccess', {
              rows: result.rows.toLocaleString(),
              elements: result.elements.toLocaleString(),
            }),
      );
    } catch (error) {
      // Parquet loads its wasm writer on demand, so this is the one export here
      // that can fail for a reason outside the model.
      console.error('[zones] table export failed', error);
      toast.error(t('zonesPanel.writeBack.tableExportError', { message: error instanceof Error ? error.message : 'unknown error' }));
    } finally {
      // In a `finally` so a Parquet writer that fails to load does not leave
      // both buttons dead for the rest of the session.
      exportingTableRef.current = false;
      setExportingTable(null);
    }
  };

  return (
    <div className="space-y-1 rounded border-t pt-1.5">
      <div className="flex items-center gap-1">
        <Select value={basis} onValueChange={(v) => setBasis(v as VolumeBasis)}>
          <SelectTrigger className="h-6 w-26 text-2xs" aria-label={t('zonesPanel.writeBack.volumeBasisAriaLabel')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BASES.map((b) => (
              <SelectItem key={b} value={b} className="text-2xs">{volumeBasisLabel(b)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          size="sm"
          className="h-6 flex-1 text-2xs"
          disabled={!!writeDenial || writing}
          aria-describedby={writeDenial ? denialId : undefined}
          title={messageFor(writeDenial) ?? t('zonesPanel.writeBack.writeButtonTitle', { psetName: zonePropertySetName(zoneSet.name) })}
          onClick={() => {
            if (writingRef.current) return;
            writingRef.current = true;
            setWriting(true);
            const beforeRev = zoneSetRevision(zoneSet);
            const beforeName = zoneSet.name;
            void (async () => {
              let result: ReturnType<typeof write>;
              try {
                await awaitZoneSceneReady(recomputeZoneAssignmentsNow);
                const before = useViewerStore.getState();
                await ensureZoneApportionmentAsync(zoneSet);
                const after = useViewerStore.getState();
                const liveSet = after.zoneSets.find((s) => s.id === zoneSet.id);
                if (
                  !liveSet
                  || liveSet.name !== beforeName
                  || zoneSetRevision(liveSet) !== beforeRev
                  || after.zoneAssignments !== before.zoneAssignments
                  || after.models !== before.models
                  || after.modelPlacement.revision !== before.modelPlacement.revision
                  || after.geometryContentVersion !== before.geometryContentVersion
                  || after.mutationVersion !== before.mutationVersion
                ) {
                  throw new ModelShapesChangedError({
                    id: after.models.keys().next().value ?? before.models.keys().next().value ?? '',
                    name: zoneSet.name,
                  });
                }
                result = write(liveSet, basis);
              } catch (error) {
                if (error instanceof ModelShapesUnreadableError) {
                  toast.error(error.message);
                  return;
                }
                if (error instanceof OccurrenceQuantityReadError) {
                  toast.error(t('properties.panel.occurrenceUnavailable', { reason: error.message }));
                  return;
                }
                console.error('[zones] write-back failed', error);
                toast.error(error instanceof Error ? error.message : String(error));
                return;
              } finally {
                writingRef.current = false;
                setWriting(false);
              }
              if (reportMutationDenial(result.blocked, 'zonesPanel.writeBack.collabReadOnlyWrite')) return;
              if (result.blocked === 'duplicate-set-name') {
                // Both set names carry the display name, so two sets sharing one
                // would write to the same place and each would clear the other's
                // numbers. Renaming is the user's call, not this run's.
                toast.error(t('zonesPanel.writeBack.duplicateSetNameWrite', { name: zoneSet.name }));
                return;
              }
              if (result.summary.written === 0) {
                toast.info(t('zonesPanel.writeBack.noMembersWrite'));
                return;
              }
              const { written, withVolumes, refused } = result.summary;
              toast.success(
                refused > 0
                  ? t('zonesPanel.writeBack.writeSuccessRefused', {
                      written: written.toLocaleString(),
                      withVolumes: withVolumes.toLocaleString(),
                      refused: refused.toLocaleString(),
                    })
                  : t('zonesPanel.writeBack.writeSuccess', {
                      written: written.toLocaleString(),
                      withVolumes: withVolumes.toLocaleString(),
                    }),
              );
            })();
          }}
        >
          <FileOutput className="h-3 w-3 mr-1" />
          {t('zonesPanel.writeBack.writeButtonLabel')}
        </Button>
        <IconButton
          label={t('zonesPanel.writeBack.removePropsAriaLabel')}
          tooltip={messageFor(removePropertiesDenial) ?? t('zonesPanel.writeBack.removePropsTitle', { psetName: zonePropertySetName(zoneSet.name) })}
          disabled={!!removePropertiesDenial}
          {...(removePropertiesDenial ? { 'aria-describedby': denialId } : {})}
          className="h-6 w-6"
          onClick={() => {
            let result: ReturnType<typeof remove>;
            try {
              result = remove(zoneSet);
            } catch (error) {
              if (!(error instanceof OccurrenceQuantityReadError)) throw error;
              toast.error(t('properties.panel.occurrenceUnavailable', { reason: error.message }));
              return;
            }
            const { removed, blocked } = result;
            if (reportMutationDenial(blocked, 'zonesPanel.writeBack.collabReadOnlyRemove')) return;
            if (blocked === 'duplicate-set-name') {
              toast.error(t('zonesPanel.writeBack.duplicateSetNameRemove', { name: zoneSet.name }));
              return;
            }
            if (removed === 0) toast.info(t('zonesPanel.writeBack.nothingToRemove'));
            else toast.success(t('zonesPanel.writeBack.removeSuccess', { removed: removed.toLocaleString() }));
          }}
        >
          <Undo2 className="h-3 w-3" />
        </IconButton>
      </div>
      {/* Named here because the next place these are looked for is another
          tool's property browser, not this panel. */}
      <p className="text-2xs text-muted-foreground leading-snug break-words">
        {zonePropertySetName(zoneSet.name)} · {zoneQuantitySetName(zoneSet.name, basis)}
      </p>
      {/* The direct answer to #1763's "manual work in Excel": one row per
          (element, zone), which pivots without unpivoting first. */}
      <div className="flex items-center gap-1">
        {(['csv', 'parquet'] as const).map((format) => (
          <Button
            key={format}
            variant="outline"
            size="sm"
            className="h-6 flex-1 text-2xs"
            disabled={exportingTable !== null}
            title={t('zonesPanel.writeBack.downloadTableTitle', { format: format.toUpperCase() })}
            onClick={() => { void runTableExport(format); }}
          >
            <Sheet className="h-3 w-3 mr-1" />
            {exportingTable === format ? t('zonesPanel.writeBack.buildingLabel') : format.toUpperCase()}
          </Button>
        ))}
      </div>
      <div className="flex items-center gap-1">
        <Button
          variant="outline"
          size="sm"
          className="h-6 flex-1 text-2xs"
          disabled={!!emitDenial}
          aria-describedby={emitDenial ? denialId : undefined}
          title={messageFor(emitDenial) ?? t('zonesPanel.writeBack.emitZonesTitle')}
          onClick={() => {
            const result = emitZones(zoneSet);
            if (reportMutationDenial(result.blocked, 'zonesPanel.writeBack.collabReadOnlyEmit')) return;
            if (result.blocked === 'no-members') {
              toast.info(
                result.staleRemoved > 0
                  ? t('zonesPanel.writeBack.staleRemovedOnly', { staleRemoved: result.staleRemoved.toLocaleString() })
                  : t('zonesPanel.writeBack.noMembersEmit'),
              );
              return;
            }
            if (result.blocked === 'duplicate-set-name') {
              // The set's name is what identifies its zones in the FILE, so two
              // sets sharing one would each delete the other's on the next run.
              toast.error(t('zonesPanel.writeBack.duplicateSetNameEmit', { name: zoneSet.name }));
              return;
            }
            const written = result.models.filter((m) => m.zonesEmitted > 0);
            // Every refused model is named, rather than folded into a count: in
            // a federation the answer "which file did NOT get the zones" is the
            // one the user has to act on.
            const refused = result.models.filter((m) => m.refusal);
            for (const model of refused) {
              toast.error(emitRefusalText(model.refusal as NonNullable<typeof model.refusal>, model.modelName));
            }
            if (written.length === 0) {
              // A model with no parsed store is skipped without a refusal, so
              // without this the click produces no feedback at all.
              if (refused.length === 0) toast.info(t('zonesPanel.writeBack.noModelForZones'));
              return;
            }
            const zones = written.reduce((sum, m) => sum + m.zonesEmitted, 0);
            const elements = written.reduce((sum, m) => sum + m.elementsReferenced, 0);
            const replaced = written.reduce((sum, m) => sum + m.zonesReplaced, 0);
            const successKey: TranslationKey = replaced > 0 && result.staleRemoved > 0
              ? 'zonesPanel.writeBack.emitSuccessReplacedStale'
              : replaced > 0
                ? 'zonesPanel.writeBack.emitSuccessReplaced'
                : result.staleRemoved > 0
                  ? 'zonesPanel.writeBack.emitSuccessStale'
                  : 'zonesPanel.writeBack.emitSuccess';
            toast.success(
              t(successKey, {
                zones: zones.toLocaleString(),
                models: written.length,
                elements: elements.toLocaleString(),
                replaced: replaced.toLocaleString(),
                staleRemoved: result.staleRemoved.toLocaleString(),
              }),
            );
          }}
        >
          <Box className="h-3 w-3 mr-1" />
          {t('zonesPanel.writeBack.emitZonesLabel')}
        </Button>
        <IconButton
          label={t('zonesPanel.writeBack.removeEmittedAriaLabel')}
          tooltip={messageFor(removeZonesDenial) ?? t('zonesPanel.writeBack.removeEmittedTitle')}
          disabled={!!removeZonesDenial}
          {...(removeZonesDenial ? { 'aria-describedby': denialId } : {})}
          className="h-6 w-6"
          onClick={() => {
            const { removed, blocked } = removeZones(zoneSet);
            if (reportMutationDenial(blocked, 'zonesPanel.writeBack.collabReadOnlyRemove')) return;
            if (blocked === 'duplicate-set-name') {
              toast.error(t('zonesPanel.writeBack.duplicateSetNameRemove', { name: zoneSet.name }));
              return;
            }
            if (removed === 0) toast.info(t('zonesPanel.writeBack.removeEmittedNone'));
            else toast.success(t('zonesPanel.writeBack.removeEmittedSuccess', { removed: removed.toLocaleString() }));
          }}
        >
          <Undo2 className="h-3 w-3" />
        </IconButton>
      </div>
      {denialMessage && <output id={denialId} className="block text-2xs text-muted-foreground">{denialMessage}</output>}
    </div>
  );
}
