/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IfcSite RefLatitude / RefLongitude / RefElevation in the Georeference
 * panel (#10659), editable as the SDK's `bim.georef.setSite` writes them
 * (`site-location-write.ts`): one undo step per save.
 *
 * A site without a location needs both coordinates in one write, so a
 * coordinate entered alone is held here until the other one is entered.
 * Values entered while the authoring runtime still loads wait here too, and
 * are written in one step with what is held by then: all of them or none.
 * What is held or waits outlives the panel, for as long as its model is loaded.
 * Shown only for a model with exactly one IfcSite. Mounted through
 * `georef-diagnosis-gate` (`React.lazy`) with the SDK code it uses.
 */

import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { Landmark } from 'lucide-react';
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { toast } from '@/components/ui/toast';
import { posthog } from '@/lib/analytics';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { shownRefusal } from '@/lib/refusal';
import { readSiteLocation, writeSiteLocation, type SiteLocationAttribute } from '@/lib/geo/site-location-write';
import { siteWriteAllowed } from '@/lib/geo/georef-diagnosis';
import { beginSiteEdit, withGeorefMutationRuntime } from './georef-authoring';
import { GeorefRow } from './georef-rows';
import { INSPECTOR_COUNT, InspectorSectionTrigger } from './inspector-ui';

export interface GeorefSiteSectionProps {
  modelId: string;
  editable?: boolean;
}

type SiteValues = Partial<Record<SiteLocationAttribute, number>>;
type SiteEntry = { attribute: SiteLocationAttribute; value: number };
type SiteLive = Readonly<Record<SiteLocationAttribute, number | null>>;
/** `base`: the site's own values when `held` was recorded. */
interface SiteDraft { held: SiteValues; base: SiteLive; waiting: readonly SiteEntry[] }

const NO_DRAFT: SiteDraft = { held: {}, base: { RefLatitude: null, RefLongitude: null, RefElevation: null }, waiting: [] };
/** What is held and still applies: not once redo or another edit has changed the site's own value since. The coordinates go as a pair. */
function heldFor({ held, base }: SiteDraft, live: SiteLive): SiteValues {
  const { RefElevation, ...coordinates } = held;
  const sameLocation = base.RefLatitude === live.RefLatitude && base.RefLongitude === live.RefLongitude;
  return {
    ...(sameLocation ? coordinates : {}),
    ...(RefElevation !== undefined && base.RefElevation === live.RefElevation ? { RefElevation } : {}),
  };
}
/** The drafts of each loaded store by `modelId#siteId`, and a number that names the store. A model reloaded under the same id starts afresh. */
const siteDrafts = new WeakMap<IfcDataStore, { id: number; drafts: Map<string, SiteDraft> }>();
let lastStoreId = 0;
const listeners = new Set<() => void>();

/** Active held drafts watched against store mutations so superseded coordinates are permanently pruned even when closed (#15338). */
const watchedHeld = new Map<string, { store: IfcDataStore; modelId: string; siteKey: string }>();
let stopStoreWatch: (() => void) | null = null;
let lastObservedVersion = -1;
let lastObservedModels: unknown = null;
let lastObservedViews: unknown = null;

function watchKey(store: IfcDataStore, siteKey: string): string {
  return `${draftsOf(store).id}/${siteKey}`;
}
function ensureStoreWatch(): void {
  if (watchedHeld.size === 0) {
    stopStoreWatch?.();
    stopStoreWatch = null;
    lastObservedVersion = -1;
    lastObservedModels = null;
    lastObservedViews = null;
    return;
  }
  if (stopStoreWatch) return;
  const initial = useViewerStore.getState();
  lastObservedVersion = initial.mutationVersion;
  lastObservedModels = initial.models;
  lastObservedViews = initial.mutationViews;
  stopStoreWatch = useViewerStore.subscribe((state) => {
    if (
      state.mutationVersion === lastObservedVersion
      && state.models === lastObservedModels
      && state.mutationViews === lastObservedViews
    ) {
      return;
    }
    lastObservedVersion = state.mutationVersion;
    lastObservedModels = state.models;
    lastObservedViews = state.mutationViews;
    let changed = false;
    for (const [key, entry] of watchedHeld) {
      if (state.models.get(entry.modelId)?.ifcDataStore !== entry.store) {
        watchedHeld.delete(key);
        continue;
      }
      const current = readDraft(entry.store, entry.siteKey);
      const heldKeys = Object.keys(current.held);
      if (heldKeys.length === 0) {
        watchedHeld.delete(key);
        continue;
      }
      const live = readSiteLocation(entry.store, state.mutationViews.get(entry.modelId) ?? null)?.values;
      const remaining = live ? heldFor(current, live) : {};
      if (Object.keys(remaining).length < heldKeys.length) {
        draftsOf(entry.store).drafts.set(entry.siteKey, { ...current, held: remaining });
        if (Object.keys(remaining).length === 0) watchedHeld.delete(key);
        changed = true;
      }
    }
    if (watchedHeld.size === 0) ensureStoreWatch();
    if (changed) for (const listener of listeners) listener();
  });
}

function draftsOf(store: IfcDataStore) {
  let entry = siteDrafts.get(store);
  if (!entry) siteDrafts.set(store, entry = { id: ++lastStoreId, drafts: new Map() });
  return entry;
}
const readDraft = (store: IfcDataStore, key: string): SiteDraft => draftsOf(store).drafts.get(key) ?? NO_DRAFT;
function updateDraft(store: IfcDataStore, modelId: string, key: string, next: Partial<SiteDraft>): void {
  const merged = { ...readDraft(store, key), ...next };
  draftsOf(store).drafts.set(key, merged);
  const wk = watchKey(store, key);
  if (Object.keys(merged.held).length > 0) watchedHeld.set(wk, { store, modelId, siteKey: key });
  else watchedHeld.delete(wk);
  ensureStoreWatch();
  for (const listener of listeners) listener();
}
function subscribeDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const ATTRIBUTES: readonly SiteLocationAttribute[] = ['RefLatitude', 'RefLongitude', 'RefElevation'];

export default function GeorefSiteSection({ modelId, editable }: GeorefSiteSectionProps) {
  const { t, locale } = useTranslation();
  const store = useViewerStore((s) => s.models.get(modelId)?.ifcDataStore ?? null);
  const view = useViewerStore((s) => s.mutationViews.get(modelId) ?? null);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const [open, setOpen] = useState(false);
  // mutationVersion: the view's positional edits change in place, so identity alone would not re-read them.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const site = useMemo(() => (store ? readSiteLocation(store, view) : null), [store, view, mutationVersion]);
  // A held or waiting value belongs to one loaded model's site, and is never shown for or written with another's.
  const siteKey = site ? `${modelId}#${site.siteId}` : '';
  const draft = useSyncExternalStore(subscribeDrafts, () => (store ? readDraft(store, siteKey) : NO_DRAFT));
  const pending: SiteValues = site ? heldFor(draft, site.values) : {};
  for (const entry of draft.waiting) pending[entry.attribute] = entry.value;

  const save = useCallback((attribute: SiteLocationAttribute, value: string | number) => {
    if (!store || !site || typeof value !== 'number') return;
    updateDraft(store, modelId, siteKey, { waiting: [...readDraft(store, siteKey).waiting, { attribute, value }] });
    /** Take what waits for this site out of the draft. */
    const takeWaiting = () => {
      const { waiting } = readDraft(store, siteKey);
      updateDraft(store, modelId, siteKey, { waiting: [] });
      return waiting;
    };
    withGeorefMutationRuntime(modelId, t, () => {
      const entries = takeWaiting();
      if (entries.length === 0) return; // written together with an earlier value
      const state = useViewerStore.getState();
      // Read again: the site may have changed since this row was drawn, or its panel closed.
      const live = readSiteLocation(store, state.mutationViews.get(modelId) ?? null)?.values ?? site.values;
      if (state.models.get(modelId)?.ifcDataStore !== store) {
        toast.error(t('properties.georef.changeNotSaved')); // replaced since this row was drawn
        return;
      }
      const values = heldFor(readDraft(store, siteKey), live);
      for (const entry of entries) values[entry.attribute] = entry.value;
      const input = { siteId: site.siteId, ...values };
      // Enter Edit mode only for a write that will happen, not for a value that is held or refused.
      if (siteWriteAllowed(store, state.mutationViews.get(modelId) ?? null, input) && !beginSiteEdit(modelId, t)) return;
      const outcome = writeSiteLocation(modelId, input);
      if (outcome.ok) {
        updateDraft(store, modelId, siteKey, { held: {} });
        for (const field of new Set(entries.map((entry) => entry.attribute))) {
          posthog.capture('georeference_set', { method: 'site_field', field });
        }
      } else if (outcome.code === 'MISSING_INPUT') {
        updateDraft(store, modelId, siteKey, { held: values, base: live });
        toast.info(t('properties.georef.site.needsBoth'));
      } else {
        toast.error(t('properties.georef.site.writeRefused', { message: shownRefusal(outcome.refusal, t) }));
      }
    }, { onDropped: takeWaiting });
  }, [modelId, site, siteKey, store, t]);

  if (!store || !site) return null;
  const storeId = draftsOf(store).id;
  const shown = (attribute: SiteLocationAttribute) => pending[attribute] ?? site.values[attribute];
  const lat = shown('RefLatitude'), lon = shown('RefLongitude');
  const degrees = (v: number) => `${formatLocaleNumber(locale, v, { maximumFractionDigits: 6 })}°`;

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="border-b border-border">
      <InspectorSectionTrigger
        icon={<Landmark className="h-3 w-3 text-muted-foreground shrink-0" />}
        title={t('properties.georef.site.heading')}
        trailing={!open && lat != null && lon != null
          ? <span className={INSPECTOR_COUNT} data-testid="georef-site-summary">{degrees(lat)}, {degrees(lon)}</span>
          : undefined}
      />
      <CollapsibleContent>
        <div className="divide-y divide-border border-t border-border">
          {ATTRIBUTES.map((attribute) => (
            <GeorefRow
              key={`${storeId}/${siteKey}/${attribute}`} // an open editor ends with the model it was opened for
              label={attribute}
              value={shown(attribute)}
              suffix={attribute === 'RefElevation' ? undefined : '°'}
              isNumber
              editable={editable}
              isMutated={site.edited[attribute] || pending[attribute] !== undefined}
              fieldEntity="ifcSite"
              fieldName={attribute}
              onSave={(v) => save(attribute, v)}
            />
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
