/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Persisted rule-set actions of the clash slice: host rules, the rule
 * presets, per-clash reviews and the status filter, exclusions, and the
 * flavor config apply. Every write here is gated on (or reports) the
 * `SaveResult` of its `lib/clash/persistence.ts` write. Spread into
 * `createClashSlice`.
 */

import type { StateCreator } from 'zustand';
import type { ClashReview } from '@ifc-lite/clash';
import { DEFAULT_CLASH_REVIEW_STATUS } from '@ifc-lite/clash';
import { exclusionRuleKey, type ClashExclusionRule } from '@/lib/clash/exclusions';
import {
  defaultPresets,
  saveExclusions,
  presetsStoreIdentically,
  savePresets,
  saveReviews,
  saveSettings,
  settingsAlreadyStored,
  validatePresetName,
  validateSelector,
  storedPresetToPreset,
  type SaveResult,
} from '@/lib/clash/persistence';
import { deriveGroups } from './clash-result-projection';
import { notifyClashDecision } from '@/lib/clash/host-decisions';
import { saveFailure } from '@/lib/storage/save-result';
import type { ClashSlice } from './clashSlice.types';

type ClashRuleSetActions = Pick<ClashSlice,
  | 'setClashHostRules'
  | 'setClashHostRuleEnabled'
  | 'createClashPreset'
  | 'updateClashPreset'
  | 'deleteClashPreset'
  | 'setClashPresetEnabled'
  | 'resetClashPresets'
  | 'importClashPresets'
  | 'setClashReview'
  | 'addClashExclusion'
  | 'removeClashExclusion'
  | 'setClashExclusionEnabled'
  | 'clearClashExclusions'
  | 'toggleClashStatusFilter'
  | 'applyClashFlavorConfig'
>;

