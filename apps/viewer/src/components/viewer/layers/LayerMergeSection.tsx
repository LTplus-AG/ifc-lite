/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useChanged } from '@/hooks/useChanged';
import { claimLayerAutomationReview, subscribeLayerAutomationReview } from '@/lib/layers/automation-review';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, GitMerge, RefreshCw, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import type { TranslationKey, UseTranslationResult } from '@/i18n';
import { useIfc } from '@/hooks/useIfc';
import { toast } from '@/components/ui/toast';
import type { MergeConflict, ResolutionInput, Waiver } from '@ifc-lite/merge';
import { getBrowserLayerStore, DEFAULT_LOCAL_REF } from '@/lib/layers/browser-store';
import { LayerRegistryClient } from '@/lib/layers/registry-client';
import {
  candidateLabel,
  editedWithRemovals,
  executeMergeInto,
  refStackFiles,
  type MergeTarget,
  type RequiredCheckStatus,
  type ViewerMergeResult,
} from '@/lib/layers/merge';
import { pathTail } from '@/lib/layers/stack';
import { LayerReviewSection } from './LayerReviewSection';
import { useMergePreview } from './useMergePreview';

type Choice = 'ours' | 'theirs' | 'edited';

const OPTION_LABEL_KEYS: Record<Choice, TranslationKey> = { ours: 'layersPanel.merge.oursOption', theirs: 'layersPanel.merge.theirsOption', edited: 'layersPanel.merge.editOption' };

function conflictKey(c: MergeConflict): string {
  return c.componentKey === undefined ? c.path : `${c.path}::${c.componentKey}`;
}

/** Edit-in-place applies as a set-component: only componentKey-scoped,
 *  non-relation conflicts can take one (mirrors `applyResolutions`). */
function isEditable(c: MergeConflict): boolean {
  return c.componentKey !== undefined && !c.componentKey.startsWith('child:') && !c.componentKey.startsWith('inherit:');
}

/** Parsed replacement attributes for an edited conflict, or undefined
 *  while the JSON is not (yet) a plain object. */
function parseEditedAttributes(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // swallow-ok: invalid JSON manifest falls through to undefined
  }
  return undefined;
}

function valueSummary(attrs: Record<string, unknown> | undefined, removedLabel: string): string {
  if (!attrs) return removedLabel;
  const json = JSON.stringify(attrs);
  return json.length > 60 ? `${json.slice(0, 57)}…` : json;
}

/** The one-line preview/merge status message for every `ViewerMergeResult` status. */
function statusLine(t: UseTranslationResult['t'], result: ViewerMergeResult): string {
  const count = result.conflicts.length;
  const countDisplay = String(count);
  switch (result.status) {
    case 'preview':
      return t('layersPanel.merge.statusPreview', { autoMerged: result.stats?.autoMerged ?? 0, count, countDisplay });
    case 'conflicts':
      return t('layersPanel.merge.statusConflicts', { count, countDisplay });
    case 'fast-forward':
      return t('layersPanel.merge.statusFastForward');
    case 'merged':
      return t('layersPanel.merge.statusMerged', { mergeLayerId: result.mergeLayerId?.slice(0, 15) ?? '' });
    case 'policy-failure':
      return t('layersPanel.merge.statusPolicyFailure', { reason: result.reason ?? '' });
    case 'unrelated-base':
      return t('layersPanel.merge.statusUnrelatedBase', { reason: result.reason ?? '' });
    default:
      return '';
  }
}

