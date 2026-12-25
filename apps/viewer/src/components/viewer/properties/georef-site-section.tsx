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
import { withGeorefMutationRuntime } from './georef-authoring';
import { GeorefRow } from './georef-rows';
import { INSPECTOR_COUNT, InspectorSectionTrigger } from './inspector-ui';

export interface GeorefSiteSectionProps {
  modelId: string;
  editable?: boolean;
}

type SiteValues = Partial<Record<SiteLocationAttribute, number>>;
type SiteEntry = { attribute: SiteLocationAttribute; value: number };
interface SiteDraft { held: SiteValues; waiting: readonly SiteEntry[] }

const NO_DRAFT: SiteDraft = { held: {}, waiting: [] };
/** The drafts of each loaded store by `modelId#siteId`, and a number that names the store. A model reloaded under the same id starts afresh. */
const siteDrafts = new WeakMap<IfcDataStore, { id: number; drafts: Map<string, SiteDraft> }>();
let lastStoreId = 0;
const listeners = new Set<() => void>();

function draftsOf(store: IfcDataStore) {
  let entry = siteDrafts.get(store);
  if (!entry) siteDrafts.set(store, entry = { id: ++lastStoreId, drafts: new Map() });
  return entry;
}
const readDraft = (store: IfcDataStore, key: string): SiteDraft => draftsOf(store).drafts.get(key) ?? NO_DRAFT;
function updateDraft(store: IfcDataStore, key: string, next: Partial<SiteDraft>): void {
  draftsOf(store).drafts.set(key, { ...readDraft(store, key), ...next });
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
  const pending: SiteValues = { ...draft.held };
  for (const entry of draft.waiting) pending[entry.attribute] = entry.value;

  const save = useCallback((attribute: SiteLocationAttribute, value: string | number) => {
    if (!store || !site || typeof value !== 'number') return;
    updateDraft(store, siteKey, { waiting: [...readDraft(store, siteKey).waiting, { attribute, value }] });
    /** Take what waits for this site out of the draft. */
    const takeWaiting = () => {
      const { waiting } = readDraft(store, siteKey);
      updateDraft(store, siteKey, { waiting: [] });
      return waiting;
    };
    withGeorefMutationRuntime(modelId, t, () => {
      const entries = takeWaiting();
      if (entries.length === 0) return; // written together with an earlier value
      if (useViewerStore.getState().models.get(modelId)?.ifcDataStore !== store) {
        toast.error(t('properties.georef.changeNotSaved')); // replaced since this row was drawn
        return;
      }
      const values: SiteValues = { ...readDraft(store, siteKey).held };
      for (const entry of entries) values[entry.attribute] = entry.value;
      const outcome = writeSiteLocation(modelId, { siteId: site.siteId, ...values });
      if (outcome.ok) {
        updateDraft(store, siteKey, { held: {} });
        for (const field of new Set(entries.map((entry) => entry.attribute))) {
          posthog.capture('georeference_set', { method: 'site_field', field });
        }
      } else if (outcome.code === 'MISSING_INPUT') {
        updateDraft(store, siteKey, { held: values });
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
