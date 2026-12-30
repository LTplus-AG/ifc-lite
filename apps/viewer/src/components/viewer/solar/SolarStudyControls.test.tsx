/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act } from 'react';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { studyShadowsEnabled } from '@/store/slices/solarSlice';
import { useSolarEnvironment } from '@/hooks/useSolarEnvironment';
import { useSolarSweep } from '@/hooks/useSolarSweep';
import { activate, cleanup, click, render, settle, type } from '@/test/render.js';
import { resetFeaturesForTest } from '@/lib/features';
import { useViewerStore } from '@/store';
import { EnvironmentPanel } from '../EnvironmentPanel';
import { SolarStudyActive } from '../SolarStudyActive';
import { posthog } from '@/lib/analytics';
import { surfaceCommand } from '../surface-command-registry';
import { placementFor } from '@/lib/model-placement/state';
import { IfcParser } from '@ifc-lite/parser';

const initial = useViewerStore.getInitialState();

afterEach(() => {
  cleanup();
  resetFeaturesForTest();
  useViewerStore.setState(initial, true);
});

function button(root: HTMLElement, label: string): HTMLButtonElement {
  const match = [...root.querySelectorAll('button')].find((element) =>
    (element.getAttribute('aria-label') ?? element.textContent?.trim()) === label);
  assert.ok(match, `Missing button: ${label}`);
  return match;
}

test('opens the study without georeferencing and pauses on a precise time edit', () => {
  useViewerStore.setState({
    cesiumAvailable: false,
    solarSunInfo: null,
    solarClockMode: 'utc',
    solarDateMs: Date.UTC(2026, 5, 21, 12),
  });
  const root = render(<EnvironmentPanel />);
  const toggle = root.querySelector<HTMLButtonElement>('section button[aria-labelledby]');
  assert.ok(toggle);
  activate(toggle);
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');

  const time = root.querySelector<HTMLInputElement>('input[type="time"]');
  const slider = root.querySelector<HTMLInputElement>('input[aria-label="Time of day"]');
  assert.ok(time);
  assert.ok(slider);
  click(button(root, 'Play sweep'));
  type(time, '09:37');

  assert.equal(useViewerStore.getState().solarPlaying, false);
  assert.equal(useViewerStore.getState().solarDateMs, Date.UTC(2026, 5, 21, 9, 37));
  assert.equal(slider.value, '577');
  assert.match(slider.getAttribute('aria-valuetext') ?? '', /09:37/);
  assert.ok(button(root, 'Play sweep'));
});

test('rejects an invalid time zone and applies a named zone without moving the instant', () => {
  const instant = Date.UTC(2026, 0, 12, 12);
  useViewerStore.setState({ solarEnabled: true, solarClockMode: 'site', solarDateMs: instant });
  const root = render(<EnvironmentPanel />);
  const zone = root.querySelector<HTMLInputElement>('input[name="solarTimeZone"]');
  assert.ok(zone);
  type(zone, '+01:00');
  click(button(root, 'Apply'));
  assert.equal(zone.getAttribute('aria-invalid'), 'true');
  assert.equal(useViewerStore.getState().solarTimeZoneOverride, null);

  type(zone, 'Asia/Kolkata');
  click(button(root, 'Apply'));
  assert.equal(zone.getAttribute('aria-invalid'), 'false');
  assert.equal(root.querySelector<HTMLInputElement>('input[type="time"]')?.value, '17:30');
  assert.equal(useViewerStore.getState().solarDateMs, instant);

  click(button(root, 'Reset study'));
  assert.equal(useViewerStore.getState().solarTimeZoneOverride, initial.solarTimeZoneOverride);
  assert.equal(useViewerStore.getState().solarDateMs, initial.solarDateMs);
});