function ConflictRow({
  conflict,
  choice,
  onChoose,
  editedText,
  onEditText,
}: {
  conflict: MergeConflict;
  choice: Choice | undefined;
  onChoose: (choice: Choice) => void;
  editedText: string;
  onEditText: (text: string) => void;
}) {
  const { t } = useTranslation();
  const isDelete = conflict.kind === 'modify-vs-delete' || conflict.kind === 'delete-vs-modify';
  const options: Choice[] = isEditable(conflict) ? ['ours', 'theirs', 'edited'] : ['ours', 'theirs'];
  const editedValid = choice !== 'edited' || parseEditedAttributes(editedText) !== undefined;
  const removedLabel = t('layersPanel.merge.removed');
  return (
    <div className="rounded border bg-card/40 px-1.5 py-1">
      <div className="flex items-center gap-1.5">
        <span className="truncate text-2xs font-medium" title={conflict.path}>{pathTail(conflict.path)}</span>
        <span className="truncate text-2xs text-muted-foreground">{conflict.componentKey ?? conflict.kind}</span>
        <span className="ml-auto inline-flex overflow-hidden rounded border">
          {options.map((option) => (
            <Button
              key={option}
              type="button" variant="toggle" size="segment"
              aria-pressed={choice === option}
              className="rounded-none px-1.5 py-px"
              onClick={() => onChoose(option)}
            >
              {t(OPTION_LABEL_KEYS[option])}
            </Button>
          ))}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-1 pt-0.5 text-2xs text-muted-foreground">
        {(['ours', 'theirs'] as const).map((side) => {
          const value = valueSummary(conflict[side]?.attributes as Record<string, unknown>, removedLabel);
          const key = side === 'ours' ? 'layersPanel.merge.oursValue' : 'layersPanel.merge.theirsValue';
          return <span key={side} className="truncate" title={value}>{t(key, { value })}</span>;
        })}
      </div>
      {choice === 'edited' && (
        <div className="flex flex-col gap-0.5 pt-0.5">
          <textarea
            value={editedText}
            onChange={(e) => onEditText(e.target.value)}
            rows={2}
            spellCheck={false}
            aria-label={t('layersPanel.merge.replacementAriaLabel', { path: conflict.path })}
            className={`w-full resize-y rounded border bg-background px-1.5 py-1 font-mono text-2xs ${editedValid ? '' : 'border-danger-border'}`}
          />
          {!editedValid && (
            <span className="text-2xs text-danger">{t('layersPanel.merge.replacementInvalid')}</span>
          )}
        </div>
      )}
      {isDelete && conflict.subtree && conflict.subtree.length > 0 && (
        <p className="pt-0.5 text-2xs text-warn">
          {t('layersPanel.merge.deleteCarries', {
            count: conflict.subtree.length,
            countDisplay: String(conflict.subtree.length),
            list: conflict.subtree.map(pathTail).join(', '),
          })}
        </p>
      )}
    </div>
  );
}

