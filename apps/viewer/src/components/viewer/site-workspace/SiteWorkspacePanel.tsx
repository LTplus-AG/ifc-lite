/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { Globe, Layers3, Map as MapIcon, Move3d, Sun, X } from 'lucide-react';
import type { TranslationKey } from '@/i18n';
import { extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { IconButton } from '@/components/ui/icon-button';
import { PlainButton } from '@/components/ui/plain-button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { isFeatureEnabled, subscribeFeatureSelection } from '@/lib/features';
import { getIfcLengthUnitScale, mergeProjectedCRS, supportsStandardGeoreferencing } from '@/lib/geo/effective-georef';
import { posthog } from '@/lib/analytics';
import { isReadOnlyCoordinateOperation } from '@/components/viewer/properties/georef-notices';
import { isVerticalDatumTarget, saveGeorefField } from '@/components/viewer/properties/georef-authoring';
import { useSiteWorkspaceRequest, type SiteWorkspaceTab } from '@/lib/site-workspace/navigation';
import { SiteWorkspaceLocation } from './SiteWorkspaceLocation';
import { MapDisplayPanel } from './MapDisplayPanel';
import { PlacementPanel } from '@/components/viewer/placement/PlacementPanel';
import { SiteContextSection } from '@/components/viewer/site-context/SiteContextSection';
import { FloodCheckSection } from '@/components/viewer/site-context/FloodCheckSection';
import { EnvironmentPanel } from '@/components/viewer/EnvironmentPanel';

const TABS: Array<{ id: SiteWorkspaceTab; labelKey: TranslationKey; Icon: typeof Globe }> = [
  { id: 'location', labelKey: 'properties.locationMap.heading', Icon: Globe },
  { id: 'placement', labelKey: 'placementPanel.title', Icon: Move3d },
  { id: 'layers', labelKey: 'terrainImagery.tiles.layers', Icon: Layers3 },
  { id: 'map', labelKey: 'viewportLighting.sunSkyPanel.cesium.baseMapLabel', Icon: MapIcon },
  { id: 'environment', labelKey: 'viewportLighting.sunSkyPanel.header.title', Icon: Sun },
];

function firstHostModelId(models: ReadonlyMap<string, unknown>, contextIds: Pick<ReadonlyMap<string, unknown>, 'has'>): string | null {
  for (const id of models.keys()) if (!contextIds.has(id)) return id;
  return null;
}

export function SiteWorkspacePanel({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const request = useSiteWorkspaceRequest();
  const models = useViewerStore((state) => state.models);
  const siteContextModels = useViewerStore((state) => state.siteContextModels);
  const activeModelId = useViewerStore((state) => state.activeModelId);
  const selectedModelId = useViewerStore((state) => state.selectedModelId);
  const georefMutations = useViewerStore((state) => state.georefMutations);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const thirdPartyEnabled = useSyncExternalStore(
    subscribeFeatureSelection,
    () => isFeatureEnabled('privacy.third-party'),
  );
  const placementAvailable = useSyncExternalStore(
    subscribeFeatureSelection,
    () => isFeatureEnabled('edit.placement'),
  );
  const modelEditEnabled = useSyncExternalStore(
    subscribeFeatureSelection,
    () => isFeatureEnabled('edit.model'),
  );
  const environmentAvailable = useSyncExternalStore(
    subscribeFeatureSelection,
    () => isFeatureEnabled('view.environment'),
  );

  const isTabAvailable = useCallback((id: SiteWorkspaceTab): boolean => {
    if (id === 'placement') return placementAvailable;
    if (id === 'layers' || id === 'map') return thirdPartyEnabled;
    if (id === 'environment') return environmentAvailable;
    return true;
  }, [environmentAvailable, placementAvailable, thirdPartyEnabled]);

  const [tabSelection, setTabSelection] = useState<{ revision: number; tab: SiteWorkspaceTab }>(() => ({
    revision: request.revision,
    tab: request.tab,
  }));
  const rawTab = tabSelection.revision === request.revision ? tabSelection.tab : request.tab;
  // Never land on a feature-disabled tab even via direct `requestSiteWorkspace(...)` calls.
  const tab: SiteWorkspaceTab = isTabAvailable(rawTab) ? rawTab : 'location';

  const hostModelId = useMemo(() => {
    const isHost = (id: string | null) => !!id && models.has(id) && !siteContextModels.has(id);
    if (isHost(activeModelId)) return activeModelId;
    if (isHost(selectedModelId)) return selectedModelId;
    return firstHostModelId(models, siteContextModels);
  }, [activeModelId, models, selectedModelId, siteContextModels]);
  const hostModels = useMemo(() => [...models.values()].filter((model) => !siteContextModels.has(model.id)), [models, siteContextModels]);
  const hostModel = hostModelId ? models.get(hostModelId) : undefined;
  const hostGeoref = useMemo(() => {
    const dataStore = hostModel?.ifcDataStore;
    return dataStore ? extractGeoreferencingOnDemand(dataStore) : null;
  }, [hostModel?.ifcDataStore]);
  const mergedCRS = useMemo(() => {
    const lengthUnitScale = hostModel?.ifcDataStore ? getIfcLengthUnitScale(hostModel.ifcDataStore) : 1;
    return mergeProjectedCRS(hostGeoref?.projectedCRS, hostModelId ? georefMutations.get(hostModelId)?.projectedCRS : undefined, lengthUnitScale);
  }, [georefMutations, hostGeoref, hostModel?.ifcDataStore, hostModelId]);
  const georefEditable = placementAvailable && modelEditEnabled
    && !!hostModelId && !!mergedCRS && supportsStandardGeoreferencing(hostModel?.schemaVersion, hostGeoref)
    && !isReadOnlyCoordinateOperation(hostGeoref)
    && isVerticalDatumTarget(hostModelId, siteContextModels);
  const handleConfirmVerticalDatum = useCallback((verticalCrs: string) => {
    if (!hostModelId || !georefEditable || !mergedCRS) return;
    const wasEditing = useViewerStore.getState().editEnabled;
    if (saveGeorefField(hostModelId, t, 'projectedCRS', 'verticalDatum', verticalCrs, mergedCRS.verticalDatum)) {
      posthog.capture('georeference_set', { method: 'crs_field', entity: 'projectedCRS', field: 'verticalDatum' });
      // The write needs the Model workspace, but one declaration is no request to start modelling.
      if (!wasEditing) useViewerStore.getState().exitModelWorkspace();
    }
  }, [georefEditable, hostModelId, mergedCRS, t]);

  const selectHost = (modelId: string) => {
    const state = useViewerStore.getState();
    state.setActiveModel(modelId);
    state.setSelectedModelId(modelId);
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentId: SiteWorkspaceTab) => {
    const enabled = TABS.filter((entry) => isTabAvailable(entry.id));
    if (enabled.length === 0) return;
    const index = enabled.findIndex((entry) => entry.id === currentId);
    let nextIndex = -1;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % enabled.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + enabled.length) % enabled.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = enabled.length - 1;
    if (nextIndex < 0) return;
    event.preventDefault();
    const nextTab = enabled[nextIndex].id;
    setTabSelection({ revision: request.revision, tab: nextTab });
    tabRefs.current[nextTab]?.focus();
  };

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={t('ribbon.view.siteGroup')}>
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <Globe className="h-4 w-4 text-muted-foreground" />
        <span className="flex-1 text-sm font-medium">{t('ribbon.view.siteGroup')}</span>
        <IconButton label={t('siteContext.workspace.close')} className="h-6 w-6" onClick={onClose}>
          <X className="h-3.5 w-3.5" />
        </IconButton>
      </header>

      <div className="border-b px-2 pt-2">
        {hostModelId && (
          <div className="mb-2 flex items-center gap-2 px-1 text-xs text-muted-foreground">
            <span>{t('properties.modelMetadata.unknownModel')}</span>
            {hostModels.length > 1 ? (
              <Select value={hostModelId} onValueChange={selectHost}>
                <SelectTrigger aria-label={t('properties.modelMetadata.unknownModel')} className="h-7 min-w-0 flex-1 whitespace-normal text-left text-xs text-foreground wrap-anywhere [&>svg]:shrink-0"><SelectValue /></SelectTrigger>
                {/* File names can be longer than a phone is wide: wrap them, so the list stays on screen. */}
                <SelectContent style={{ maxWidth: 'var(--radix-select-content-available-width)' }}>
                  {hostModels.map((model) => <SelectItem key={model.id} value={model.id} className="wrap-anywhere">{model.name}</SelectItem>)}
                </SelectContent>
              </Select>
            ) : <span className="truncate font-medium text-foreground">{models.get(hostModelId)?.name}</span>}
          </div>
        )}
        <div role="tablist" aria-label={t('ribbon.view.siteGroup')} className="flex flex-wrap gap-1 pb-2">
          {TABS.map(({ id, labelKey, Icon }) => {
            const available = isTabAvailable(id);
            return (
              <PlainButton
                key={id}
                ref={(el) => { tabRefs.current[id] = el; }}
                role="tab"
                id={`site-workspace-tab-${id}`}
                tabIndex={tab === id ? 0 : -1}
                aria-selected={tab === id}
                aria-controls="site-workspace-content"
                disabled={!available}
                onClick={() => { if (available) setTabSelection({ revision: request.revision, tab: id }); }}
                onKeyDown={(event) => handleTabKeyDown(event, id)}
                className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted aria-selected:bg-muted aria-selected:text-foreground disabled:opacity-50"
              >
                <Icon className="h-3.5 w-3.5" />{t(labelKey)}
              </PlainButton>
            );
          })}
        </div>
      </div>

      {/* `relative` contains the visually hidden labels: without it they stretch the app frame, and scrolling to a section moves the whole app. */}
      <div id="site-workspace-content" role="tabpanel" aria-labelledby={`site-workspace-tab-${tab}`} className="relative min-h-0 flex-1 overflow-auto">
        {tab === 'location' && <SiteWorkspaceLocation modelId={hostModelId} />}
        {tab === 'placement' && placementAvailable && <PlacementPanel />}
        {tab === 'layers' && thirdPartyEnabled && (hostModelId ? <div className="flex flex-col gap-2 p-2"><SiteContextSection modelId={hostModelId} editable={placementAvailable && modelEditEnabled} onConfirmVerticalDatum={georefEditable ? handleConfirmVerticalDatum : undefined} /><FloodCheckSection key={hostModelId} modelId={hostModelId} /></div> : <p className="p-3 text-xs text-muted-foreground">{t('siteContext.command.noModel')}</p>)}
        {tab === 'map' && thirdPartyEnabled && <MapDisplayPanel />}
        {tab === 'environment' && environmentAvailable && <EnvironmentPanel />}
      </div>
    </section>
  );
}