test('transport follows study visibility and steps while pausing playback', () => {
  const instant = Date.UTC(2026, 5, 21, 12);
  const root = render(<EnvironmentPanel />);
  assert.equal(root.querySelector('button[aria-label="Play sweep"]'), null);
  act(() => useViewerStore.setState({
    solarEnabled: true, solarClockMode: 'utc', solarDateMs: instant, solarSweepMode: 'day',
  }));
  act(() => activate(button(root, 'Play sweep')));
  assert.ok(button(root, 'Pause sweep'));
  act(() => activate(button(root, 'Step forward')));
  assert.equal(useViewerStore.getState().solarDateMs, instant + 15 * 60_000);
  assert.ok(button(root, 'Play sweep'));
});

test('the scrubber visits the skipped-hour transition on a short site day', () => {
  useViewerStore.setState({
    solarEnabled: true,
    solarClockMode: 'site',
    solarTimeZone: 'Europe/Zurich',
    solarDateMs: Date.UTC(2026, 2, 29, 0),
    solarPlaying: true,
  });
  const root = render(<EnvironmentPanel />);
  const slider = root.querySelector<HTMLInputElement>('input[aria-label="Time of day"]');
  assert.ok(slider);
  assert.equal(slider.max, '1379');
  type(slider, '120');
  assert.equal(root.querySelector<HTMLInputElement>('input[type="time"]')?.value, '03:00');
  assert.equal(useViewerStore.getState().solarDateMs, Date.UTC(2026, 2, 29, 1));
  assert.ok(button(root, 'Play sweep'));
});

test('#14678 offers OSM Buildings for solar studies only while an ion token is available', () => {
  useViewerStore.setState({ solarEnabled: true, cesiumAvailable: true, cesiumIonToken: '' });
  const root = render(<EnvironmentPanel />);
  const hasBuildings = () => [...root.querySelectorAll('button')].some(b => b.textContent?.trim() === 'OSM Buildings');
  assert.equal(hasBuildings(), false);
  act(() => useViewerStore.setState({ cesiumIonToken: 'test-token' }));
  assert.equal(hasBuildings(), true);
  act(() => useViewerStore.setState({ cesiumIonToken: '' }));
  assert.equal(hasBuildings(), false);
});

test('#13846 hides OSM Buildings and blocks a previously rendered action when third-party access is disabled', () => {
  useViewerStore.setState({ solarEnabled: true, solarPlaying: true, cesiumAvailable: true, cesiumEnabled: false, cesiumIonToken: 'test-token' });
  const root = render(<EnvironmentPanel />);
  const osm = button(root, 'OSM Buildings');

  act(() => resetFeaturesForTest({ default: 'all', disable: ['privacy.third-party'] }));
  assert.ok(!root.contains(osm));
  click(osm);
  assert.equal(useViewerStore.getState().cesiumEnabled, false);
  assert.equal(useViewerStore.getState().solarPlaying, true);

  const restricted = render(<EnvironmentPanel />);
  assert.ok(![...restricted.querySelectorAll('button')].some(element => element.textContent?.trim() === 'OSM Buildings'));
  act(() => resetFeaturesForTest());
  assert.ok(button(root, 'OSM Buildings'));
});

function StudyDriver() {
  useSolarEnvironment(null);
  return null;
}

test('#13846 leaving OSM exits the placement tool and discards its draft', () => {
  useViewerStore.setState({
    solarEnabled: true, cesiumEnabled: true, cesiumAvailable: true, cesiumDataSource: 'osm-buildings', cesiumIonToken: 'test-token',
    activeTool: 'cesium-placement', cesiumPlacementEditMode: true, cesiumPlacementDraftModelId: 'a',
  });
  click(button(render(<EnvironmentPanel />), 'OSM Buildings'));
  const state = useViewerStore.getState();
  assert.equal(state.cesiumEnabled, false);
  assert.equal(state.cesiumPlacementEditMode, false);
  assert.equal(state.cesiumPlacementDraftModelId, null);
  assert.equal(state.activeTool, 'select');
});

