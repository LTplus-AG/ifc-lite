/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `PrivacyPanel` — local privacy controls shown in Settings.
 *
 * Surfaces the no-content rule from RFC §06 §7 in prose, plus three
 * actions the user can take any time:
 *
 *   - Export the action log as a JSON file (data they can audit).
 *   - Clear the action log.
 *   - Edit the prompt overlay (their personal notes the assistant
 *     sees alongside the system prompt).
 *
 * The action-log and overlay controls are local. Analytics consent updates
 * the browser's capture policy without sending a consent event.
 *
 * Spec: docs/architecture/ai-customization/06-self-improvement.md §7.
 */

import { useChanged } from '@/hooks/useChanged';
import { trackExportCompleted } from '@/lib/analytics';
import { useEffect, useRef, useState } from 'react';
import { Brain, Download, Eraser, ScrollText, Save, Shield } from 'lucide-react';
import { isFeatureEnabled } from '@/lib/features';
import {
  clampOverlay,
  extractMemoryProposals,
  mergeIntoOverlay,
  type Flavor,
  type MemoryProposal,
  type TranscriptTurn,
} from '@ifc-lite/extensions';
import { useViewerStore } from '@/store';
import { downloadFile } from '@/lib/export/download';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { useExtensionHost } from '@/sdk/ExtensionHostProvider';
import { toast } from '@/components/ui/toast';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { useTranslation } from '@/i18n';
import { HelpHint } from './HelpHint';
import { localizedFlavorName } from './localized-flavor-metadata';
import { styleInterpolatedValues } from '@/i18n/richInterpolate';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { AnalyticsConsentSection } from '@/components/viewer/settings/AnalyticsConsentSection';
import { StoredModelsSection } from '@/components/viewer/settings/StoredModelsSection';

