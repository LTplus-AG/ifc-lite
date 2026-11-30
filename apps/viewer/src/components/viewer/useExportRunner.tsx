/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Export dispatch for the surfaces that close before an export's dialog opens:
 * the command palette (#5601) and the mobile overflow menu (#5842). Their rows
 * are built from `toolbar/export-commands.ts` (`commandPaletteExports.ts`),
 * and this hook runs them through the SAME handlers and dialogs the ribbon
 * uses — `useExportCommands` for the one-click and CSV
 * exports, the registry's own `Dialog` component for everything with
 * options — so neither surface has an export implementation of its own.
 *
 * Dialog formats own their open state behind a `trigger` element (see
 * `ExportDialogComponent`), exactly as `RibbonExportGroup` mounts them.
 * A palette or menu closes as soon as a row
 * runs, so it cannot host that trigger itself: the surface renders `dialog`
 * outside its own popup (so it outlives the popup closing) and the trigger is
 * a hidden button that clicks itself once on mount — the same `DialogTrigger`
 * path a toolbar click takes, with no second way in.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from '@/i18n';
import { toast } from '@/components/ui/toast';
import type { ExportSurface } from '@/lib/analytics-export-events';
import type { CsvExportType, ExportCommandId, ExportDialogComponent } from './toolbar/export-commands';
import { useViewerStore, type ViewerState } from '@/store';
import { useExportCommands } from './toolbar/useExportCommands';

/**
 * One export row's request: CSV names its table, an extension exporter
 * its `<extensionId>:<exporterId>` key, every other format is just its id.
 */
export type ExportRequest =
  | { id: 'csv'; table: CsvExportType }
  | { id: 'extension'; key: string }
  | { id: Exclude<ExportCommandId, 'csv'> };

/**
 * A `DialogTrigger asChild` target that opens its dialog on mount. Radix
 * merges its `onClick`/`ref`/aria props onto this button, so the click below
 * is the dialog's ordinary trigger path. That click TOGGLES the dialog, so it
 * must fire once: Strict Mode replays mount effects in development, and a
 * second click would close the dialog it just opened.
 */
function AutoOpenTrigger({ ref, ...props }: React.ComponentProps<'button'>) {
  const own = useRef<HTMLButtonElement | null>(null);
  const clicked = useRef(false);
  useEffect(() => {
    if (clicked.current || !own.current) return;
    clicked.current = true;
    own.current.click();
  }, []);
  return (
    <button
      {...props}
      type="button"
      hidden
      tabIndex={-1}
      ref={(node) => {
        own.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
      }}
    />
  );
}

/** One id per legacy single-model load (its `geometryResult` object), so a legacy reopen reads as another model. */
const legacyLoads = new WeakMap<object, number>();
let legacyLoadCount = 0;
function legacyId(geometry: object): string {
  let id = legacyLoads.get(geometry);
  if (id === undefined) { id = ++legacyLoadCount; legacyLoads.set(geometry, id); }
  return `legacy:${id}`;
}
/** The loaded models' ids (`legacy:<n>`: the single-model store, per load) as one primitive: no store object reaches this hook's render scope. */
export const selectModelIds = (s: ViewerState): string => (s.models.size === 0 && s.geometryResult ? legacyId(s.geometryResult) : [...s.models.keys()].join('\n'));
const overlaps = (a: string, b: string): boolean => { const ids = new Set(a.split('\n')); return b.split('\n').some((id) => id !== '' && ids.has(id)); };

export function useExportRunner(surface: ExportSurface = 'palette') {
  const { t } = useTranslation();
  const {
    commands, handleExportCSV, runExportAction, extensionExporters, extensionExportRunning, runExtensionExporter,
  } = useExportCommands(surface);
  // `nonce` remounts the dialog so a repeat request opens it again.
  const [requested, setRequested] = useState<{ Dialog: ExportDialogComponent; nonce: number; over: string } | null>(null);
  // A dialog stays mounted, closed, after its export, and its render keeps the model it exported (#12073): once
  // none of the models it was opened over is loaded (a reopen, a reset), it goes.
  const modelIds = useViewerStore(selectModelIds);
  const stale = requested !== null && requested.over !== '' && !overlaps(requested.over, modelIds);
  // A stale request is dropped for good: a model loaded later under one of its ids must not bring the old dialog back.
  useEffect(() => { if (stale) setRequested(null); }, [stale]);

  const runExport = useCallback((request: ExportRequest) => {
    if (request.id === 'extension') {
      if (extensionExportRunning) toast.info(t('commandPalette.extension.busy'));
      else void runExtensionExporter(request.key);
      return;
    }
    const resolved = commands.find(({ command }) => command.id === request.id);
    if (!resolved) throw new Error(`Unregistered export command: ${request.id}`);
    // The toolbars disable these rows; the palette cannot, so it says why instead.
    // CSV also needs source bytes: `handleExportCSV` returns silently without them.
    const noCsvSource = request.id === 'csv' && !useViewerStore.getState().ifcDataStore?.source?.byteLength;
    if (resolved.disabled || noCsvSource) {
      toast.info(t(resolved.disabledReasonKey ?? 'commandPalette.export.unavailable'));
      return;
    }
    const { command } = resolved;
    if (command.kind === 'dialog') {
      const { Dialog } = command;
      setRequested((prev) => ({ Dialog, nonce: (prev?.nonce ?? 0) + 1, over: selectModelIds(useViewerStore.getState()) }));
    } else if (command.kind === 'table-menu') {
      if (request.id === 'csv') void handleExportCSV(request.table);
    } else {
      runExportAction(command.action);
    }
  }, [commands, handleExportCSV, runExportAction, extensionExportRunning, runExtensionExporter, t]);

  const dialog = requested && !stale
    ? <requested.Dialog key={requested.nonce} surface={surface} trigger={<AutoOpenTrigger />} />
    : null;

  return { runExport, dialog, extensionExporters };
}