test('#13846 changing storeless anchors clears a manual location and time zone', async () => {
  const models = fixtureModels(...['first', 'second'].map(id => ({ ...fixtureModel(id), ifcDataStore: null })));
  useViewerStore.setState({
    ...models, anchorModelIdOverride: 'first', solarEnabled: true, solarTimeZoneOverride: 'Europe/Paris',
    solarManualSite: { latitude: 48, longitude: 2, north: 0 },
  });
  render(<StudyDriver />);
  act(() => useViewerStore.setState({ anchorModelIdOverride: 'second' }));
  await settle();
  assert.equal(useViewerStore.getState().solarManualSite, null);
  assert.equal(useViewerStore.getState().solarTimeZoneOverride, null);
});

test('#13846 unavailable world allows manual input and publishes the standalone sun', async () => {
  useViewerStore.setState({ solarEnabled: true, cesiumEnabled: true, cesiumAvailable: false });
  const root = render(<><StudyDriver /><EnvironmentPanel /></>);
  assert.ok(root.querySelector('input[name="latitude"]'));
  useViewerStore.getState().setSolarManualSite({ latitude: 47, longitude: 8, north: 0 });
  await settle();
  assert.equal(useViewerStore.getState().solarSunInfo?.latitude, 47);
  assert.ok(useViewerStore.getState().solarSunDirection);
});

test('#13846 the study shadow switch controls the scene before a site resolves', () => {
  useViewerStore.setState({ solarEnabled: true, solarSunDirection: null, solarShowShadows: true });
  const root = render(<EnvironmentPanel />);
  assert.equal(studyShadowsEnabled(useViewerStore.getState(), false), true);
  click(button(root, 'Shadows'));
  assert.equal(studyShadowsEnabled(useViewerStore.getState(), true), false);
  assert.equal(studyShadowsEnabled({ ...initial, solarEnabled: true, solarShowShadows: true, solarSunDirection: [0,-1,0] }, true), false);
  assert.equal(studyShadowsEnabled({ ...initial, solarEnabled: false }, true), true);
});

test('#13846 model yaw changes manual sunlight without changing model-relative input', async () => {
  const manual = { latitude: 48, longitude: 2, north: 20 };
  useViewerStore.setState({ solarEnabled: true, solarManualSite: manual });
  render(<StudyDriver />);
  await settle();
  const previous = useViewerStore.getState().solarSunDirection;
  const state = initial.modelPlacement;
  const placement = placementFor(state, '__legacy__');
  act(() => useViewerStore.setState({ modelPlacement: { ...state, placements: new Map([['__legacy__',
    { ...placement, rotation: { ...placement.rotation, angle: Math.PI / 2 } }]]) } }));
  await settle();
  assert.notDeepEqual(useViewerStore.getState().solarSunDirection, previous);
  assert.ok(Math.abs((useViewerStore.getState().solarSunInfo?.siteNorth ?? 0) + 70) < 1e-6);
  const root = render(<EnvironmentPanel />);
  assert.equal(root.querySelector<HTMLInputElement>('input[name="north"]')?.value, '20');
});

