/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `FlavorMergeDialog` — UI for the three-way flavor merge.
 *
 * The user opens this from the Flavor dialog or by importing an `.iflv`
 * with the "merge" strategy. We:
 *
 *   1. Pick "ours" (defaults to the currently-active flavor) and
 *      "theirs" (the incoming flavor).
 *   2. Call `mergeFlavors(base, theirs, ours)`. The base is whichever
 *      stored ancestor the import previewed — for the import-merge
 *      path it's the imported flavor's `id` matched in storage (best
 *      effort; otherwise we use `ours` as the base, which means
 *      conflicts surface as "their changes vs current").
 *   3. Render each `MergeConflict` with a chooser
 *      (theirs / ours / base) and apply the user's selection to the
 *      merged result before saving.
 *   4. Save the merged flavor as a new id (`<their-id>.merge-<ts>`)
 *      so neither input is overwritten silently.
 *
 * Phase 3 T13. Spec: docs/architecture/ai-customization/05-flavors-and-sharing.md §5.
 */

import { useEffect, useMemo, useState } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { Check, GitMerge, X } from 'lucide-react';
import {
  flavorMergedId,
  mergeFlavors,
  type Flavor,
  type MergeConflict,
  type MergeResult,
} from '@ifc-lite/extensions';
import { PlainButton } from '@/components/ui/plain-button';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useExtensionHost } from '@/sdk/ExtensionHostProvider';
import { toast } from '@/components/ui/toast';
import { useTranslation, type UseTranslationResult } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { localizedFlavorName } from './localized-flavor-metadata';
import { applyMergeChoice, emptyAncestorFlavor, type ConflictResolution } from './flavor-merge-choice';

interface FlavorMergeDialogProps {
  open: boolean;
  /** The flavor being merged IN. */
  theirs: Flavor | null;
  onClose: () => void;
  /** Called after a successful merge so the parent can refresh. */
  onMerged?: (merged: Flavor) => void;
}

