/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Save/reopen a portable federation setup (#3930).
 *
 * Mounted once from `useFileCommands` (same pattern as `ShareDialog`), so it
 * is reachable from the command palette regardless of which ribbon tab is
 * active. Two hidden `<input type="file">`s drive the two-step "open" flow
 * (pick the saved `.federation.json`, then pick the local model files to
 * match against it); the review step never applies anything silently — every
 * slot is shown as matched, mismatched (same name, different content/size),
 * or missing before the user confirms.
 *
 * Also mounts `ModelTagsCommand` (#4215): the palette's "Model Tags" entry,
 * the tag editor for a one-model session - the tags travel in this file.
 */

import { isFeatureEnabled } from '@/lib/features';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, Anchor, Check, FileWarning } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { shownRefusal } from '@/lib/refusal';
import { useFederationSetup, type FederationSetupSnapshot } from '@/hooks/useFederationSetup';
import { useViewerStore } from '@/store';
import {
  parseFederationSetupFile,
  type FederationSetupFile,
  type FederationSetupSlotMatch,
} from '@/lib/federation/federationSetupFile';
import { ModelTagsCommand } from './ModelTagsCommand';

const EVENT_SAVE = 'ifc-lite:save-federation-setup';
const EVENT_OPEN = 'ifc-lite:open-federation-setup';

function confidenceBadge(match: FederationSetupSlotMatch): { labelKey: TranslationKey; icon: typeof Check; tone: string } {
  switch (match.confidence) {
    case 'content':
      return { labelKey: 'federationSetupControls.confidence.content', icon: Check, tone: 'text-ok' };
    case 'name-size':
      return { labelKey: 'federationSetupControls.confidence.nameSize', icon: Check, tone: 'text-ok' };
    case 'name-only':
      return { labelKey: 'federationSetupControls.confidence.nameOnly', icon: FileWarning, tone: 'text-warn' };
    case 'none':
      return { labelKey: 'federationSetupControls.confidence.none', icon: AlertTriangle, tone: 'text-danger' };
  }
}

export interface FederationSetupControlsProps {
  /** True when mounted by `FederationSetupControlsHost`, which owns the window listeners and first picker. */
  hostManaged?: boolean;
  /** Setup JSON file picked through the host's synchronous `<input type="file">`. */
  initialSetupFile?: { file: File; seq: number } | null;
  /** Receives Save snapshots queued by the host as well as later requests. */
  registerSaveHandler?: (handler: (snapshot: FederationSetupSnapshot) => void) => () => void;
}

export function FederationSetupControls({
  hostManaged = false,
  initialSetupFile = null,
  registerSaveHandler,
}: FederationSetupControlsProps = {}) {
  const { t } = useTranslation();
  const enabled = isFeatureEnabled('files.federation-setup');
  const { exportFederationSetup, matchFederationSetup, applyFederationSetup } = useFederationSetup();

  const setupFileInputRef = useRef<HTMLInputElement>(null);
  const modelFilesInputRef = useRef<HTMLInputElement>(null);
  const [pendingSetup, setPendingSetup] = useState<FederationSetupFile | null>(null);
  const [matches, setMatches] = useState<FederationSetupSlotMatch[] | null>(null);
  const [matching, setMatching] = useState(false);
  const [applying, setApplying] = useState(false);
  // Each read answers for the pick that started it. A newer setup pick
  // supersedes a setup read still in flight. Once the new setup is accepted, a
  // match for the old one is dropped, shown or in flight.
  // A refused file leaves the current setup and its match alone.
  const setupPick = useRef(0);
  const matchPick = useRef(0);
  const handledSetupSeq = useRef(0);
  const saveTail = useRef(Promise.resolve());

  const handleSave = useCallback((snapshot: FederationSetupSnapshot) => {
    // Fingerprinting reads the source asynchronously. Finish each download
    // before starting the next so a later request cannot overtake it.
    saveTail.current = saveTail.current.then(async () => {
      const result = await exportFederationSetup(snapshot);
      if (!result.ok) toast.error(shownRefusal(result));
      else toast.success(t('federationSetupControls.saved'));
    }).catch((error: unknown) => { toast.error(String(error)); });
  }, [exportFederationSetup, t]);

  useLayoutEffect(() => {
    if (enabled) return registerSaveHandler?.(handleSave);
  }, [enabled, registerSaveHandler, handleSave]);

  useEffect(() => {
    // The palette and ribbon rows are gated; the events they dispatch are too.
    if (!enabled || hostManaged) return;
    const onSave = () => handleSave(useViewerStore.getState());
    const onOpen = () => setupFileInputRef.current?.click();
    window.addEventListener(EVENT_SAVE, onSave);
    window.addEventListener(EVENT_OPEN, onOpen);
    return () => {
      window.removeEventListener(EVENT_SAVE, onSave);
      window.removeEventListener(EVENT_OPEN, onOpen);
    };
  }, [enabled, hostManaged, handleSave]);

  const processSetupFile = useCallback((file: File) => {
    const pick = ++setupPick.current;
    void file.text().then((text) => {
      if (pick !== setupPick.current) return;
      const result = parseFederationSetupFile(text);
      if (!result.ok) {
        toast.error(t('federationSetupControls.invalid', { reason: shownRefusal(result) }));
        return;
      }
      matchPick.current++;
      setMatching(false);
      setMatches(null);
      setPendingSetup(result.setup);
      // A file read can outlive user activation. Keep the requested sources
      // visible and let a fresh click open the picker, including after Cancel.
    }).catch(() => {
      if (pick === setupPick.current) toast.error(t('federationSetupControls.readFailed'));
    });
  }, [t]);

  useLayoutEffect(() => {
    if (!enabled) return;
    if (initialSetupFile && initialSetupFile.seq !== handledSetupSeq.current) {
      handledSetupSeq.current = initialSetupFile.seq;
      processSetupFile(initialSetupFile.file);
    }
  }, [enabled, initialSetupFile, processSetupFile]);

  const handleSetupFileSelected = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    processSetupFile(file);
  }, [processSetupFile]);

  const handleModelFilesSelected = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!pendingSetup || files.length === 0) return;
    const pick = ++matchPick.current;
    setMatching(true);
    setMatches(null);
    void matchFederationSetup(pendingSetup, files).then((found) => {
      if (pick === matchPick.current) setMatches(found);
    }).catch(() => {
      if (pick === matchPick.current) toast.error(t('federationSetupControls.readFailed'));
    }).finally(() => {
      if (pick === matchPick.current) setMatching(false);
    });
  }, [pendingSetup, matchFederationSetup, t]);

  const closeReview = useCallback(() => {
    matchPick.current++;
    setMatching(false);
    setMatches(null);
    setPendingSetup(null);
  }, []);

  const handleApply = useCallback(() => {
    if (!matches || !pendingSetup) return;
    setApplying(true);
    const pick = matchPick.current;
    void applyFederationSetup(pendingSetup, matches).then((result) => {
      // #8566: a found file can be refused by the canonical loader. Preserve
      // its reason even when no slot succeeds; missing sources are separate.
      const parts: string[] = [t('federationSetupControls.result.restored', {
        restored: result.restoredCount, total: result.totalSlots,
      })];
      if (result.missingSlots.length > 0) parts.push(t('federationSetupControls.result.missing', { names: result.missingSlots.join(', ') }));
      if (result.mismatchedSlots.length > 0) parts.push(t('federationSetupControls.result.mismatched', { names: result.mismatchedSlots.join(', ') }));
      if (result.anchorMissing) parts.push(t('federationSetupControls.result.anchorMissing'));
      if (result.taggedSlotsMissing.length > 0) parts.push(t('federationSetupControls.result.tagsMissing', { names: result.taggedSlotsMissing.join(', ') }));
      if (result.failedSlots.length > 0) parts.push(t('federationSetupControls.result.failed', {
        slots: result.failedSlots.map((f) => t('federationSetupControls.result.failedSlot', { name: f.name, reason: shownRefusal(f) })).join(', '),
      }));
      const message = parts.join(' — ');
      if (result.outcome === 'restored' && !result.anchorMissing) toast.success(message);
      else toast.error(message);
    }).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      toast.error(t('federationSetupControls.restoreFailed', { reason }));
    }).finally(() => {
      setApplying(false);
      // A setup accepted while this one was restoring is not this review's to close.
      if (pick === matchPick.current) closeReview();
    });
  }, [matches, pendingSetup, applyFederationSetup, closeReview, t]);

  return (
    <>
      {!hostManaged && <ModelTagsCommand />}
      {enabled && <>{!hostManaged && <HiddenFileInput
        ref={setupFileInputRef}
        accept=".json,application/json"
        onChange={handleSetupFileSelected}
      />}
      <HiddenFileInput
        ref={modelFilesInputRef}
        multiple
        onChange={handleModelFilesSelected}
      /></>}
      <Dialog open={pendingSetup !== null} onOpenChange={(open) => { if (!open && !applying) closeReview(); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('federationSetupControls.reopenTitle')}</DialogTitle>
            <DialogDescription>
              {matches ? t('federationSetupControls.reopenDescription')
                : t('federationSetupControls.pickSources', { count: pendingSetup?.slots.length ?? 0 })}
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-80 overflow-y-auto space-y-1">
            {!matches && pendingSetup?.slots.map((slot, index) => (
              <div key={index} className="break-all rounded border border-border px-2 py-1.5 text-sm">{slot.name}</div>
            ))}
            {matches?.map((match) => {
              const badge = confidenceBadge(match);
              const Icon = badge.icon;
              return (
                <div
                  key={match.slotIndex}
                  className="flex items-center gap-2 px-2 py-1.5 border border-border rounded text-sm"
                >
                  {match.slot.anchor && <Anchor className="h-3.5 w-3.5 text-ink-3 shrink-0" />}
                  <span className="truncate flex-1">{match.slot.name}</span>
                  <span className={`inline-flex items-center gap-1 text-xs ${badge.tone}`}>
                    <Icon className="h-3.5 w-3.5" />
                    {t(badge.labelKey)}
                  </span>
                </div>
              );
            })}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeReview} disabled={applying}>{t('common.cancel')}</Button>
            <Button
              variant={matches ? 'outline' : 'default'}
              disabled={applying || matching}
              onClick={() => modelFilesInputRef.current?.click()}
            >
              {matching ? t('common.loading') : t('federationSetupControls.chooseSources')}
            </Button>
            {matches && <Button
              onClick={handleApply}
              disabled={applying || !matches?.some((m) => m.file !== null)}
            >
              {applying ? t('federationSetupControls.restoringButton') : t('federationSetupControls.restoreButton')}
            </Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