test('#13846 an explicit IFC site at the equator and prime meridian resolves', async () => {
  const data = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('origin.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#2=IFCPROJECT('0GeorefCandidates00001',$,'Project',$,$,$,$,$,$);
#1=IFCSITE('0GeorefCandidates00002',$,'Site',$,$,$,$,$,.ELEMENT.,(0,0,0),(0,0,0),0.,$,$);
ENDSEC;
END-ISO-10303-21;`);
  const ifcDataStore = await new IfcParser().parseColumnar(data.buffer);
  useViewerStore.setState({ solarEnabled: true, ifcDataStore });
  render(<StudyDriver />);
  await settle();
  assert.equal(useViewerStore.getState().solarSunInfo?.latitude, 0);
  assert.equal(useViewerStore.getState().solarSunInfo?.longitude, 0);
});

test('#13846 revoking map access hides the action and rejects a stale click', () => {
  useViewerStore.setState({ solarEnabled: true });
  const root = render(<EnvironmentPanel />);
  const pin = button(root, 'Click map to set origin');
  act(() => {
    resetFeaturesForTest({ default: 'all', disable: ['privacy.third-party'] });
    pin.click();
  });
  assert.ok(!root.contains(pin));
  act(() => resetFeaturesForTest());
  assert.equal(button(root, 'Click map to set origin').getAttribute('aria-pressed'), 'false');
});

test('#13846 ribbon and palette count each study start once and allow transport before location', t => {
  const capture = t.mock.method(posthog, 'capture', () => undefined);
  surfaceCommand('view:sun-study', 'ribbon').run({ surface: 'ribbon' });
  surfaceCommand('view:sun-study', 'palette').run({ surface: 'palette' });
  assert.equal(capture.mock.calls.filter(c => c.arguments[0] === 'solar_analysis_run').length, 1);
  const root = render(<SolarStudyActive georef={null} />);
  click(button(root, 'Play sweep'));
  assert.equal(useViewerStore.getState().solarPlaying, true);
  click(button(root, 'Pause sweep'));
  assert.equal(useViewerStore.getState().solarPlaying, false);
});

test('#13846 loading the same anchor preserves manual settings until its store is replaced', async () => {
  const model = fixtureModel('loading');
  const manual = { latitude: 48, longitude: 2, north: 12 };
  useViewerStore.setState({
    ...fixtureModels({ ...model, ifcDataStore: null }), anchorModelIdOverride: model.id,
    solarEnabled: true, solarManualSite: manual, solarTimeZoneOverride: 'Europe/Paris',
  });
  render(<StudyDriver />);
  act(() => useViewerStore.setState(fixtureModels(model)));
  await settle();
  assert.deepEqual(useViewerStore.getState().solarManualSite, manual);
  assert.equal(useViewerStore.getState().solarTimeZoneOverride, 'Europe/Paris');
  act(() => useViewerStore.setState(fixtureModels(fixtureModel(model.id))));
  await settle();
  assert.equal(useViewerStore.getState().solarManualSite, null);
  assert.equal(useViewerStore.getState().solarTimeZoneOverride, null);
});

test('#13846 unresolved site retains the manual lighting slider until a solar direction arrives', () => {
  useViewerStore.setState({ solarEnabled: true, solarSunDirection: null, envSunTimeEnabled: true, cesiumEnabled: false });
  const root = render(<EnvironmentPanel />);
  const manual = () => root.querySelector('input[type="range"][step="0.25"]');
  assert.ok(manual());
  act(() => useViewerStore.setState({ solarSunDirection: [0,1,0] }));
  assert.equal(manual(), null);
});

test('#13846 a daylight filter can be cleared after losing the site', () => {
  useViewerStore.setState({solarEnabled:true, solarSunInfo:null, solarDaylightOnly:true});
  const root = render(<EnvironmentPanel />);
  const label = [...root.querySelectorAll('label')].find(el=>el.textContent?.includes('Daylight only'));
  const checkbox = label?.querySelector('input');
  assert.ok(checkbox && checkbox.checked && !checkbox.disabled);
  click(checkbox);
  assert.ok(!checkbox.checked && checkbox.disabled);
});

test('#13846 daylight-only Year playback stops without a site', async () => {
  function Sweep() {
    useSolarSweep();
    return null;
  }
  const start = Date.UTC(2026, 5, 1, 12);
  useViewerStore.setState({ solarEnabled: true, solarPlaying: true, solarSunInfo: null,
    solarDaylightOnly: true, solarSweepMode: 'year', solarDateMs: start });
  render(<Sweep />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)); });
  assert.equal(useViewerStore.getState().solarPlaying, false);
  assert.equal(useViewerStore.getState().solarDateMs, start);
});
