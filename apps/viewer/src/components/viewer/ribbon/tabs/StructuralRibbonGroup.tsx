/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ribbon · View › Structural (#10604): compacted into a single `Structural ▾`
 * menu so architectural models without analytical data do not lose ~200px of
 * ribbon width to disabled controls.
 *
 * Uses `aria-disabled` + an `onSelect` guard (never native Radix `disabled`)
 * so keyboard navigation visits every row and users/screen readers can inspect
 * the exact availability reason from `paletteAvailability`.
 */
import { useMemo, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { StructuralAnalytical, StructuralBoth, StructuralDerive, StructuralPhysical, StructuralSupports } from '@/icons';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useViewerStore } from '@/store';
import { useMutationDenialReason } from '@/hooks/useMutationDenialReason';
import { resolveModelId } from '@/lib/commands/modeling/workspace-target';
import { structuralGlyphsMasked, structuralGlyphsVisible } from '@/lib/visibility/structural-view';
import { paletteAvailability } from '../../palette-availability';
import { surfaceCommand, type SurfaceCommandId } from '../../surface-command-registry';
import { runSurfaceCommand } from '../../surface-command-run';
import { isSurfaceCommandAvailable } from '../../surface-command-features';
import { usePersistentToolHosts } from '../../PersistentToolHosts';
import { RibbonGroup, RibbonContentLargeButton } from '../primitives';

const IDS = ['vis:structural-both', 'vis:structural-analytical', 'vis:structural-physical', 'vis:structuralGlyphs', 'model:derive-structural'] as const;
type StructuralCommandId = typeof IDS[number] & SurfaceCommandId;

const MODE_ITEMS: ReadonlyArray<{
  mode: 'both' | 'analytical' | 'physical';
  commandId: Extract<StructuralCommandId, 'vis:structural-both' | 'vis:structural-analytical' | 'vis:structural-physical'>;
  Icon: React.ElementType;
}> = [
  { mode: 'both', commandId: 'vis:structural-both', Icon: StructuralBoth },
  { mode: 'analytical', commandId: 'vis:structural-analytical', Icon: StructuralAnalytical },
  { mode: 'physical', commandId: 'vis:structural-physical', Icon: StructuralPhysical },
];

/** Why each control cannot run now, or null; the palette's own availability rules. */
function useStructuralBlocks(): Record<StructuralCommandId, TranslationKey | null> {
  const hosts = usePersistentToolHosts();
  const inputs = useViewerStore(useShallow((s) => [s.models, s.ifcDataStore, s.mutationViews, s.mutationVersion,
    s.structuralViewMode, s.loading, s.collabRole, s.session, s.isMobile]));
  const writeDenial = useMutationDenialReason(useViewerStore((s) => resolveModelId(s, undefined)) ?? undefined);
  return useMemo(() => {
    const state = useViewerStore.getState();
    const out = {} as Record<StructuralCommandId, TranslationKey | null>;
    for (const id of IDS) {
      const availability = paletteAvailability(surfaceCommand(id, 'ribbon'), { surface: 'ribbon', ...hosts }, state);
      out[id] = availability.status === 'disabled' ? availability.reasonKey : null;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- inputs and writeDenial are change keys: paletteAvailability reads those fields from the getState() snapshot
  }, [inputs, hosts, writeDenial]);
}

export function StructuralRibbonGroup() {
  const { t } = useTranslation();
  const hosts = usePersistentToolHosts();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const mode = useViewerStore((s) => s.structuralViewMode ?? 'both');
  const glyphPreference = useViewerStore((s) => s.typeVisibility.structuralGlyphs);
  const blocks = useStructuralBlocks();

  const deriveCommand = surfaceCommand('model:derive-structural', 'ribbon');
  const deriveAvailable = isSurfaceCommandAvailable(deriveCommand);
  const glyphsCommand = surfaceCommand('vis:structuralGlyphs', 'ribbon');
  const glyphsAvailable = isSurfaceCommandAvailable(glyphsCommand);
  const modeCommands = MODE_ITEMS.map((item) => ({ ...item, command: surfaceCommand(item.commandId, 'ribbon') }))
    .filter(({ command }) => isSurfaceCommandAvailable(command));

  if (!deriveAvailable && !glyphsAvailable && modeCommands.length === 0) return null;

  const glyphsMasked = structuralGlyphsMasked({ structuralGlyphs: glyphPreference }, mode);
  const glyphsActive = structuralGlyphsVisible({ structuralGlyphs: glyphPreference }, mode);
  const deriveReason = blocks['model:derive-structural'];
  const glyphsReason = blocks['vis:structuralGlyphs'];

  return (
    <RibbonGroup label={t('ribbon.view.structuralGroup')}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <RibbonContentLargeButton
            ref={triggerRef}
            icon={StructuralBoth}
            contentLabel={t('ribbon.view.structuralGroup')}
            contentSource="registered"
            contentId="view:structural-menu"
            aria-label={t('ribbon.view.structuralGroup')}
            tooltip={t('ribbon.view.structuralMenuTooltip')}
            hasMenu
            badge={mode !== 'both' ? (
              <span aria-hidden="true" className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary ring-1 ring-background" />
            ) : undefined}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          {deriveAvailable && (
            <DropdownMenuItem
              data-command-id="model:derive-structural"
              aria-disabled={deriveReason ? true : undefined}
              data-unavailable-reason={deriveReason ?? undefined}
              title={deriveReason ? t(deriveReason) : t('ribbon.view.structural.deriveTooltip')}
              className={deriveReason ? 'flex-col items-start gap-0.5 text-xs' : 'gap-2 text-xs'}
              onSelect={(event) => {
                if (deriveReason) {
                  event.preventDefault();
                  return;
                }
                runSurfaceCommand(deriveCommand, {
                  surface: 'ribbon',
                  openStructuralDerivation: () => hosts.openStructuralDerivation?.(triggerRef.current),
                });
              }}
            >
              <span className={deriveReason ? 'flex items-center gap-2 opacity-50' : 'flex items-center gap-2'}>
                <StructuralDerive className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>{t(deriveCommand.ribbonLabelKey ?? deriveCommand.labelKey)}</span>
              </span>
              {deriveReason && <span className="pl-6 text-2xs text-muted-foreground">{t(deriveReason)}</span>}
            </DropdownMenuItem>
          )}

          {deriveAvailable && modeCommands.length > 0 && <DropdownMenuSeparator />}

          {modeCommands.length > 0 && (
            <DropdownMenuRadioGroup value={mode}>
              {modeCommands.map(({ mode: itemMode, commandId, Icon, command }) => {
                const reason = blocks[commandId];
                return (
                  <DropdownMenuRadioItem
                    key={commandId}
                    value={itemMode}
                    data-command-id={commandId}
                    aria-disabled={reason ? true : undefined}
                    data-unavailable-reason={reason ?? undefined}
                    title={reason ? t(reason) : command.ribbonTooltipKey ? t(command.ribbonTooltipKey) : undefined}
                    className={reason ? 'flex-col items-start gap-0.5 text-xs' : 'gap-2 text-xs'}
                    onSelect={(event) => {
                      if (reason) {
                        event.preventDefault();
                        return;
                      }
                      runSurfaceCommand(command, { surface: 'ribbon' });
                    }}
                  >
                    <span className={reason ? 'flex items-center gap-2 opacity-50' : 'flex items-center gap-2'}>
                      <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span>{t(command.ribbonLabelKey ?? command.labelKey)}</span>
                    </span>
                    {reason && <span className="text-2xs text-muted-foreground">{t(reason)}</span>}
                  </DropdownMenuRadioItem>
                );
              })}
            </DropdownMenuRadioGroup>
          )}

          {glyphsAvailable && (deriveAvailable || modeCommands.length > 0) && <DropdownMenuSeparator />}

          {glyphsAvailable && (
            <DropdownMenuCheckboxItem
              data-command-id="vis:structuralGlyphs"
              checked={glyphsActive}
              aria-disabled={glyphsReason ? true : undefined}
              data-unavailable-reason={glyphsReason ?? undefined}
              title={glyphsReason ? t(glyphsReason) : glyphsMasked ? t('ribbon.view.structuralGlyphsMaskedTooltip') : t('ribbon.view.structuralGlyphsTooltip')}
              className={glyphsReason ? 'flex-col items-start gap-0.5 text-xs' : 'gap-2 text-xs'}
              onSelect={(event) => {
                if (glyphsReason) {
                  event.preventDefault();
                  return;
                }
                runSurfaceCommand(glyphsCommand, { surface: 'ribbon' });
              }}
            >
              <span className={glyphsReason ? 'flex items-center gap-2 opacity-50' : 'flex items-center gap-2'}>
                <StructuralSupports className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>{t(glyphsCommand.ribbonLabelKey ?? glyphsCommand.labelKey)}</span>
              </span>
              {glyphsReason && <span className="text-2xs text-muted-foreground">{t(glyphsReason)}</span>}
            </DropdownMenuCheckboxItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </RibbonGroup>
  );
}
