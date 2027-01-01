/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import proj4 from 'proj4';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { advance, click, cleanup, render, settle, type, waitFor } from '@/test/render';
import { resolve } from '@/i18n/registry';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { markMapWebglUnsupported, resetMapWebglSupportForTests } from '@/lib/geo/map-webgl-support';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { stubTerrainTiles } from '@/test/terrain-tiles';
import { resetFeaturesForTest } from '@/lib/features';
import { isSurfaceCommandAvailable } from '@/components/viewer/surface-command-features';
import { SURFACE_COMMANDS } from '@/components/viewer/surface-command-registry';
import { useViewerStore } from '@/store';
import { openFloodCheck, openGeorefSection, openSiteContext, openSiteWorkspace } from '@/lib/site-context/site-context-command';
import { getSiteWorkspaceRequest, requestSiteWorkspace, surfacePlacementWorkspace } from '@/lib/site-workspace/navigation';
import { isVerticalDatumTarget } from '@/components/viewer/properties/georef-authoring';
import { startVisualPlacement } from '@/components/viewer/properties/VisualPlacement';
import { CesiumPlacementGizmo } from '@/components/viewer/placement/CesiumPlacementGizmo';
import { GeoreferenceTab } from '@/components/viewer/placement/GeoreferenceTab';
import { clearWorldwideContextPlanCache } from '@/lib/site-context/worldwide-context-plan';
import { siteContextSpatialReference } from '@/lib/site-context/site-context-model';
import { renderPanelBody } from '@/lib/panels/renderPanelBody';
import { EnvironmentPanel } from '@/components/viewer/EnvironmentPanel';
import { WorldContextToggle } from '@/components/viewer/site-context/WorldContextToggle';
import { MapDisplayPanel } from './MapDisplayPanel';
import { SiteWorkspacePanel } from './SiteWorkspacePanel';

const initialState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  resetFeaturesForTest();
  requestSiteWorkspace('location', null);
  clearWorldwideContextPlanCache();
  useViewerStore.setState(initialState, true);
});

/** Picks an option of a dropdown the way a user does: open it, then click the option. */
async function choose(ui: HTMLElement, label: string, option: string): Promise<void> {
  const trigger = ui.querySelector(`[role="combobox"][aria-label="${label}"]`);
  assert.ok(trigger, `${label} is offered`);
  click(trigger);
  await advance(0);
  const item = [...document.querySelectorAll('[role="option"]')].find(node => node.textContent === option);
  assert.ok(item, option);
  click(item);
  await advance(0);
}