export const createClashRuleSetActions = (
  set: Parameters<StateCreator<ClashSlice>>[0],
  get: Parameters<StateCreator<ClashSlice>>[1],
): ClashRuleSetActions => {
  /**
   * Commit an exclusion-list change only if it persisted, then re-derive the
   * visible result from the untouched raw run.
   */
  const commitExclusions = (next: ClashExclusionRule[]): SaveResult => {
    const result = saveExclusions(next);
    if (!result.ok) return result;
    const state = get();
    set({
      clashExclusions: next,
      ...deriveGroups(state, state.clashRawResult, next, state.clashClusterEpsilon, false),
    });
    return result;
  };

  return {
    setClashHostRules: (clashHostRules) => set({ clashHostRules }),
    setClashHostRuleEnabled: (id, enabled) =>
      set((s) => (s.clashHostRules
        ? { clashHostRules: { ...s.clashHostRules, rules: s.clashHostRules.rules.map((rule) => (rule.id === id ? { ...rule, enabled } : rule)) } }
        : {})),

    createClashPreset: (input) => {
      const name = validatePresetName(input.name);
      const selectorA = validateSelector(input.selectorA);
      const selectorB = validateSelector(input.selectorB);
      if (!name || !selectorA || !selectorB) {
        return saveFailure('serialize', 'notices.save.ruleIncomplete');
      }
      // Built through the same projection every READ path uses, so a preset
      // created here and read back serializes to identical bytes —
      // `presetsStoreIdentically` compares those bytes, key order included.
      const id = `custom-${crypto.randomUUID()}`;
      const description = input.description?.trim() ?? '';
      const preset = storedPresetToPreset(
        { ...input, id, name, description, selectorA, selectorB, enabled: true, builtin: false },
        false,
      );
      const next = [...get().clashPresets, preset];
      const result = savePresets(next);
      if (result.ok) set({ clashPresets: next });
      return result;
    },

    updateClashPreset: (id, patch) => {
      const next = get().clashPresets.map((p) => (p.id === id ? { ...p, ...patch } : p));
      const result = savePresets(next);
      if (result.ok) set({ clashPresets: next });
      return result;
    },

    deleteClashPreset: (id) => {
      const target = get().clashPresets.find((p) => p.id === id);
      // Built-ins are reset, never deleted. Nothing was asked of storage, so
      // this is a success, not a failure the caller should report.
      if (!target || target.builtin) return { ok: true };
      const next = get().clashPresets.filter((p) => p.id !== id);
      const result = savePresets(next);
      if (result.ok) set({ clashPresets: next });
      return result;
    },

    setClashPresetEnabled: (id, enabled) => {
      const next = get().clashPresets.map((p) => (p.id === id ? { ...p, enabled } : p));
      const result = savePresets(next);
      if (result.ok) set({ clashPresets: next });
      return result;
    },

    resetClashPresets: () => {
      const next = defaultPresets(); // drops all overrides + customs
      const result = savePresets(next);
      if (result.ok) set({ clashPresets: next });
      return result;
    },

    importClashPresets: (presets) => {
      const next = [...get().clashPresets, ...presets.filter((p) => !p.builtin)];
      const result = savePresets(next);
      if (result.ok) set({ clashPresets: next });
      return result;
    },

    setClashReview: (key, patch) => {
      const map = new Map(get().clashReviews);
      const prev = map.get(key);
      const status = patch.status ?? prev?.status ?? DEFAULT_CLASH_REVIEW_STATUS;
      const comment = (patch.comment ?? prev?.comment ?? '').trim();
      // A disposition belongs to an accepted clash. Omitted, it is kept while the status stays the same,
      // and cleared by a change of status; `null` clears it explicitly.
      const kept = patch.disposition !== undefined ? patch.disposition : patch.status === undefined || patch.status === prev?.status ? prev?.disposition ?? null : null;
      const disposition = status === 'accepted' ? kept : null;
      // Default state (open, no comment) carries no information: drop the entry
      // so storage and the filter counts only reflect real decisions. (#1468)
      if (status === DEFAULT_CLASH_REVIEW_STATUS && comment.length === 0) {
        map.delete(key);
      } else {
        const review: ClashReview = { status, updatedAt: Date.now() };
        if (disposition) review.disposition = disposition;
        if (comment.length > 0) review.comment = comment;
        map.set(key, review);
      }
      const result = saveReviews(map);
      // Reflect the edit optimistically even if persistence hit quota, so the UI
      // stays responsive; the SaveResult lets the caller surface the failure.
      set({ clashReviews: map, clashReviewsSaveRefused: !result.ok });
      // A host that files decisions (ViewerHandle.onClashDecision) hears of it; no-op otherwise.
      notifyClashDecision(key, map.get(key) ?? { status, updatedAt: Date.now() });
      return result;
    },

    addClashExclusion: (rule) => {
      const current = get().clashExclusions;
      const key = exclusionRuleKey(rule);
      const existing = current.find((r) => exclusionRuleKey(r) === key);
      if (existing) {
        // Same pair, either order, same granularity — already excluded. If the
        // existing rule is enabled, nothing was asked of storage, so this is a
        // success, not a failure to report. If it was DISABLED, re-clicking the
        // exclude button must re-enable it: otherwise the button looks broken
        // (no toast, no change, clashes stay visible).
        if (existing.enabled) return { ok: true };
        return commitExclusions(current.map((r) => (r.id === existing.id ? { ...r, enabled: true } : r)));
      }
      return commitExclusions([...current, rule]);
    },

    removeClashExclusion: (id) => {
      const current = get().clashExclusions;
      if (!current.some((r) => r.id === id)) return { ok: true };
      return commitExclusions(current.filter((r) => r.id !== id));
    },

    setClashExclusionEnabled: (id, enabled) =>
      commitExclusions(get().clashExclusions.map((r) => (r.id === id ? { ...r, enabled } : r))),

    clearClashExclusions: () => commitExclusions([]),

    toggleClashStatusFilter: (status) =>
      set((s) => {
        const next = new Set(s.clashStatusFilter);
        if (next.has(status)) next.delete(status);
        else next.add(status);
        return { clashStatusFilter: next };
      }),

    applyClashFlavorConfig: ({ presets, settings }) => {
      // Persist FIRST, commit only if both writes landed: a flavor whose config
      // is shown as applied but was refused by storage silently reverts to the
      // previous flavor's rules on the next reload.
      //
      // The two halves live under two independent localStorage keys and there is
      // no transaction across them, so a half-landed apply (new rule set, old
      // tolerances) is reachable. That state is not one the user can reason
      // about or even see is wrong, so it is undone rather than committed.
      // Presets go first because `savePresets` rejects an over-cap rule set
      // before it touches storage, which makes the common failure a clean no-op.
      const previousPresets = get().clashPresets;
      const presetsResult = savePresets(presets);
      // The same rule the settings write below and the rollback under it both
      // apply, applied to the write that runs FIRST: a refused write that would
      // have stored exactly what is stored already changed nothing, so it must
      // not fail the apply. "Nothing written, nothing to undo" is a statement
      // about the rollback, not a reason to abort — a flavor can carry the rule
      // set that is already stored and differ only in its thresholds (the same
      // pairing the rollback branch below names), and then the presets key
      // needs no write at all and the settings write still has somewhere to go.
      // Aborting here applies neither half and reports "clash rules were not
      // saved" over storage holding exactly those rules.
      //
      // `presetsStoreIdentically` compares the payloads `savePresets` itself
      // builds, so what is compared is what would have been written; it answers
      // `false` for anything it cannot prove identical (an unserializable rule
      // set included), which only ever costs a refusal that was already the old
      // behaviour. Letting the refusal pass does not make the apply succeed on
      // its own: everything below still gates on the settings write.
      if (!presetsResult.ok && !presetsStoreIdentically(previousPresets, presets)) {
        return presetsResult; // nothing written, nothing to undo
      }

      const settingsResult = saveSettings(settings);
      // The same rule the rollback below applies to the presets write, applied
      // to this one: a refused write that would have stored exactly what is
      // stored already changed nothing, so it must not fail the apply. A flavor
      // can carry the settings that are on disk and differ only in its rule set
      // — flavors that share the thresholds and swap the rules around them —
      // and then the settings key needs no write at all: the presets write
      // above landed, and both keys already hold the flavor's config. Aborting
      // here would roll that write back and report "clash settings were not
      // saved" over storage holding exactly those settings.
      //
      // `settingsAlreadyStored` compares against the bytes `saveSettings`
      // itself builds, so what is compared is what would have been written; it
      // answers `false` for anything it cannot prove identical, which only ever
      // costs a refusal that was already the old behaviour.
      if (!settingsResult.ok && !settingsAlreadyStored(settings)) {
        // Put the previous rule set back so storage matches the store we are
        // about to leave untouched. This rewrites a payload that fit a moment
        // ago, in place of the one that just replaced it, so it should land.
        const undo = savePresets(previousPresets);
        // A failed undo only strands something if the write it was undoing
        // stored a different rule set than the one already stored. A flavor can
        // carry the rule set that is already stored and differ only in its
        // tolerances, and then the presets write stored the same rule set over
        // itself: storage still holds the previous rule set beside the previous
        // settings, which is exactly what the store holds, so this is an
        // ordinary refused settings write.
        // `presetsStoreIdentically` compares the payloads `savePresets` itself
        // builds, not the arrays, because `presetsToStore` drops unmodified
        // built-ins — two rule sets that differ as arrays can store the same.
        if (!undo.ok && !presetsStoreIdentically(previousPresets, presets)) {
          // The rollback failed too — realistic, since genuine quota exhaustion
          // (as opposed to one blocked key) leaves the disk full for the next
          // write as well. The store is still correct: nothing below this
          // branch runs, so the in-memory flavor never moved. But storage now
          // holds the NEW presets next to the OLD settings, a hybrid the user
          // never chose, and that pair rehydrates as-is on the next reload.
          //
          // There is no third write to retry and no snapshot beyond the one
          // that just failed to fall back to, so a bigger recovery mechanism
          // (re-reading storage back into the store, or a latch that refuses
          // further applies) would be reacting to a failure mode this rare —
          // a full quota surviving two consecutive writes — with a permanent
          // behavior change. What the caller (`ExtensionHostService`, see
          // `host.ts`) already does with a failed `SaveResult` is console.warn
          // it, matching every other refused write in this slice; enrich the
          // message so that warning names the real severity instead of
          // reading like an ordinary "settings not saved" refusal.
          //
          // `reason` carries the same distinction in machine-readable form.
          // Passing `settingsResult.reason` through would report `'quota'` for
          // both halves of this branch — genuine exhaustion is what fails a
          // rollback in the first place — leaving "recovered, storage is
          // consistent" and "stranded, storage is not" indistinguishable in
          // the only field a caller can branch on.
          console.warn(
            '[clash] flavor apply: could not restore the previous rule set after a refused settings write — storage now holds the new rule set with the previous settings:',
            undo.message,
          );
          return {
            ok: false,
            reason: 'rollback_failed',
            shown: { labelKey: 'extensionsFlavors.flavorDialog.reason.clashRollbackFailed' },
            message:
              `${settingsResult.message} The previous rule set could also not be restored ` +
              `(${undo.message}), so saved data may no longer match what is shown.`,
          };
        }
        return settingsResult;
      }

      const state = get();
      set({
        clashPresets: presets,
        clashMode: settings.mode,
        clashTolerance: settings.tolerance,
        clashClearance: settings.clearance,
        clashDuplicateTolerance: settings.duplicateTolerance,
        clashClusterEpsilon: settings.clusterEpsilon,
        clashReportTouch: settings.reportTouch,
        clashGroupBy: settings.groupBy,
        clashSettingsSaveRefused: false,
        // Regroup existing derived results at the flavor's cluster radius in
        // the same commit (see resetClashSettings; `newRun: false` preserves
        // a manual duplicate-scan grouping). (#2535)
        ...deriveGroups(
          state,
          state.clashRawResult,
          state.clashExclusions,
          settings.clusterEpsilon,
          false,
        ),
      });
      return { ok: true };
    },
  };
};