export function FlavorMergeDialog({ open, theirs, onClose, onMerged }: FlavorMergeDialogProps) {
  const { t, locale } = useTranslation();
  const host = useExtensionHost();
  const [ours, setOurs] = useState<Flavor | null>(null);
  const [base, setBase] = useState<Flavor | null>(null);
  const [loading, setLoading] = useState(Boolean(open && theirs));
  const [busy, setBusy] = useState(false);
  const [resolutions, setResolutions] = useState<Record<string, ConflictResolution>>({});

  if (useChanged([open, theirs, host])) {
    setOurs(null);
    setBase(null);
    setResolutions({});
    setLoading(Boolean(open && theirs));
  }

  // Resolve "ours" = active flavor, "base" = stored copy of their id if
  // present (otherwise synthesize an empty ancestor so their additions and our
  // settings/extensions both surface as distinct changes rather than collapsing
  // base into ours).
  useEffect(() => {
    if (!open || !theirs) return;
    let cancelled = false;
    void (async () => {
      try {
        const active = await host.flavors.getActive();
        const list = await host.flavors.list();
        const stored = list.find((f) => f.id === theirs.id);
        if (cancelled) return;
        setOurs(active ?? null);
        setBase(stored ?? (active ? emptyAncestorFlavor(active) : null));
      } catch (err) {
        if (!cancelled) {
          toast.error(t('extensionsFlavors.flavorMergeDialog.toast.failed', {
            error: err instanceof Error ? err.message : String(err),
          }));
          setOurs(null);
          setBase(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, theirs, host, t]);

  const mergeResult = useMemo<MergeResult | null>(() => {
    if (!theirs || !ours || !base) return null;
    return mergeFlavors(base, theirs, ours);
  }, [theirs, ours, base]);

  const conflictKey = (c: MergeConflict): string => `${c.kind}:${c.key}`;

  const handleApply = async () => {
    if (!mergeResult || !theirs || !ours || !base) return;
    setBusy(true);
    try {
      // Deep clone so applyMergeChoice mutations on inner arrays
      // don't reach back into the memoised mergeResult.
      // Preserve active local layout only when neither base nor incoming defines layout state.
      const preserveOursLayout =
        Object.keys(base.layout?.state ?? {}).length === 0
        && Object.keys(theirs.layout?.state ?? {}).length === 0
        && Object.keys(ours.layout?.state ?? {}).length > 0;
      const merged: Flavor = {
        ...mergeResult.merged,
        layout: preserveOursLayout ? ours.layout : mergeResult.merged.layout,
        extensions: [...mergeResult.merged.extensions],
        lenses: [...mergeResult.merged.lenses],
        savedQueries: [...mergeResult.merged.savedQueries],
        keybindings: [...mergeResult.merged.keybindings],
        settings: { ...mergeResult.merged.settings },
      };
      for (const conflict of mergeResult.conflicts) {
        const choice = resolutions[conflictKey(conflict)];
        if (choice) applyMergeChoice(merged, conflict, choice, theirs, ours, base);
      }
      merged.id = flavorMergedId(theirs.id);
      merged.updatedAt = new Date().toISOString();
      await host.flavors.put(merged, 'three-way merge');
      toast.success(t('extensionsFlavors.flavorMergeDialog.toast.merged', { id: merged.id }));
      onMerged?.(merged);
      onClose();
    } catch (err) {
      toast.error(t('extensionsFlavors.flavorMergeDialog.toast.failed', {
        error: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setBusy(false);
    }
  };

  if (!theirs) return null;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <GitMerge className="h-4 w-4" />
            {t('extensionsFlavors.flavorMergeDialog.title')}
          </DialogTitle>
        </DialogHeader>

        {loading ? (
          <div className="text-sm text-muted-foreground">
            {t('extensionsFlavors.flavorMergeDialog.computing')}
          </div>
        ) : !ours || !base ? (
          <div className="text-sm text-muted-foreground">
            {t('extensionsFlavors.flavorMergeDialog.noActiveFlavor')}
          </div>
        ) : !mergeResult ? (
          <div className="text-sm text-muted-foreground">
            {t('extensionsFlavors.flavorMergeDialog.computing')}
          </div>
        ) : mergeResult.conflicts.length === 0 ? (
          <div className="space-y-3">
            <div className="text-sm">
              {t('extensionsFlavors.flavorMergeDialog.cleanMerge', {
                theirs: localizedFlavorName(theirs, t),
                ours: localizedFlavorName(ours, t),
              })}
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
                {t('common.cancel')}
              </Button>
              <Button size="sm" onClick={() => void handleApply()} disabled={busy}>
                <Check className="mr-1 h-3.5 w-3.5" />
                {t('extensionsFlavors.flavorMergeDialog.saveButton')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="text-xs text-muted-foreground">
              {t('extensionsFlavors.flavorMergeDialog.conflictSummary', {
                count: mergeResult.conflicts.length,
                countDisplay: formatLocaleNumber(locale, mergeResult.conflicts.length),
                theirs: localizedFlavorName(theirs, t),
                ours: localizedFlavorName(ours, t),
              })}
            </div>

            <ul className="divide-y border rounded max-h-105 overflow-y-auto">
              {mergeResult.conflicts.map((conflict) => {
                const key = conflictKey(conflict);
                const choice = resolutions[key]
                  ?? (conflict.kind === 'extension_capabilities' || conflict.kind === 'extension_version' ? undefined : 'ours');
                const hasBase = conflict.base !== undefined;
                const conflictKind = localizedMergeConflictKind(conflict.kind, t);
                return (
                  <li key={key} className="px-3 py-2 space-y-1.5">
                    <div className="flex items-center gap-2 text-xs">
                      <code className="font-mono uppercase text-xs bg-muted rounded px-1.5 py-0.5">
                        {conflictKind}
                      </code>
                      <span className="font-mono text-xs break-all">{conflict.key}</span>
                    </div>
                    <div
                      className={`grid gap-2 text-xs ${hasBase ? 'grid-cols-3' : 'grid-cols-2'}`}
                      role="radiogroup"
                      aria-label={t('extensionsFlavors.flavorMergeDialog.resolveAriaLabel', {
                        kind: conflictKind,
                        key: conflict.key,
                      })}
                    >
                      <ResolutionChip
                        label={t('extensionsFlavors.flavorMergeDialog.theirsLabel')}
                        value={conflict.theirs}
                        active={choice === 'theirs'}
                        onClick={() => setResolutions((r) => ({ ...r, [key]: 'theirs' }))}
                      />
                      <ResolutionChip
                        label={t('extensionsFlavors.flavorMergeDialog.oursLabel')}
                        value={conflict.ours}
                        active={choice === 'ours'}
                        onClick={() => setResolutions((r) => ({ ...r, [key]: 'ours' }))}
                      />
                      {conflict.base !== undefined && (
                        <ResolutionChip
                          label={t('extensionsFlavors.flavorMergeDialog.baseLabel')}
                          value={conflict.base}
                          active={choice === 'base'}
                          onClick={() => setResolutions((r) => ({ ...r, [key]: 'base' }))}
                        />
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
                <X className="mr-1 h-3.5 w-3.5" />
                {t('common.cancel')}
              </Button>
              <Button size="sm" onClick={() => void handleApply()} disabled={busy}>
                <Check className="mr-1 h-3.5 w-3.5" />
                {t('extensionsFlavors.flavorMergeDialog.saveButton')}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function localizedMergeConflictKind(
  kind: MergeConflict['kind'],
  t: UseTranslationResult['t'],
): string {
  switch (kind) {
    case 'extension_version':
      return t('extensionsFlavors.flavorMergeDialog.conflictKind.extensionVersion');
    case 'extension_capabilities':
      return t('extensionsFlavors.flavorMergeDialog.conflictKind.extensionCapabilities');
    case 'lens':
      return t('extensionsFlavors.flavorMergeDialog.conflictKind.lens');
    case 'saved_query':
      return t('extensionsFlavors.flavorMergeDialog.conflictKind.savedQuery');
    case 'keybinding':
      return t('extensionsFlavors.flavorMergeDialog.conflictKind.keybinding');
    case 'setting':
      return t('extensionsFlavors.flavorMergeDialog.conflictKind.setting');
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

function ResolutionChip({
  label,
  value,
  active,
  onClick,
}: {
  label: string;
  value: unknown;
  active: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  return (
    // The styled rich-content choice participates in the dialog's radio group.
    // eslint-disable-next-line jsx-a11y/prefer-tag-over-role
    <PlainButton role="radio"
      onClick={onClick}
      aria-checked={active}
      aria-label={t('extensionsFlavors.flavorMergeDialog.pickAriaLabel', { label })}
      className={`text-left rounded border px-2 py-1.5 transition-colors ${
        active
          ? 'border-primary bg-primary/10'
          : 'border-muted bg-muted/30 hover:bg-muted/50'
      }`}
    >
      <div className="text-xs uppercase tracking-wide font-semibold text-muted-foreground">
        {label}
      </div>
      <div className="font-mono text-xs mt-0.5 break-all line-clamp-3">
        {formatValue(value)}
      </div>
    </PlainButton>
  );
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return '(unserialisable)';
  }
}