export function PrivacyPanel() {
  const { t, locale } = useTranslation();
  const { confirmDialog } = useDialogs();
  const host = useExtensionHost();
  const [logSize, setLogSize] = useState(() => ({ events: host.actionLog.size(), bytes: host.actionLog.byteSize() }));
  const [activeFlavor, setActiveFlavor] = useState<Flavor | undefined>();
  const [overlayDraft, setOverlayDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [proposals, setProposals] = useState<MemoryProposal[]>([]);
  if (useChanged([host])) {
    setLogSize({ events: host.actionLog.size(), bytes: host.actionLog.byteSize() });
    setActiveFlavor(undefined);
    setOverlayDraft('');
    setDirty(false);
    setBusy(false);
    setProposals([]);
  }
  const chatMessages = useViewerStore((s) => s.chatMessages);
  // `refresh` is captured once by the long-lived `flavors.onChange`
  // listener, so it must read `dirty` through a ref — a closed-over
  // `dirty` would freeze at `false` and clobber the user's edits when
  // a later flavor change fires.
  const extensionsEnabled = isFeatureEnabled('automate.extensions');
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const draftRef = useRef(overlayDraft);
  draftRef.current = overlayDraft;
  const editingTargetRef = useRef<{ host: typeof host; flavorId: string | undefined } | null>(null);
  const targetEpochRef = useRef(0);
  const activeSaveRef = useRef(0);

  useEffect(() => {
    let live = true;
    let refreshSeq = 0;
    editingTargetRef.current = null;
    dirtyRef.current = false;
    targetEpochRef.current += 1;
    activeSaveRef.current += 1;
    const refresh = () => {
      const seq = ++refreshSeq;
      return host.flavors.getActive().then(flavor => {
        if (!live || seq !== refreshSeq) return;
        setActiveFlavor(flavor);
        const nextId = flavor?.id;
        const sameTarget = editingTargetRef.current?.host === host && editingTargetRef.current.flavorId === nextId;
        if (!sameTarget) {
          editingTargetRef.current = { host, flavorId: nextId };
          targetEpochRef.current += 1;
          setOverlayDraft(flavor?.promptOverlay?.content ?? '');
          setDirty(false);
          setBusy(false);
          setProposals([]);
        } else if (flavor && !dirtyRef.current) {
          setOverlayDraft(flavor.promptOverlay?.content ?? '');
        }
      }, err => {
        if (!live || seq !== refreshSeq) return;
        console.warn('[PrivacyPanel] refresh failed:', err);
      }).finally(() => {
        // Hydration loads persisted events without notifying subscribers. Re-read after it can
        // have finished, even if loading the active flavor rejected.
        if (live && seq === refreshSeq) setLogSize({ events: host.actionLog.size(), bytes: host.actionLog.byteSize() });
      });
    };
    void refresh();
    const offHost = host.onChange(() => void refresh());
    const offFlavor = host.flavors.onChange(() => void refresh());
    const offLog = host.actionLog.subscribe(() => {
      if (live) setLogSize({ events: host.actionLog.size(), bytes: host.actionLog.byteSize() });
    });
    return () => {
      live = false;
      targetEpochRef.current += 1;
      activeSaveRef.current += 1;
      offHost();
      offFlavor();
      offLog();
    };
  }, [host]);

  const handleExportLog = () => {
    const json = host.actionLog.exportJson();
    downloadFile(json, `ifclite-action-log-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
    trackExportCompleted({ format: 'json', surface: 'extension_panel' });
    toast.success(t('extensionsPanels.privacyPanel.exportLogToast'));
  };

  const handleClearLog = async () => {
    if (!await confirmDialog({ description: t('extensionsPanels.privacyPanel.clearLogConfirm'), destructive: true })) return;
    host.actionLog.clear();
    host.miner.setEvents([]);
    // Wipe the IDB mirror too — otherwise reload would resurrect the
    // events the user just asked to forget.
    void host.clearPersistedActionLog().catch((err) => {
      console.warn('[PrivacyPanel] clear persisted action log failed:', err);
    });
    setLogSize({ events: 0, bytes: 0 });
    toast.success(t('extensionsPanels.privacyPanel.clearLogToast'));
  };

  const handleExtractMemory = () => {
    const transcript: TranscriptTurn[] = chatMessages.map((m) => ({
      role: m.role === 'system' ? 'system' : (m.role as 'user' | 'assistant'),
      content: m.content,
    }));
    const next = extractMemoryProposals(transcript);
    setProposals(next);
    if (next.length === 0) {
      toast.info(t('extensionsPanels.privacyPanel.noPreferencesToast'));
    } else {
      toast.success(t('extensionsPanels.privacyPanel.foundPreferencesToast', {
        count: next.length,
        countDisplay: formatLocaleNumber(locale, next.length),
      }));
    }
  };

  const handleAcceptProposals = () => {
    const next = mergeIntoOverlay(overlayDraft, proposals);
    setOverlayDraft(next);
    setDirty(true);
    setProposals([]);
    toast.success(t('extensionsPanels.privacyPanel.addedPreferencesToast', {
      count: proposals.length,
      countDisplay: formatLocaleNumber(locale, proposals.length),
    }));
  };

  const handleSaveOverlay = async () => {
    if (!activeFlavor) {
      toast.error(t('extensionsPanels.privacyPanel.noActiveFlavorError'));
      return;
    }
    const saveHost = host;
    const saveFlavorId = activeFlavor.id;
    const saveEpoch = targetEpochRef.current;
    const saveId = ++activeSaveRef.current;
    const submittedDraft = overlayDraft;
    setBusy(true);
    try {
      const clamped = clampOverlay(submittedDraft, { maxTokens: 4000 });
      const saved = await saveHost.flavors.update(
        saveFlavorId,
        (latest) => ({ ...latest, promptOverlay: clamped.overlay, updatedAt: new Date().toISOString() }),
        'overlay edit',
      );
      if (
        activeSaveRef.current !== saveId
        || targetEpochRef.current !== saveEpoch
        || editingTargetRef.current?.host !== saveHost
        || editingTargetRef.current.flavorId !== saveFlavorId
      ) return;
      if (!saved) {
        toast.error(t('extensionsPanels.privacyPanel.noActiveFlavorError'));
        return;
      }
      if (draftRef.current === submittedDraft) {
        setOverlayDraft(clamped.overlay.content);
        setDirty(false);
      }
      if (clamped.truncated) {
        toast.info(t('extensionsPanels.privacyPanel.overlayClampedToast', {
          tokens: formatLocaleNumber(locale, clamped.estimatedTokens),
        }));
      } else {
        toast.success(t('extensionsPanels.privacyPanel.overlaySavedToast', {
          tokens: formatLocaleNumber(locale, clamped.estimatedTokens),
        }));
      }
    } catch (err) {
      toast.error(t('extensionsPanels.privacyPanel.saveFailedToast', {
        error: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      if (activeSaveRef.current === saveId) setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <AnalyticsConsentSection />
      <StoredModelsSection />
      {extensionsEnabled && (
        <>
          <div className="flex items-center justify-between border-b px-4 py-3">
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4" />
          <h2 className="text-sm font-semibold">{t('extensionsPanels.privacyPanel.title')}</h2>
          <HelpHint label={t('extensionsPanels.privacyPanel.helpLabel')}>
            <p>
              {t('extensionsPanels.privacyPanel.helpIntro')}
            </p>
            <p>
              {t('extensionsPanels.privacyPanel.helpOverlay')}
            </p>
          </HelpHint>
        </div>
      </div>

      <div className="px-4 py-3 space-y-4 text-xs">
          <section className="space-y-1.5">
            <h3 className="text-2xs uppercase tracking-wide font-semibold text-muted-foreground">
              {t('extensionsPanels.privacyPanel.storeHeading')}
            </h3>
            <p className="text-muted-foreground leading-relaxed">
              {t('extensionsPanels.privacyPanel.storeBody1')}
            </p>
            <p className="text-muted-foreground leading-relaxed">
              {t('extensionsPanels.privacyPanel.storeBody2')}
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-2xs uppercase tracking-wide font-semibold text-muted-foreground">
              {t('extensionsPanels.privacyPanel.actionLogHeading')}
            </h3>
            <div className="rounded border bg-muted/30 px-3 py-2">
              <div>
                {t('extensionsPanels.privacyPanel.actionLogStats', {
                  events: formatLocaleNumber(locale, logSize.events),
                  kib: formatLocaleNumber(locale, logSize.bytes / 1024, {
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1,
                  }),
                })}
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Button size="sm" variant="outline" onClick={handleExportLog} disabled={logSize.events === 0}>
                  <Download className="mr-1 h-3.5 w-3.5" />
                  {t('extensionsPanels.privacyPanel.exportJsonButton')}
                </Button>
                <Button size="sm" variant="outline" onClick={handleClearLog} disabled={logSize.events === 0}>
                  <Eraser className="mr-1 h-3.5 w-3.5" />
                  {t('common.clear')}
                </Button>
              </div>
            </div>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-2xs uppercase tracking-wide font-semibold text-muted-foreground">
              {t('extensionsPanels.privacyPanel.overlayHeading')}
            </h3>
            <p className="text-muted-foreground">
              {t('extensionsPanels.privacyPanel.overlayIntro')}
            </p>
            {!activeFlavor ? (
              <div className="rounded border bg-muted/30 px-3 py-2 text-muted-foreground italic">
                {t('extensionsPanels.privacyPanel.noActiveFlavor')}
              </div>
            ) : (
              <>
                <div className="text-2xs text-muted-foreground flex items-center gap-1">
                  <ScrollText className="h-3 w-3" />
                  {styleInterpolatedValues(t, 'extensionsPanels.privacyPanel.editingOverlayFor', [
                    ['name', (
                      <span key="flavor-name" className="font-medium text-foreground">
                        {localizedFlavorName(activeFlavor, t)}
                      </span>
                    )],
                  ])}
                </div>
                <Textarea
                  className="block min-h-40 rounded border-border bg-background p-2 font-mono text-2xs leading-relaxed"
                  value={overlayDraft}
                  onChange={(e) => {
                    setOverlayDraft(e.target.value);
                    setDirty(true);
                  }}
                  placeholder={t('extensionsPanels.privacyPanel.overlayPlaceholder')}
                  aria-label={t('extensionsPanels.privacyPanel.overlayInputLabel')}
                />
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-2xs text-muted-foreground">
                    {t('extensionsPanels.privacyPanel.approxTokens', {
                      tokens: formatLocaleNumber(locale, Math.ceil(overlayDraft.length / 4)),
                    })}
                  </span>
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="outline" onClick={handleExtractMemory} disabled={chatMessages.length === 0}>
                      <Brain className="mr-1 h-3.5 w-3.5" />
                      {t('extensionsPanels.privacyPanel.extractFromChat')}
                    </Button>
                    <Button size="sm" onClick={() => void handleSaveOverlay()} disabled={busy || !dirty}>
                      <Save className="mr-1 h-3.5 w-3.5" />
                      {t('extensionsPanels.privacyPanel.saveOverlayButton')}
                    </Button>
                  </div>
                </div>

                {proposals.length > 0 && (
                  <div className="rounded border bg-muted/30 px-3 py-2 space-y-2">
                    <div className="text-2xs font-medium">
                      {t('extensionsPanels.privacyPanel.candidatePreferenceCount', {
                        count: proposals.length,
                        countDisplay: formatLocaleNumber(locale, proposals.length),
                      })}
                    </div>
                    <div className="text-2xs text-warn italic">
                      {t('extensionsPanels.privacyPanel.ruleBasedWarning')}
                    </div>
                    <ul className="space-y-1 text-2xs">
                      {proposals.map((p, i) => (
                        <li key={i} className="flex items-start gap-2">
                          <span className="text-muted-foreground">·</span>
                          <span className="flex-1">{p.phrasing}</span>
                          <span className="text-2xs text-muted-foreground">
                            {Math.round(p.confidence * 100)}%
                          </span>
                        </li>
                      ))}
                    </ul>
                    <div className="flex items-center justify-end gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setProposals([])}>
                        {t('common.discard')}
                      </Button>
                      <Button size="sm" onClick={handleAcceptProposals}>
                        {t('extensionsPanels.privacyPanel.addToOverlayButton')}
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
      </div>
        </>
      )}
    </div>
  );
}