export function LayerMergeSection() {
  const { t } = useTranslation();
  const { loadFederatedIfcx } = useIfc();
  const layerStack = useViewerStore((s) => s.layerStack);
  // Sent as the registry bearer. A room token never authorizes /api/v1 on
  // a server with access control; only an embedder's own registry policy can.
  const collabToken = useViewerStore((s) => s.collabSelfToken);

  const [candidates, setCandidates] = useState<Array<{ id: string; label: string }>>([]);
  const [localRefs, setLocalRefs] = useState<string[]>([]);
  const [registryRefs, setRegistryRefs] = useState<string[]>([]);
  const [candidateId, setCandidateId] = useState<string>('');
  const [targetKey, setTargetKey] = useState<string>(`local:${DEFAULT_LOCAL_REF}`);
  const [result, setResult] = useState<ViewerMergeResult | null>(null);
  const [choices, setChoices] = useState<Map<string, Choice>>(new Map());
  const [editedTexts, setEditedTexts] = useState<Map<string, string>>(new Map());
  const [requiredChecks, setRequiredChecks] = useState<RequiredCheckStatus[]>([]);
  const [waiverReasons, setWaiverReasons] = useState<Map<string, string>>(new Map());
  const [executing, setExecuting] = useState(false);
  useEffect(() => subscribeLayerAutomationReview(automationReview => {
    if (!automationReview || !claimLayerAutomationReview(automationReview, 'merge')) return;
    setCandidateId(automationReview.candidateId); setTargetKey(`registry:${automationReview.refName}`);
  }), []);

  const registryClient = useMemo(() => LayerRegistryClient.fromCollabConfig(collabToken ?? undefined), [collabToken]);
  const warnedRegistryClient = useRef<LayerRegistryClient | null>(null);

  const refresh = useCallback(() => getBrowserLayerStore().then(async store => {
    const refs = Object.keys(store.listRefs());
    setLocalRefs(refs.length > 0 ? refs : [DEFAULT_LOCAL_REF]);
    setCandidates(store.listLayers().map((id) => ({ id, label: candidateLabel(store, id) })));
    if (registryClient) {
      try {
        const remote = await registryClient.listRefs();
        setRegistryRefs(Object.keys(remote.refs));
      } catch (error) {
        // On an access-controlled server this is a 401: room tokens never
        // authorize the registry. Refresh runs on every layer edit; warn once.
        if (warnedRegistryClient.current !== registryClient) {
          warnedRegistryClient.current = registryClient;
          console.warn('[layer merge] Registry refs unavailable', error);
        }
        setRegistryRefs([]);
      }
    }
  }), [registryClient]);

  useEffect(() => {
    void refresh().catch(error => console.warn('[layer merge] Refresh failed', error));
  }, [refresh, layerStack]);

  // A previewed plan is only valid for the (candidate, target) it was
  // computed for — a stale conflicts+choices pair against a new pair
  // would silently auto-resolve conflicts the user never reviewed.
  if (useChanged([candidateId, targetKey])) {
    setResult(null);
    setChoices(new Map());
    setEditedTexts(new Map());
    setRequiredChecks([]);
    setWaiverReasons(new Map());
  }

  const target = useMemo<MergeTarget | null>(() => {
    // Ref names may themselves contain ':' — slice on the FIRST separator
    // only, never split (a ref like 'release:2026' must stay intact).
    const sep = targetKey.indexOf(':');
    if (sep < 0) return null;
    const kind = targetKey.slice(0, sep);
    const refName = targetKey.slice(sep + 1);
    if (refName.length === 0) return null;
    if (kind === 'local') return { kind: 'local', refName };
    if (kind === 'registry' && registryClient) return { kind: 'registry', refName, client: registryClient };
    return null;
  }, [targetKey, registryClient]);

  const clearChoices = useCallback(() => { setChoices(new Map()); setEditedTexts(new Map()); }, []);
  const { preview, busy: previewing, pairKey, pairRef } = useMergePreview({ candidateId, targetKey, target, onStart: clearChoices, setResult, setRequiredChecks });
  const busy = previewing || executing;

  const execute = useCallback(async () => {
    if (!target || !candidateId || !result) return;
    const pair = pairKey;
    setExecuting(true);
    try {
      const store = await getBrowserLayerStore();
      const resolutions: ResolutionInput[] = result.conflicts.map((conflict) => {
        const choice = choices.get(conflictKey(conflict)) as Choice;
        return {
          path: conflict.path,
          ...(conflict.componentKey !== undefined ? { componentKey: conflict.componentKey } : {}),
          choice,
          ...(choice === 'edited'
            ? {
                attributes: editedWithRemovals(
                  conflict,
                  parseEditedAttributes(editedTexts.get(conflictKey(conflict)) ?? '') ?? {},
                ),
              }
            : {}),
        };
      });
      const resolver =
        (typeof window !== 'undefined' && window.localStorage.getItem('ifc-lite:layer-author')) || 'viewer-user';
      // A waiver without a reason is not a waiver (08-review.md §8.4: waiving
      // requires a reason, recorded in the merge manifest).
      const waivers: Waiver[] = [...waiverReasons.entries()]
        .filter(([, reason]) => reason.trim().length > 0)
        .map(([spec, reason]) => ({ spec, reason: reason.trim() }));
      const outcome = await executeMergeInto(target, store, candidateId, resolutions, resolver, waivers);
      // The request may have moved the ref the user has since switched away from: its toast and refresh still apply, its plan does not.
      if (pairRef.current === pair) setResult(outcome);
      if (outcome.status === 'merged' || outcome.status === 'fast-forward') {
        toast.success(outcome.status === 'merged'
          ? t('layersPanel.merge.toastMerged', { ref: target.refName, mergeLayerId: outcome.mergeLayerId?.slice(0, 15) ?? '' })
          : t('layersPanel.merge.toastFastForwarded', { ref: target.refName }));
        await refresh();
      } else if (outcome.status === 'policy-failure') {
        toast.error(t('layersPanel.merge.toastPolicyError', { reason: outcome.reason ?? '' }));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setExecuting(false);
    }
  }, [target, candidateId, result, choices, editedTexts, waiverReasons, refresh, pairKey, pairRef]);

  const loadMergedRef = useCallback(async () => {
    if (!target || target.kind !== 'local') return;
    setExecuting(true);
    try {
      const store = await getBrowserLayerStore();
      const files = refStackFiles(store, target.refName).map(
        (file, i) => new File([JSON.stringify(file)], `${target.refName}-${i}.ifcx`, { type: 'application/json' }),
      );
      // A failed or cancelled composition resolves too; a failure's error card says why (#12335).
      if (await loadFederatedIfcx(files) === 'loaded') toast.success(t('layersPanel.merge.toastLoadedRef', { ref: target.refName, count: files.length }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setExecuting(false);
    }
  }, [target, loadFederatedIfcx]);

  if (candidates.length === 0) return null;

  // Every conflict needs a decision, and an edit-in-place needs valid
  // replacement attributes before the merge can execute.
  const allResolved =
    result !== null &&
    result.conflicts.every((c) => {
      const choice = choices.get(conflictKey(c));
      if (choice === undefined) return false;
      if (choice !== 'edited') return true;
      return parseEditedAttributes(editedTexts.get(conflictKey(c)) ?? '') !== undefined;
    });

  const choose = (conflict: MergeConflict, choice: Choice) => {
    const key = conflictKey(conflict);
    setChoices((prev) => new Map(prev).set(key, choice));
    if (choice === 'edited') {
      // Seed the editor with the current winner so edits start from a
      // real value instead of an empty object.
      setEditedTexts((prev) => {
        if (prev.has(key)) return prev;
        const seed = (conflict.ours?.attributes ?? conflict.theirs?.attributes ?? {}) as Record<string, unknown>;
        return new Map(prev).set(key, JSON.stringify(seed));
      });
    }
  };

  const chooseAll = (choice: 'ours' | 'theirs', filter?: (c: MergeConflict) => boolean) => {
    if (!result) return;
    setChoices((prev) => {
      const next = new Map(prev);
      for (const conflict of result.conflicts) {
        if (filter && !filter(conflict)) continue;
        next.set(conflictKey(conflict), choice);
      }
      return next;
    });
  };

  // Bulk selectors (08-review.md §8.3, "theirs for all Pset_X"): offer a
  // per-componentKey group action when several conflicts share a key.
  const bulkGroups =
    result === null
      ? []
      : [...result.conflicts.reduce((acc, c) => {
          if (c.componentKey === undefined) return acc;
          acc.set(c.componentKey, (acc.get(c.componentKey) ?? 0) + 1);
          return acc;
        }, new Map<string, number>())].filter(([, count]) => count > 1);
  // Spec 08-review.md §8.3: merge enables on empty queue + green checks;
  // a failing required check needs a waiver reason (§8.4) to proceed.
  const checksSatisfied = requiredChecks.every(
    (check) => check.passing || (waiverReasons.get(check.spec) ?? '').trim().length > 0,
  );
  const mergeDone = result?.status === 'merged' || result?.status === 'fast-forward';

  return (
    <div className="rounded-md border border-dashed bg-card/30 p-2">
      <div className="flex items-center gap-1.5 pb-1.5 text-2xs font-medium">
        <GitMerge className="size-3" aria-hidden />
        <span>{t('layersPanel.merge.title')}</span>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-5 px-1"
          onClick={() => void refresh()}
          aria-label={t('layersPanel.merge.refreshAriaLabel')}
        >
          <RefreshCw className="size-3" aria-hidden />
        </Button>
      </div>
      <div className="flex flex-col gap-1.5">
        <Select value={candidateId} onValueChange={setCandidateId}>
          <SelectTrigger className="h-7 text-xs" aria-label={t('layersPanel.merge.candidateLayerLabel')}>
            <SelectValue placeholder={t('layersPanel.merge.candidateLayerLabel')} />
          </SelectTrigger>
          <SelectContent>
            {candidates.map((c) => (
              <SelectItem key={c.id} value={c.id} className="text-xs">
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-1.5">
          <Select value={targetKey} onValueChange={setTargetKey}>
            <SelectTrigger className="h-7 flex-1 text-xs" aria-label={t('layersPanel.merge.targetRefLabel')}>
              <SelectValue placeholder={t('layersPanel.merge.targetRefLabel')} />
            </SelectTrigger>
            <SelectContent>
              {localRefs.map((name) => (
                <SelectItem key={`local:${name}`} value={`local:${name}`} className="text-xs">
                  {t('layersPanel.merge.localRefOption', { name })}
                </SelectItem>
              ))}
              {registryRefs.map((name) => (
                <SelectItem key={`registry:${name}`} value={`registry:${name}`} className="text-xs">
                  {t('layersPanel.merge.registryRefOption', { name })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2 text-2xs"
            disabled={busy || !candidateId || !target}
            onClick={() => void preview()}
          >
            {t('layersPanel.merge.previewButton')}
          </Button>
        </div>

        {result && (
          <div className="flex flex-col gap-1">
            <p className="text-2xs text-muted-foreground">{statusLine(t, result)}</p>
            {result.status === 'preview' && result.ancestorMatched === false && (
              <p className="text-2xs text-warn">
                {t('layersPanel.merge.unrelatedBaseWarning')}
              </p>
            )}
            {requiredChecks.length > 0 && !mergeDone && (
              <div className="flex flex-col gap-0.5 rounded border bg-card/40 px-1.5 py-1">
                <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                  {t('layersPanel.merge.requiredChecksLabel')}
                </span>
                {requiredChecks.map((check) => (
                  <div key={check.spec} className="flex flex-col gap-0.5">
                    <span className="flex items-center gap-1 text-2xs">
                      {check.passing ? (
                        <CheckCircle2 className="size-3 shrink-0 text-ok" aria-label={t('layersPanel.merge.checkPassAriaLabel')} />
                      ) : (
                        <XCircle className="size-3 shrink-0 text-danger" aria-label={t('layersPanel.merge.checkFailAriaLabel')} />
                      )}
                      <span className="truncate">{check.spec}</span>
                    </span>
                    {!check.passing && (
                      <input
                        type="text"
                        value={waiverReasons.get(check.spec) ?? ''}
                        onChange={(e) => setWaiverReasons((prev) => new Map(prev).set(check.spec, e.target.value))}
                        placeholder={t('layersPanel.merge.waiverPlaceholder')}
                        aria-label={t('layersPanel.merge.waiverAriaLabel', { spec: check.spec })}
                        className="h-6 rounded border bg-background px-1.5 text-2xs placeholder:text-muted-foreground/60"
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
            {!mergeDone && result.conflicts.length > 1 && (
              <div className="flex flex-wrap items-center gap-1 text-2xs text-muted-foreground">
                <span>{t('layersPanel.merge.bulkLabel')}</span>
                <button type="button" onClick={() => chooseAll('ours')} className="rounded border px-1.5 py-px hover:bg-muted/60">
                  {t('layersPanel.merge.allOurs')}
                </button>
                <button type="button" onClick={() => chooseAll('theirs')} className="rounded border px-1.5 py-px hover:bg-muted/60">
                  {t('layersPanel.merge.allTheirs')}
                </button>
                {bulkGroups.map(([key, count]) => (
                  <span key={key} className="inline-flex items-center gap-0.5">
                    <span className="truncate font-mono" title={key}>{key.split(':').pop()}</span>
                    <span>{t('layersPanel.merge.bulkCount', { count })}</span>
                    <button
                      type="button"
                      onClick={() => chooseAll('ours', (c) => c.componentKey === key)}
                      className="rounded border px-1 py-px hover:bg-muted/60"
                    >
                      {t('layersPanel.merge.oursOption')}
                    </button>
                    <button
                      type="button"
                      onClick={() => chooseAll('theirs', (c) => c.componentKey === key)}
                      className="rounded border px-1 py-px hover:bg-muted/60"
                    >
                      {t('layersPanel.merge.theirsOption')}
                    </button>
                  </span>
                ))}
              </div>
            )}
            {result.conflicts.map((conflict) => (
              <ConflictRow
                key={conflictKey(conflict)}
                conflict={conflict}
                choice={choices.get(conflictKey(conflict))}
                onChoose={(choice) => choose(conflict, choice)}
                editedText={editedTexts.get(conflictKey(conflict)) ?? ''}
                onEditText={(text) => setEditedTexts((prev) => new Map(prev).set(conflictKey(conflict), text))}
              />
            ))}
            {!mergeDone && (result.status === 'preview' || result.status === 'conflicts') && (
              <Button
                size="sm"
                className="h-7 gap-1 self-end px-2 text-2xs"
                disabled={busy || !allResolved || !checksSatisfied}
                onClick={() => void execute()}
              >
                <GitMerge className="size-3" aria-hidden />
                {t(result.conflicts.length > 0 ? 'layersPanel.merge.mergeWithResolutionsButton' : 'layersPanel.merge.mergeButton')}
              </Button>
            )}
            {mergeDone && target?.kind === 'local' && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 self-end px-2 text-2xs"
                disabled={busy}
                onClick={() => void loadMergedRef()}
              >
                {t('layersPanel.merge.loadMergedRefButton')}
              </Button>
            )}
          </div>
        )}
        {target?.kind === 'registry' && candidateId && (
          <LayerReviewSection client={target.client} candidateId={candidateId} refName={target.refName} />
        )}
      </div>
    </div>
  );
}