describe('Site workspace navigation', () => {
  it('allows datum confirmation for a sole host with unknown vertical placement and blocks ambiguous federations', () => {
    const host = fixtureModel('paris.ifc');
    useViewerStore.setState({ ...fixtureModels(host), siteContextModels: new Map() });
    assert.equal(isVerticalDatumTarget(host.id), true, 'a sole host can explicitly declare its matching vertical datum');

    const peer = fixtureModel('peer.ifc', { idOffset: 1_000_000 });
    useViewerStore.setState({ ...fixtureModels(host, peer), siteContextModels: new Map() });
    assert.equal(isVerticalDatumTarget(host.id), false, 'an unanchored federation cannot mutate one model by guess');
  });

  it('still lets the sole host declare its datum while loaded surroundings have one of their own', () => {
    const host = fixtureModel('paris.ifc');
    const coordinateInfo: CoordinateInfo = {
      originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false,
      originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 9, y: 9, z: 9 } }, shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 9, y: 9, z: 9 } },
    };
    const surroundings = {
      ...fixtureModel('terrain.glb', { idOffset: 1_000_000 }),
      geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo },
      spatialReference: siteContextSpatialReference({ origin: [653210, 6862010, 35], crs: 'EPSG:2154', verticalCrs: 'EPSG:5720' }, 'terrain', false),
    };
    useViewerStore.setState({ ...fixtureModels(host, surroundings), siteContextModels: new Map() });
    assert.equal(isVerticalDatumTarget(surroundings.id), true, 'the surroundings carry a complete height reference');

    const info = { kind: 'terrain' as const, attribution: [], issues: [], complete: true, origin: [653210, 6862010, 35] as [number, number, number] };
    useViewerStore.setState({ siteContextModels: new Map([[surroundings.id, info]]) });
    assert.equal(isVerticalDatumTarget(host.id), true);
    assert.equal(isVerticalDatumTarget(surroundings.id), false);
  });

  it('uncovers a docked Site panel when placement starts with the sidebar folded away, and leaves a floating one alone', () => {
    const store = useViewerStore.getState;
    store().openPanelInHome('site', 'programmatic');
    store().setSidebarMode('collapsed');
    surfacePlacementWorkspace(store(), 'paris.ifc');
    assert.equal(store().sidebarMode, 'expanded');
    assert.equal(store().sidebarActivePanel, 'site');
    assert.equal(getSiteWorkspaceRequest().tab, 'placement');

    act(() => store().setRightPanelCollapsed(true));
    surfacePlacementWorkspace(store(), 'paris.ifc');
    assert.equal(store().rightPanelCollapsed, false, 'the sheet of a phone opens too');

    store().setPanelPoppedOut('site', true);
    store().setSidebarMode('collapsed');
    surfacePlacementWorkspace(store(), 'paris.ifc');
    assert.equal(store().sidebarMode, 'collapsed', 'a Site panel in its own window is visible already');
    assert.ok(store().poppedOutIds.includes('site'), 'the Site panel is in its own window');
  });

  it('waits for the editing code, like the standalone Placement panel', async () => {
    const ui = render(<>{renderPanelBody('site', () => undefined)}</>);
    assert.ok(ui.querySelector('output[aria-live="polite"]'), 'the panel says that it is loading');
    assert.equal(ui.querySelector('[role="tab"]') === null, true, 'nothing can be edited yet');
    await waitFor(() => Boolean(ui.querySelector('#site-workspace-tab-placement')), 'the panel follows');
  });

  it('keeps the chosen host model active and routes existing georeference/context entry points into the right tab', async () => {
    const first = fixtureModel('eiffel.ifc');
    const second = fixtureModel('corpus.ifc', { idOffset: 1_000_000 });
    useViewerStore.setState({ ...fixtureModels(first, second), activeModelId: first.id, selectedModelId: first.id, cesiumIonToken: 'test-token' });

    const ui = render(<SiteWorkspacePanel onClose={() => undefined} />);
    await choose(ui, 'Model', second.name);
    assert.equal(useViewerStore.getState().activeModelId, second.id);
    assert.equal(useViewerStore.getState().selectedModelId, second.id);

    act(() => openGeorefSection(first.id, 'addGeoref'));
    assert.equal(useViewerStore.getState().sidebarActivePanel, 'site');
    assert.equal(useViewerStore.getState().activeModelId, first.id);
    assert.equal(ui.querySelector('[role="tab"][id="site-workspace-tab-location"]')?.getAttribute('aria-selected'), 'true');

    act(() => openSiteContext());
    assert.equal(useViewerStore.getState().sidebarActivePanel, 'site');
    assert.equal(ui.querySelector('[role="tab"][id="site-workspace-tab-layers"]')?.getAttribute('aria-selected'), 'true');

    const mapTab = ui.querySelector<HTMLButtonElement>('[role="tab"][id="site-workspace-tab-map"]');
    assert.ok(mapTab, 'the map tab is offered');
    click(mapTab);
    assert.equal(mapTab.getAttribute('aria-selected'), 'true');
    const before = useViewerStore.getState().cesiumDataSource;
    const other = before === 'osm-buildings' ? 'osmMap' as const : 'osmBuildings' as const;
    await choose(ui, resolve('viewportLighting.sunSkyPanel.cesium.baseMapAria'), resolve(`viewportLighting.sunSkyPanel.cesium.contextSources.${other}.label`));
    assert.equal(useViewerStore.getState().cesiumDataSource, other === 'osmMap' ? 'osm-map' : 'osm-buildings');
  });

  it('says that the base map needs the 3D World, and offers to turn it on', () => {
    useViewerStore.setState({ cesiumAvailable: true, cesiumEnabled: false });
    const ui = render(<MapDisplayPanel />);
    const hint = resolve('siteContext.world3d.baseMapHint');
    assert.equal(ui.textContent?.includes(hint), true, 'the hint is shown');
    click(ui.querySelector('button[aria-pressed="false"]')!);
    assert.equal(useViewerStore.getState().cesiumEnabled, true);
    assert.equal(ui.textContent?.includes(hint), false);
  });

  it('offers photorealistic tiles only with a Cesium ion token, and leads to the place where one is kept', () => {
    const { cesiumIonToken, cesiumDataSource } = useViewerStore.getState();
    try {
      const options = (token: string) => {
        useViewerStore.setState({ cesiumAvailable: true, cesiumEnabled: true, cesiumIonToken: token, cesiumDataSource: 'osm-buildings' });
        const ui = render(<WorldContextToggle />);
        return ui.textContent?.includes(resolve('siteContext.world3d.photorealistic')) ?? false;
      };
      assert.deepEqual([options(''), options('own-token')], [false, true]);
      const ui = render(<MapDisplayPanel />);
      assert.ok(ui.textContent?.includes(resolve('viewportLighting.sunSkyPanel.cesium.ionToken')), 'nothing leads to the token field');
    } finally { useViewerStore.setState({ cesiumIonToken, cesiumDataSource, cesiumEnabled: false }); }
  });

  it('switching from a located host to an unlocated one removes Load and opens Location for the new host (#10603)', async t => {
    const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 6, y: 5, z: 4 } };
    const coordinateInfo: CoordinateInfo = {
      shiftedBounds: bounds, originalBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false,
    };
    const geometryResult = { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo };
    const located = {
      ...fixtureModel('Zurich.ifc'), geometryResult,
      spatialReference: spatialReferenceFromIfc({
        coordinateInfo, lengthUnitScale: 1,
        projectedCRS: { id: 3, name: 'EPSG:2056', verticalDatum: 'LN02', mapUnitScale: 1 },
        mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings: 2683000, northings: 1247000, orthogonalHeight: 410 },
      }),
    };
    const local = { ...fixtureModel('Unlocated.ifc', { idOffset: 1_000_000 }), geometryResult, schemaVersion: 'IFC4' as const };
    useViewerStore.setState({ ...fixtureModels(located, local), selectedModelId: located.id, editEnabled: true });
    requestSiteWorkspace('layers', located.id);
    const ui = render(<SiteWorkspacePanel onClose={() => undefined} />);
    const action = (name: string) => [...ui.querySelectorAll('button')].find(b => b.textContent?.trim() === name);
    await waitFor(() => !!action('Load site context'), 'the first site has a load action');
    const fetches = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
    await choose(ui, 'Model', local.name);
    await waitFor(() => !!ui.querySelector('[data-reason="not-georeferenced"]'), 'the unplaced model is identified');
    assert.equal(action('Load site context'), undefined);
    assert.equal(ui.querySelector('[data-testid="swiss-context-section"]'), null);
    assert.equal(fetches.mock.callCount(), 0, 'switching hosts sends no request for the previous site');
    const open = action('Open Location');
    assert.ok(open);
    click(open);
    assert.equal(getSiteWorkspaceRequest().modelId, local.id);
    assert.equal(ui.querySelector('#site-workspace-tab-location')?.getAttribute('aria-selected'), 'true');
    assert.ok(action('Add Georeferencing'));
  });

  it('allows declaring a vertical datum in Layers tab immediately after assigning a mutation-only CRS on a formerly ungeoreferenced IFC', async () => {
    proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');
    const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 12, z: 20 } };
    const coordInfo: CoordinateInfo = {
      shiftedBounds: bounds,
      originalBounds: bounds,
      originShift: { x: 0, y: 0, z: 0 },
      hasLargeCoordinates: false,
    };
    const host = {
      ...fixtureModel('ungeoref-paris.ifc'),
      schemaVersion: 'IFC4' as const,
      geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo: coordInfo },
      spatialReference: undefined,
    };
    useViewerStore.setState({
      ...fixtureModels(host),
      activeModelId: host.id,
      selectedModelId: host.id,
      siteContextModels: new Map(),
      editEnabled: true,
    });
    // Assign Paris EPSG:2154 via georefMutations only (original file had no IfcProjectedCRS).
    useViewerStore.getState().setGeorefFields(host.id, 'projectedCRS', [
      { field: 'name', value: 'EPSG:2154' },
      { field: 'mapUnit', value: 'METRE' },
    ]);
    useViewerStore.getState().setGeorefFields(host.id, 'mapConversion', [
      { field: 'eastings', value: 653210 },
      { field: 'northings', value: 6862010 },
      { field: 'orthogonalHeight', value: 35 },
      { field: 'xAxisAbscissa', value: 1 },
      { field: 'xAxisOrdinate', value: 0 },
      { field: 'scale', value: 1 },
    ]);
    act(() => useViewerStore.getState().exitModelWorkspace());

    const ui = render(<SiteWorkspacePanel onClose={() => undefined} />);
    click(ui.querySelector<HTMLButtonElement>('#site-workspace-tab-layers')!);
    const declare = () => [...ui.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Declare NGF-IGN69 height (EPSG:5720)');
    await waitFor(() => Boolean(declare()), 'Declare EPSG:5720 button renders in Site Layers tab for mutation-only CRS');
    const declareBtn = declare();
    assert.ok(declareBtn, 'Declare EPSG:5720 button must be offered for formerly ungeoreferenced Paris host');
    click(declareBtn);
    await settle();
    assert.equal(useViewerStore.getState().georefMutations.get(host.id)?.projectedCRS?.verticalDatum, 'EPSG:5720');
    const { editEnabled, workspaceMode } = useViewerStore.getState();
    assert.deepEqual({ editEnabled, workspaceMode }, { editEnabled: false, workspaceMode: 'view' }, 'a declaration does not start modelling');
  });

  it('Location puts the ground floor, not the basement, on the terrain', () => {
    const bounds = { min: { x: 0, y: -6, z: 0 }, max: { x: 20, y: 12, z: 20 } };
    const coordinateInfo: CoordinateInfo = {
      shiftedBounds: bounds, originalBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false,
    };
    const base = fixtureModel('basement.ifc');
    const host = {
      ...base,
      schemaVersion: 'IFC4' as const,
      ifcDataStore: {
        ...base.ifcDataStore!,
        spatialHierarchy: { storeyElevations: new Map([[10, -6], [11, 0], [12, 3]]) },
      } as unknown as NonNullable<typeof base.ifcDataStore>,
      geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo },
    };
    useViewerStore.setState({
      ...fixtureModels(host),
      activeModelId: host.id, selectedModelId: host.id, siteContextModels: new Map(), editEnabled: true,
      cesiumEnabled: true, cesiumSourceModelId: host.id, cesiumTerrainHeight: 100, cesiumTerrainSaveHeight: 100,
    });
    useViewerStore.getState().setGeorefFields(host.id, 'projectedCRS', [
      { field: 'name', value: 'EPSG:2056' }, { field: 'mapUnit', value: 'METRE' },
    ]);
    useViewerStore.getState().setGeorefFields(host.id, 'mapConversion', [
      { field: 'eastings', value: 2683100 }, { field: 'northings', value: 1247900 }, { field: 'orthogonalHeight', value: 35 },
      { field: 'xAxisAbscissa', value: 1 }, { field: 'xAxisOrdinate', value: 0 }, { field: 'scale', value: 1 },
    ]);

    const ui = render(<SiteWorkspacePanel onClose={() => undefined} />);
    const apply = [...ui.querySelectorAll('button')].find(b => b.textContent?.includes('100.0'));
    assert.ok(apply, 'the terrain height can be applied from Site > Location');
    click(apply);
    assert.equal(useViewerStore.getState().georefMutations.get(host.id)?.mapConversion?.orthogonalHeight, 100);
  });

  it('a place picked for one model is dropped, not applied, when another model is chosen', async () => {
    markMapWebglUnsupported('probe_no_context');
    const tiles = stubTerrainTiles(408, { other: (url) => {
      if (url.startsWith('https://nominatim.openstreetmap.org/search')) return Response.json([{ lat: '47.3769', lon: '8.5417', display_name: 'Zurich HB' }]);
      return new Response('', { status: 404 });
    } });
    try {
      const first = { ...fixtureModel('a.ifc'), schemaVersion: 'IFC4' as const };
      const second = { ...fixtureModel('b.ifc', { idOffset: 1_000_000 }), schemaVersion: 'IFC4' as const };
      useViewerStore.setState({ ...fixtureModels(first, second), activeModelId: first.id, selectedModelId: first.id, siteContextModels: new Map(), editEnabled: true });
      for (const { id } of [first, second]) {
        useViewerStore.getState().setGeorefFields(id, 'projectedCRS', [{ field: 'name', value: 'EPSG:32632' }, { field: 'mapUnit', value: 'METRE' }]);
        useViewerStore.getState().setGeorefFields(id, 'mapConversion', [
          { field: 'eastings', value: 500000 }, { field: 'northings', value: 5200000 }, { field: 'orthogonalHeight', value: 0 },
        ]);
      }
      const ui = render(<SiteWorkspacePanel onClose={() => undefined} />);
      const button = (text: string) => [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes(text));
      const search = () => ui.querySelector<HTMLButtonElement>(`button[aria-label="${resolve('properties.locationMap.searchTooltip')}"]`);
      await waitFor(() => search() !== null, 'the place search is offered');
      click(search()!);
      type(ui.querySelector<HTMLInputElement>(`input[aria-label="${resolve('properties.locationMap.searchPlaceholder')}"]`)!, 'Zurich');
      await waitFor(() => Boolean(button('Zurich HB')), 'the place is found');
      click(button('Zurich HB')!);
      const applyLabel = resolve('properties.locationMap.applyToEastingsNorthingsHeight');
      await waitFor(() => button(applyLabel)?.disabled === false, 'the place can be applied to the first model');

      await choose(ui, 'Model', second.name);
      await settle();
      assert.equal(Boolean(button(applyLabel)), false, 'nothing is left to apply to the second model');
      assert.equal(useViewerStore.getState().georefMutations.get(second.id)?.mapConversion?.eastings, 500000);
    } finally {
      resetMapWebglSupportForTests();
      tiles.restore();
    }
  });

  it('the settings of both surroundings sections survive a change of tab', async () => {
    proj4.defs('EPSG:2056', '+proj=somerc +lat_0=46.95240555555556 +lon_0=7.439583333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +units=m +no_defs');
    proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m +no_defs');
    const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 12, z: 20 } };
    const coordinateInfo: CoordinateInfo = { shiftedBounds: bounds, originalBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false };
    for (const [name, crs, eastings, northings, datum] of [
      ['zurich.ifc', 'EPSG:2056', 2683100, 1247900, 'LN02'], ['paris.ifc', 'EPSG:2154', 653210, 6862010, 'IGN69'],
    ] as const) {
      const host = {
        ...fixtureModel(name), ifcDataStore: null,
        geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo },
        spatialReference: spatialReferenceFromIfc({
          coordinateInfo, lengthUnitScale: 1,
          projectedCRS: { id: 3, name: crs, mapUnitScale: 1, verticalDatum: datum },
          mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings, northings, orthogonalHeight: 35 },
        }),
      };
      useViewerStore.setState({ ...fixtureModels(host), activeModelId: host.id, selectedModelId: host.id, siteContextModels: new Map() });
      const ui = render(<SiteWorkspacePanel onClose={() => undefined} />);
      const open = (tab: string) => click(ui.querySelector<HTMLButtonElement>(`#site-workspace-tab-${tab}`)!);
      const radius = () => ui.querySelector<HTMLInputElement>('input[type="radio"][value="500"]');
      const terrain = () => [...ui.querySelectorAll('label')].find(label => label.textContent?.trim() === 'Terrain')?.querySelector('input');
      open('layers');
      await waitFor(() => Boolean(radius() && terrain()), `${name}: the settings are shown`);
      click(radius()!);
      await waitFor(() => Boolean(terrain()), `${name}: planned again for the new radius`);
      click(terrain()!);
      open('location');
      assert.equal(radius() === null, true, 'the layer settings are not on this tab');
      open('layers');
      await waitFor(() => Boolean(radius() && terrain()), `${name}: the settings are shown again`);
      assert.deepEqual([radius()?.checked, terrain()?.checked], [true, false], name);
      cleanup();
    }
  });

  it('Environment keeps a shortcut to the base map that moved to Site', async () => {
    useViewerStore.setState({ cesiumEnabled: true, cesiumAvailable: true });
    const ui = render(<EnvironmentPanel />);
    const shortcut = [...ui.querySelectorAll('button')].find(b => b.textContent === 'Base map');
    assert.ok(shortcut, 'the shortcut to the Site panel is shown');
    click(shortcut);
    await waitFor(() => useViewerStore.getState().sidebarActivePanel === 'site', 'Site opens');
    assert.equal(getSiteWorkspaceRequest().tab, 'map');
  });

  it('uses concise localized Layers label, supports WAI-ARIA keyboard tab navigation, and keeps Adjust placement in 3D inside Site → Placement', () => {
    const first = fixtureModel('host-a.ifc');
    const second = fixtureModel('host-b.ifc', { idOffset: 1_000_000 });
    useViewerStore.setState({
      ...fixtureModels(first, second),
      activeModelId: second.id,
      selectedModelId: second.id,
      sidebarActivePanel: 'site',
      editEnabled: true,
    });

    const ui = render(<SiteWorkspacePanel onClose={() => undefined} />);
    const layersTab = ui.querySelector<HTMLButtonElement>('#site-workspace-tab-layers');
    const locationTab = ui.querySelector<HTMLButtonElement>('#site-workspace-tab-location');
    const placementTab = ui.querySelector<HTMLButtonElement>('#site-workspace-tab-placement');
    assert.equal(layersTab?.textContent?.trim(), 'Layers', 'Layers tab uses concise localized label instead of Layer stack');
    assert.notEqual(layersTab?.textContent?.trim(), 'Layer stack');

    // Keyboard navigation: ArrowRight from Location -> Placement -> Layers, Home -> Location, End -> Environment.
    assert.equal(locationTab?.getAttribute('tabindex'), '0');
    assert.equal(placementTab?.getAttribute('tabindex'), '-1');
    act(() => {
      locationTab?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    assert.equal(placementTab?.getAttribute('aria-selected'), 'true');
    assert.equal(placementTab?.getAttribute('tabindex'), '0');
    act(() => {
      placementTab?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    assert.equal(layersTab?.getAttribute('aria-selected'), 'true');
    act(() => {
      layersTab?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    assert.equal(locationTab?.getAttribute('aria-selected'), 'true');

    // Launching 3D visual placement from Site stays inside Site → Placement retaining host model and draft.
    act(() => {
      startVisualPlacement(second.id);
    });
    const afterStart = useViewerStore.getState();
    assert.equal(afterStart.cesiumPlacementEditMode, true);
    assert.equal(afterStart.sidebarActivePanel, 'site', 'must stay inside Site workspace instead of jumping to standalone Placement');
    assert.equal(afterStart.activeModelId, second.id, 'selected host model is preserved');
    assert.equal(afterStart.selectedModelId, second.id);
    assert.equal(placementTab?.getAttribute('aria-selected'), 'true', 'Site switches to its Placement tab');
  });

  it('enforces privacy.third-party offline mode across palette, Site tabs, MapDisplayPanel, and direct tab requests without network bypass', () => {
    const host = fixtureModel('offline-host.ifc');
    useViewerStore.setState({
      ...fixtureModels(host),
      activeModelId: host.id,
      selectedModelId: host.id,
      sidebarActivePanel: 'site',
      editEnabled: true,
    });
    resetFeaturesForTest({ default: 'all', disable: ['privacy.third-party'] });

    // Palette exposes local `view:site` while omitting remote `view:site-context` and `view:flood-check`.
    const paletteIds = new Set(
      SURFACE_COMMANDS
        .filter((c) => c.surfaces.includes('palette') && isSurfaceCommandAvailable(c))
        .map((c) => c.id),
    );
    assert.equal(paletteIds.has('view:site'), true, 'local Site entry stays available in palette offline');
    assert.equal(paletteIds.has('view:site-context'), false, 'remote site-context command hidden when third-party disabled');
    assert.equal(paletteIds.has('view:flood-check'), false, 'remote flood-check command hidden when third-party disabled');

    // Direct MapDisplayPanel render returns empty when third-party is off.
    const directMap = render(<MapDisplayPanel />);
    assert.equal(directMap.querySelector(`[aria-label="${resolve('viewportLighting.sunSkyPanel.cesium.baseMapAria')}"]`) === null, true, 'MapDisplayPanel must not render network controls offline');
    cleanup();

    // Direct tab requests to map/layers and direct command calls cannot bypass into remote tabs.
    const originalFetch = globalThis.fetch;
    const fetchUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetchUrls.push(String(input));
      throw new Error(`unexpected network fetch offline: ${String(input)}`);
    }) as typeof fetch;

    try {
      const ui = render(<SiteWorkspacePanel onClose={() => undefined} />);
      const locationTab = ui.querySelector<HTMLButtonElement>('#site-workspace-tab-location');
      const placementTab = ui.querySelector<HTMLButtonElement>('#site-workspace-tab-placement');
      const layersTab = ui.querySelector<HTMLButtonElement>('#site-workspace-tab-layers');
      const mapTab = ui.querySelector<HTMLButtonElement>('#site-workspace-tab-map');
      const envTab = ui.querySelector<HTMLButtonElement>('#site-workspace-tab-environment');

      assert.ok(ui.textContent?.includes('third-party services are disabled'), 'offline tabs explain why they are disabled');
      assert.equal(layersTab?.disabled, true, 'Layers tab disabled when privacy.third-party is off');
      assert.equal(mapTab?.disabled, true, 'Map tab disabled when privacy.third-party is off');
      assert.equal(locationTab?.disabled, false, 'Location tab stays enabled offline');
      assert.equal(placementTab?.disabled, false, 'Placement tab stays enabled offline');

      act(() => requestSiteWorkspace('map', host.id));
      assert.equal(locationTab?.getAttribute('aria-selected'), 'true', 'direct map tab request falls back to Location offline');
      assert.equal(ui.querySelector(`[aria-label="${resolve('viewportLighting.sunSkyPanel.cesium.baseMapAria')}"]`) === null, true, 'no base map selector mounted offline');

      act(() => requestSiteWorkspace('layers', host.id));
      assert.equal(locationTab?.getAttribute('aria-selected'), 'true', 'direct layers tab request falls back to Location offline');

      act(() => {
        openSiteContext();
        openFloodCheck();
        openSiteWorkspace('map');
      });
      assert.equal(locationTab?.getAttribute('aria-selected'), 'true', 'direct command calls cannot open disabled remote tabs');

      // Keyboard navigation skips disabled Layers & Map tabs cleanly (Placement -> ArrowRight -> Environment).
      click(placementTab!);
      act(() => {
        placementTab?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      });
      assert.equal(envTab?.getAttribute('aria-selected'), 'true', 'keyboard ArrowRight skips disabled Layers and Map tabs');
      assert.deepEqual(fetchUrls, [], 'zero network requests issued when privacy.third-party is disabled');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('keeps Site → Layers selected when declaring a vertical datum while placement edit mode is active', async () => {
    proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m +no_defs');
    const host = fixtureModel('paris-active-edit.ifc');
    const mc = { id: 1, sourceCRS: 2, targetCRS: 3, eastings: 653210, northings: 6862010, orthogonalHeight: 35, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 };
    const baseCrs = { id: 3, name: 'EPSG:2154', mapUnit: 'METRE' };
    useViewerStore.setState({
      ...fixtureModels(host),
      activeModelId: host.id,
      selectedModelId: host.id,
      sidebarActivePanel: 'site',
      editEnabled: true,
      cesiumPlacementEditMode: true,
      cesiumPlacementDraftModelId: host.id,
      georefMutations: new Map([[host.id, { projectedCRS: baseCrs, mapConversion: mc }]]),
    });

    const Harness = () => {
      const mutCrs = useViewerStore((s) => s.georefMutations.get(host.id)?.projectedCRS);
      const projectedCRS = mutCrs ? { ...baseCrs, ...mutCrs } : baseCrs;
      return (
        <>
          <SiteWorkspacePanel onClose={() => undefined} />
          <CesiumPlacementGizmo
            modelId={host.id}
            mapConversion={mc}
            baseMapConversion={mc}
            projectedCRS={projectedCRS}
          />
        </>
      );
    };

    const ui = render(<Harness />);
    // Initial active edit session surfaces Site → Placement once.
    await waitFor(
      () => ui.querySelector('#site-workspace-tab-placement')?.getAttribute('aria-selected') === 'true',
      'initial active edit session opens Site → Placement',
    );

    // User switches to Site → Layers while edit mode stays on.
    click(ui.querySelector<HTMLButtonElement>('#site-workspace-tab-layers')!);
    assert.equal(ui.querySelector('#site-workspace-tab-layers')?.getAttribute('aria-selected'), 'true');

    // Declaring a vertical datum updates projectedCRS (triggering transient CRS re-classification).
    act(() => {
      useViewerStore.setState({
        georefMutations: new Map([[host.id, { projectedCRS: { ...baseCrs, verticalDatum: 'EPSG:5720' }, mapConversion: mc }]]),
      });
    });
    await settle();
    await settle();
    assert.equal(
      ui.querySelector('#site-workspace-tab-layers')?.getAttribute('aria-selected'),
      'true',
      'transient CRS re-classification must not yank Site → Layers back to Placement',
    );
  });

  it('surfaces the single IfcMapConversion target model and multi-model preview scope in GeoreferenceTab', async () => {
    proj4.defs('EPSG:28992', '+proj=sterea +lat_0=52.15616055555555 +lon_0=5.38763888888889 +k=0.9999079 +x_0=155000 +y_0=463000 +ellps=bessel +units=m +no_defs');
    const primary = fixtureModel('amsterdam-pivot-1000m.ifc');
    const second = fixtureModel('amsterdam-building.ifc', { idOffset: 1_000_000 });
    const mc = { id: 1, sourceCRS: 2, targetCRS: 3, eastings: 121350, northings: 487350, orthogonalHeight: 2, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 };
    const crs = { id: 3, name: 'EPSG:28992', mapUnit: 'METRE' };
    useViewerStore.setState({
      ...fixtureModels(primary, second),
      activeModelId: primary.id,
      selectedModelId: primary.id,
      editEnabled: true,
      cesiumPlacementEditMode: true,
      cesiumPlacementDraftModelId: primary.id,
    });

    const ui = render(
      <GeoreferenceTab modelId={primary.id} mapConversion={mc} baseMapConversion={mc} projectedCRS={crs} />,
    );
    await waitFor(
      () => ui.querySelector('[data-testid="georef-multimodel-target-notice"]') !== null,
      'multi-model target & preview scope notice renders when 2 visible models are loaded',
    );
    const notice = ui.querySelector('[data-testid="georef-multimodel-target-notice"]')?.textContent ?? '';
    assert.match(notice, /amsterdam-pivot-1000m\.ifc/, 'identifies the exact IFC file that receives IfcMapConversion');
    assert.match(notice, /2 visible models/, 'explains that 3D preview moves all visible models together');
    assert.match(notice, /remain unchanged/i, 'clarifies other models remain unchanged');

    // Single visible model hides the multi-model notice.
    act(() => useViewerStore.setState({ ...fixtureModels(primary) }));
    assert.equal(ui.querySelector('[data-testid="georef-multimodel-target-notice"]') === null, true, 'no notice about the target model');
  });
});
