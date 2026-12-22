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
import { PlainButton } from '@/components/ui/plain-button';
import type { ExportSurface } from '@/lib/analytics-export-events';
import type { CsvExportType, ExportCommandId, ExportDialogComponent } from './toolbar/export-commands';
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
function AutoOpenTrigger({
  ref,
  returnFocusTo,
  ...props
}: React.ComponentProps<'button'> & { returnFocusTo?: HTMLElement | null; 'data-state'?: string }) {
  const own = useRef<HTMLButtonElement | null>(null);
  const clicked = useRef(false);
  const wasOpen = useRef(false);
  const dataState = props['data-state'];
  const isOpen = props['aria-expanded'] === true || props['aria-expanded'] === 'true' || dataState === 'open';
  useEffect(() => {
    if (clicked.current || !own.current) return;
    clicked.current = true;
    own.current.click();
  }, []);
  useEffect(() => {
    if (isOpen) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current || !returnFocusTo?.isConnected) return;
    wasOpen.current = false;
    const frameId = requestAnimationFrame(() => {
      if (returnFocusTo.isConnected) returnFocusTo.focus();
    });
    return () => cancelAnimationFrame(frameId);
  }, [isOpen, returnFocusTo]);
  return (
    <PlainButton
      {...props}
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

export function useExportRunner(surface: ExportSurface = 'palette') {
  const { t } = useTranslation();
  const {
    ifcDataStore, commands, handleExportCSV, runExportAction, extensionExporters, extensionExportRunning, runExtensionExporter,
  } = useExportCommands(surface);
  // `nonce` remounts the dialog so a repeat request opens it again.
  const [requested, setRequested] = useState<{
    Dialog: ExportDialogComponent;
    nonce: number;
    returnFocusTo?: HTMLElement | null;
  } | null>(null);

  const runExport = useCallback((request: ExportRequest, returnFocusTo?: HTMLElement | null) => {
    if (request.id === 'extension') {
      if (extensionExportRunning) toast.info(t('commandPalette.extension.busy'));
      else void runExtensionExporter(request.key);
      return;
    }
    const resolved = commands.find(({ command }) => command.id === request.id);
    if (!resolved) throw new Error(`Unregistered export command: ${request.id}`);
    // The toolbars disable these rows; the palette cannot, so it says why instead.
    // CSV also needs source bytes: `handleExportCSV` returns silently without them.
    const noCsvSource = request.id === 'csv' && !(ifcDataStore && ifcDataStore.source.byteLength > 0);
    if (resolved.disabled || noCsvSource) {
      toast.info(t(resolved.disabledReasonKey ?? 'commandPalette.export.unavailable'));
      return;
    }
    const { command } = resolved;
    if (command.kind === 'dialog') {
      const { Dialog } = command;
      setRequested((prev) => ({ Dialog, nonce: (prev?.nonce ?? 0) + 1, returnFocusTo }));
    } else if (command.kind === 'table-menu') {
      if (request.id === 'csv') void handleExportCSV(request.table);
    } else {
      runExportAction(command.action);
    }
  }, [ifcDataStore, commands, handleExportCSV, runExportAction, extensionExportRunning, runExtensionExporter, t]);

  const dialog = requested
    ? (
      <requested.Dialog
        key={requested.nonce}
        surface={surface}
        trigger={<AutoOpenTrigger hidden returnFocusTo={requested.returnFocusTo} />}
      />
    )
    : null;

  return { runExport, dialog, extensionExporters };
}
