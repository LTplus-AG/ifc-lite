/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act, useMemo, useState } from 'react';
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { advance, blur, cleanup, click, render, settle, type, waitFor } from '@/test/render';
import { resolveProjection } from '@/lib/geo/reproject';
import { GeoreferenceTab } from './GeoreferenceTab';
import { CesiumPlacementGizmo } from './CesiumPlacementGizmo';
import { useCesiumPlacementController } from './useCesiumPlacementController';

// #7060: a one-metre nudge must never add one degree to an angular anchor.
const conversion = { id: 1, sourceCRS: 2, targetCRS: 3,
  eastings: 5, northings: 52, orthogonalHeight: 10,
  xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 } satisfies MapConversion;
const geographic: ProjectedCRS = { id: 3, name: 'EPSG:4326' };
const projected: ProjectedCRS = { id: 3, name: 'EPSG:32632', mapUnitScale: 1 };
const original = useViewerStore.getState();
afterEach(() => {
  cleanup();
  useViewerStore.setState(original, true);
  setGlobalRendererRef({ current: null });
});

function seed(dirty = false, shifted = false) {
  useViewerStore.setState({
    ...fixtureModels(fixtureModel('m')),
    cesiumPlacementEditMode: true, cesiumPlacementDraftModelId: 'm',
    cesiumPlacementDraft: { ...conversion, eastings: conversion.eastings + (dirty ? 1 : 0) },
    mutationViews: new Map([['m', new MutablePropertyView(null, 'm')]]),
    georefMutations: new Map(), editEnabled: true, collabRoomId: null,
    undoStacks: new Map(), redoStacks: new Map(), changeSets: new Map(), activeChangeSetId: null,
  });
  const camera = shifted ? {
    projectToScreen: ({ x, z }: { x: number; z: number }) =>
      Math.abs(x) <= 50 && Math.abs(z) <= 50 ? { x: 50 + x, y: 50 + z } : null,
    unprojectToRay: (x: number, y: number) => ({
      origin: { x: x - 50, y: 100, z: y - 50 }, direction: { x: 0, y: -1, z: 0 },
    }),
  } : { projectToScreen: () => ({ x: 50, y: 50 }),
    unprojectToRay: (_x: number, y: number) => ({
      origin: { x: 10, y: -y / 10, z: 0 }, direction: { x: -1, y: 0, z: 0 },
    }) };
  const canvas = { width: 100, height: 100, clientWidth: 100, clientHeight: 100,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) };
  setGlobalRendererRef({ current: {
    getCamera: () => ({ ...camera, getOrbitAnchorBounds: () => null }),
    getCanvas: () => canvas,
    getScene: () => ({ getMeshes: () => [], getBatchedMeshes: () => [], getInstancedEntityCount: () => 0 }),
    raycastScene: (x: number, y: number) => x === 54 && y === 38
      ? { intersection: { point: { x: 4, y: 8, z: -12 } } } : null,
  } as unknown as Renderer });
}

// Invoke every controller entry point through a mounted component, even when
// global edit mode is enabled and normal edit controls are hidden.
function Probe({ initialCRS, coordinateInfo, baseConversion = conversion, lengthUnitScale }: {
  initialCRS?: ProjectedCRS; coordinateInfo?: CoordinateInfo; baseConversion?: MapConversion; lengthUnitScale?: number;
}) {
  const [crs, setCRS] = useState(initialCRS);
  const props = { modelId: 'm', mapConversion: baseConversion,
    baseMapConversion: baseConversion, projectedCRS: crs, coordinateInfo, lengthUnitScale };
  const c = useCesiumPlacementController(props);
  return <>
    <output data-testid="capability">{String(c.canEdit)}</output>
    <button onClick={() => {
      c.beginEditing(); c.nudge(c.nudgeStep, 0); c.nudgeHeight(c.nudgeStep);
      c.nudgeRotation(1); c.updateDraft({ eastings: 77 }); c.handleApply(); c.handleReset();
    }}>Invoke edit actions</button>
    <button onClick={() => setCRS(geographic)}>Switch to geographic</button>
    <button onClick={() => setCRS(projected)}>Switch to projected</button>
    <button onClick={() => setCRS(undefined)}>Remove CRS</button>
    <button onClick={() => setCRS({ id: 3, name: 'unrecognised coordinate system' })}>Unresolved CRS</button>
    <button onClick={() => setCRS({ ...projected, name: 'EPSG:32631' })}>Other projected CRS</button>
    <GeoreferenceTab {...props} />
    <CesiumPlacementGizmo {...props} />
  </>;
}

for (const crs of [geographic, undefined, { id: 3, name: 'unrecognised coordinate system' }]) {
  it(`blocks geographic/unresolved metre editing, including direct actions (${crs?.name ?? 'absent'}, #7060)`, async () => {
    seed(true);
    const ui = render(<Probe initialCRS={crs} />);
    if (crs) await resolveProjection(crs);
    await advance(0);
    const before = useViewerStore.getState().cesiumPlacementDraft;
    assert.equal(ui.querySelector('[data-testid="capability"]')?.textContent, 'false');
    assert.match(ui.textContent ?? '', /requires a projected CRS/);
    assert.equal(ui.querySelector('[aria-label="Drag Eastings and Northings"]'), null);
    assert.equal(ui.querySelector('[aria-label="Nudge east"]'), null);
    click(Array.from(ui.querySelectorAll('button')).find(button => button.textContent === 'Invoke edit actions')!);
    assert.equal(useViewerStore.getState().cesiumPlacementDraft, before,
      'blocked metre actions preserve the existing angular draft');
    assert.equal(useViewerStore.getState().georefMutations.size, 0,
      'blocked apply cannot persist the dirty angular draft');
  });
}

it('preserves projected one-metre nudge/apply and immediately disables on CRS change (#7060)', async () => {
  seed();
  const ui = render(<Probe initialCRS={projected} />);
  await waitFor(() => Boolean(ui.querySelector('[aria-label="Nudge east"]')), 'projected nudge is available');
  assert.ok(ui.querySelector('[aria-label="Drag Eastings and Northings"]'));
  click(ui.querySelector('[aria-label="Nudge east"]')!);
  assert.equal(useViewerStore.getState().cesiumPlacementDraft?.eastings, conversion.eastings + 1);
  click(Array.from(ui.querySelectorAll('button')).find(button => button.textContent?.includes('Set as georeference'))!);
  assert.equal(useViewerStore.getState().getGeorefMutations('m')?.mapConversion?.eastings, conversion.eastings + 1);
  await settle(); // the applied edit reaches the tab before the next action, as on screen
  const sourceBefore = useViewerStore.getState().getGeorefMutations('m');
  const draftBefore = useViewerStore.getState().cesiumPlacementDraft;
  click(Array.from(ui.querySelectorAll('button')).find(button => button.textContent === 'Switch to geographic')!);
  assert.equal(ui.querySelector('[data-testid="capability"]')?.textContent, 'false',
    'previous projected capability expires during render before resolution');
  assert.equal(ui.querySelector('[aria-label="Drag Eastings and Northings"]'), null);
  click(Array.from(ui.querySelectorAll('button')).find(button => button.textContent === 'Invoke edit actions')!);
  assert.equal(useViewerStore.getState().cesiumPlacementDraft, draftBefore);
  assert.equal(useViewerStore.getState().getGeorefMutations('m'), sourceBefore);
  await advance(0);
});


it('abandons a captured gesture when geographic capability aborts editing (#7060)', async () => {
  seed();
  const ui = render(<Probe initialCRS={projected} />);
  const heightHandle = () => ui.querySelector('[aria-label="Drag OrthogonalHeight"]');
  await waitFor(() => Boolean(heightHandle()), 'projected height handle is available');
  const pointer = (type: string, clientY: number) => new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 1, clientX: 50, clientY,
  });
  act(() => heightHandle()!.dispatchEvent(pointer('pointerdown', 50)));
  click(Array.from(ui.querySelectorAll('button')).find(button => button.textContent === 'Switch to geographic')!);
  await waitFor(() => !useViewerStore.getState().cesiumPlacementEditMode, 'geographic session aborts');
  click(Array.from(ui.querySelectorAll('button')).find(button => button.textContent === 'Switch to projected')!);
  await waitFor(() => ui.querySelector('[data-testid="capability"]')?.textContent === 'true', 'projected capability resolves again');
  click(ui.querySelector('[role="switch"]')!);
  await waitFor(() => Boolean(heightHandle()), 'new projected session has a height handle');
  const draftBefore = useViewerStore.getState().cesiumPlacementDraft;
  act(() => heightHandle()!.dispatchEvent(pointer('pointermove', 30)));
  assert.equal(useViewerStore.getState().cesiumPlacementDraft, draftBefore,
    'hovering the new handle cannot resume the old captured drag');
});


for (const action of ['Remove CRS', 'Unresolved CRS']) {
  it(`aborts a dirty projected session after ${action} without reviving its draft (#7060)`, async () => {
    seed(true);
    const ui = render(<Probe initialCRS={projected} />);
    await waitFor(() => Boolean(ui.querySelector('[aria-label="Nudge east"]')), 'dirty projected session is ready');
    assert.match(ui.textContent ?? '', /6\.00 m/);
    click(Array.from(ui.querySelectorAll('button')).find(button => button.textContent === action)!);
    await waitFor(() => !useViewerStore.getState().cesiumPlacementEditMode, 'unavailable CRS aborts editing');
    click(Array.from(ui.querySelectorAll('button')).find(button => button.textContent === 'Switch to projected')!);
    await waitFor(() => ui.querySelector('[data-testid="capability"]')?.textContent === 'true', 'projected CRS returns');
    assert.equal(ui.querySelector('[aria-label="Nudge east"]'), null, 'the aborted session does not revive');
    click(ui.querySelector('[role="switch"]')!);
    await waitFor(() => Boolean(ui.querySelector('[aria-label="Nudge east"]')), 'a fresh edit session is available');
    assert.match(ui.textContent ?? '', /5\.00 m/, 'new session displays the saved anchor');
    assert.doesNotMatch(ui.textContent ?? '', /6\.00 m/, 'old draft does not shadow the saved anchor');
    assert.equal(useViewerStore.getState().georefMutations.size, 0, 'aborting does not persist source edits');
  });
}

it('preserves an active dirty draft while another valid projected CRS is pending (#7060)', async () => {
  seed(true);
  const ui = render(<Probe initialCRS={projected} />);
  await waitFor(() => Boolean(ui.querySelector('[aria-label="Nudge east"]')), 'first projected CRS is ready');
  const before = useViewerStore.getState().cesiumPlacementDraft;
  click(Array.from(ui.querySelectorAll('button')).find(button => button.textContent === 'Other projected CRS')!);
  assert.equal(ui.querySelector('[data-testid="capability"]')?.textContent, 'false', 'new classification is pending');
  assert.equal(useViewerStore.getState().cesiumPlacementDraft, before, 'pending classification preserves the active draft');
  await waitFor(() => Boolean(ui.querySelector('[aria-label="Nudge east"]')), 'second projected CRS is ready');
  assert.match(ui.textContent ?? '', /6\.00 m/, 'resolved projected controls retain the live preview');
  assert.equal(useViewerStore.getState().cesiumPlacementDraft, before);
});

it('drags and applies a 90-degree rotation on a model with shifted bounds (#14151)', async () => {
  seed(false, true);
  // The camera projects a 100 m window around the RTC-shifted model.
  const coordinateInfo: CoordinateInfo = {
    originShift: { x: 500_000, y: 0, z: -5_000_000 }, hasLargeCoordinates: true,
    originalBounds: { min: { x: 499_995, y: 0, z: -5_000_005 }, max: { x: 500_005, y: 10, z: -4_999_995 } },
    shiftedBounds: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 10, z: 5 } },
  };
  const ui = render(<Probe initialCRS={projected} coordinateInfo={coordinateInfo} />);
  const rotation = () => ui.querySelector('[aria-label="Drag to rotate the model"]');
  await waitFor(() => Boolean(rotation()), 'rotation handle is visible in the shifted scene');

  const pointer = (type: string, clientX: number, clientY: number) => new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 1, clientX, clientY,
  });
  act(() => rotation()!.dispatchEvent(pointer('pointerdown', 72.5, 50)));
  act(() => rotation()!.dispatchEvent(pointer('pointermove', 50, 27.5)));
  act(() => rotation()!.dispatchEvent(pointer('pointerup', 50, 27.5)));
  assert.match(ui.textContent ?? '', /90\.00 deg/);
  assert.equal(useViewerStore.getState().getGeorefMutations('m'), undefined);
  click(Array.from(ui.querySelectorAll('button')).find(button => button.textContent?.includes('Set as georeference'))!);
  const saved = useViewerStore.getState().getGeorefMutations('m')?.mapConversion;
  assert.equal(saved?.xAxisAbscissa, 0);
  assert.equal(saved?.xAxisOrdinate, 1);
  assert.equal(saved?.eastings, conversion.eastings + 5_500_000);
  assert.equal(saved?.northings, conversion.northings + 4_500_000);
  act(() => useViewerStore.getState().undo('m'));
  const restored = useViewerStore.getState().getGeorefMutations('m')?.mapConversion;
  assert.equal(restored?.eastings, conversion.eastings);
  assert.equal(restored?.northings, conversion.northings);
  assert.equal(restored?.xAxisOrdinate, conversion.xAxisOrdinate);
});


it('keeps a picked point fixed through a typed angle with RTC and scaled map units (#14151, #14163)', async () => {
  seed(false, true);
  const feet = 0.3048;
  const mm = 0.001;
  const coordinateInfo: CoordinateInfo = {
    originShift: { x: 10, y: 20, z: -30 }, wasmRtcOffset: { x: 410, y: 720, z: 30 }, hasLargeCoordinates: true,
    originalBounds: { min: { x: -10, y: 10, z: -40 }, max: { x: 30, y: 30, z: -20 } },
    shiftedBounds: { min: { x: -20, y: -10, z: -10 }, max: { x: 20, y: 10, z: 10 } },
  };
  const start = { ...conversion, xAxisAbscissa: 3, xAxisOrdinate: 4, scale: mm / feet, factorX: 1.02, factorY: 0.98 };
  useViewerStore.getState().beginCesiumPlacementDraft('m', start);
  const ui = render(<Probe initialCRS={{ ...projected, mapUnitScale: feet }} baseConversion={start}
    coordinateInfo={coordinateInfo} lengthUnitScale={mm} />);
  const findButton = (label: string) => Array.from(ui.querySelectorAll('button'))
    .find(button => button.textContent?.trim() === label);
  await waitFor(() => Boolean(findButton('Pick pivot in 3D')), 'projected pivot controls are ready');
  click(findButton('Pick pivot in 3D')!);
  const picker = ui.querySelector('button[aria-label="Pick pivot in 3D"]');
  assert.ok(picker);
  click(picker, { clientX: 54, clientY: 38 });
  await waitFor(() => ui.querySelector('[role=combobox]')?.textContent === 'Picked point', 'the model surface becomes the pivot');
  assert.equal(useViewerStore.getState().getGeorefMutations('m'), undefined);

  const angle = ui.querySelector<HTMLInputElement>('input[aria-label="XAxis angle"]');
  assert.ok(angle);
  type(angle, '90');
  blur(angle);
  const drafted = useViewerStore.getState().cesiumPlacementDraft;
  assert.ok(drafted);
  assert.equal(drafted.xAxisOrdinate, 1);
  // The hit is (4, 8, -12) in the renderer, so its model X/Y are (424, 762) metres.
  const localX = 424 * start.factorX / feet;
  const localY = 762 * start.factorY / feet;
  const east = start.eastings + 0.6 * localX - 0.8 * localY;
  const north = start.northings + 0.8 * localX + 0.6 * localY;
  assert.ok(Math.abs(drafted.eastings - localY - east) < 1e-8);
  assert.ok(Math.abs(drafted.northings + localX - north) < 1e-8);
  assert.equal(useViewerStore.getState().getGeorefMutations('m'), undefined);

  click(findButton('Reset')!);
  assert.equal(ui.querySelector('[role=combobox]')?.textContent, 'Model center');
  const reset = useViewerStore.getState().cesiumPlacementDraft;
  assert.ok(reset);
  assert.equal(reset.eastings, start.eastings);
  assert.equal(reset.xAxisOrdinate, start.xAxisOrdinate);
});

it('measures a turn at the visible handle while keeping the off-screen IFC origin fixed (#14333)', async () => {
  seed(false, true);
  const coordinateInfo: CoordinateInfo = {
    originShift: { x: 60, y: 0, z: 0 }, hasLargeCoordinates: true,
    originalBounds: { min: { x: 55, y: 0, z: -5 }, max: { x: 65, y: 10, z: 5 } },
    shiftedBounds: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 10, z: 5 } },
  };
  useViewerStore.getState().updateCesiumPlacementDraft({ rotationPivot: { kind: 'origin' } });
  const ui = render(<Probe initialCRS={projected} coordinateInfo={coordinateInfo} />);
  const handle = () => ui.querySelector('[aria-label="Drag to rotate the model"]');
  await waitFor(() => Boolean(handle()), 'fallback handle is visible');
  const drag = (event: string, clientX: number, clientY: number) => {
    act(() => handle()!.dispatchEvent(new PointerEvent(event, { bubbles: true, pointerId: 1, clientX, clientY })));
  };
  drag('pointerdown', 72.5, 50);
  drag('pointermove', 72.157, 46.093);
  drag('pointerup', 72.157, 46.093);
  const draft = useViewerStore.getState().cesiumPlacementDraft;
  assert.ok(Math.abs((draft?.xAxisOrdinate ?? 0) - Math.sin(Math.PI / 18)) < 1e-3);
  assert.ok(Math.abs((draft?.xAxisAbscissa ?? 0) - Math.cos(Math.PI / 18)) < 1e-3);
  assert.equal(draft?.eastings, conversion.eastings);
  assert.equal(draft?.northings, conversion.northings);
});

it('keeps the fallback ring on a translated draft and rotates about its off-screen pivot (#14333)', async () => {
  seed(false, true);
  const coordinateInfo: CoordinateInfo = {
    originShift: { x: 60, y: 0, z: 0 }, hasLargeCoordinates: true,
    originalBounds: { min: { x: 55, y: 0, z: -5 }, max: { x: 65, y: 10, z: 5 } },
    shiftedBounds: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 10, z: 5 } },
  };
  useViewerStore.getState().updateCesiumPlacementDraft({
    eastings: conversion.eastings + 10,
    rotationPivot: { kind: 'origin' },
  });
  const ui = render(<Probe initialCRS={projected} coordinateInfo={coordinateInfo} />);
  const handle = () => ui.querySelector<HTMLButtonElement>('[aria-label="Drag to rotate the model"]');
  await waitFor(() => Boolean(handle()), 'fallback handle is visible on the translated model');

  // The RTC-shifted model center is viewer x=0, and the +10 m easting draft
  // moves it to viewer x=10. The ring radius is 22.5 m in this test fixture.
  assert.equal(Number.parseFloat(handle()!.style.left) + 16, 82.5,
    'the screen-space ring is centered on the translated model, not the saved center');

  const drag = (event: string, clientX: number, clientY: number) => {
    act(() => handle()!.dispatchEvent(new PointerEvent(event, { bubbles: true, pointerId: 1, clientX, clientY })));
  };
  drag('pointerdown', 82.5, 50);
  drag('pointermove', 82.157, 46.093);
  drag('pointerup', 82.157, 46.093);

  const draft = useViewerStore.getState().cesiumPlacementDraft;
  assert.ok(Math.abs((draft?.xAxisOrdinate ?? 0) - Math.sin(Math.PI / 18)) < 1e-3,
    'dragging around the displayed fallback ring makes a ten-degree turn');
  assert.ok(Math.abs((draft?.xAxisAbscissa ?? 0) - Math.cos(Math.PI / 18)) < 1e-3);
  assert.equal(draft?.eastings, conversion.eastings + 10,
    'rotation keeps the off-screen IFC origin at its translated map location');
  assert.equal(draft?.northings, conversion.northings);
});

it('Escape discards the pending angle before cancelling pivot picking (#14333)', async () => {
  seed(false, true);
  const ui = render(<Probe initialCRS={projected} />);
  const pick = () => Array.from(ui.querySelectorAll('button')).find(b => b.textContent === 'Pick pivot in 3D');
  await waitFor(() => !!pick(), 'pivot controls available');
  click(pick()!);
  const angle = ui.querySelector<HTMLInputElement>('input[aria-label="XAxis angle"]')!;
  type(angle, '90');
  const escape = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  act(() => angle.dispatchEvent(escape()));
  blur(angle);
  assert.equal(useViewerStore.getState().cesiumPlacementDraft?.xAxisOrdinate, 0);
  assert.ok(ui.querySelector('button[aria-label="Pick pivot in 3D"]'));
  act(() => window.dispatchEvent(escape()));
  assert.equal(ui.querySelector('button[aria-label="Pick pivot in 3D"]'), null);
});

it('only describes translation and height when map-absolute geometry disables the ring (#14333)', async () => {
  seed(false, true);
  const start = { ...conversion, eastings: 312007, northings: 5996161 };
  useViewerStore.getState().beginCesiumPlacementDraft('m', start);
  const coordinateInfo: CoordinateInfo = {
    originShift: { x: start.eastings, y: 0, z: -start.northings }, hasLargeCoordinates: true,
    originalBounds: { min: { x: 312002, y: 0, z: -5996166 }, max: { x: 312012, y: 10, z: -5996156 } },
    shiftedBounds: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 10, z: 5 } },
  };
  const ui = render(<Probe initialCRS={projected} baseConversion={start} coordinateInfo={coordinateInfo} />);
  await waitFor(() => !!ui.querySelector('[data-testid="cesium-placement-map-absolute-warning"]'), 'map absolute warning');
  assert.match(ui.textContent ?? '', /yellow knob/);
  assert.doesNotMatch(ui.textContent ?? '', /white ring/);
  assert.equal(ui.querySelector('[aria-label="Drag to rotate the model"]'), null);
});

/** The panel on the saved georeference, which changes with every apply and undo, as in the app. */
function SavedGeoreference({ file = conversion }: { file?: MapConversion }) {
  const saved = useViewerStore(state => state.georefMutations.get('m')?.mapConversion);
  const current = useMemo<MapConversion>(() => ({ ...file, ...saved }), [file, saved]);
  const props = { modelId: 'm', mapConversion: current, baseMapConversion: current, projectedCRS: projected };
  return <><GeoreferenceTab {...props} /><CesiumPlacementGizmo {...props} /></>;
}

async function applyChange(label: 'Nudge east' | 'Rotate positive one degree', file: MapConversion) {
  seed();
  useViewerStore.getState().beginCesiumPlacementDraft('m', file);
  const ui = render(<SavedGeoreference file={file} />);
  await waitFor(() => ui.querySelector(`[aria-label="${label}"]`) !== null, 'the projected controls are available');
  click(ui.querySelector(`[aria-label="${label}"]`)!);
  click(Array.from(ui.querySelectorAll('button')).find(button => button.textContent?.includes('Set as georeference'))!);
  await settle();
  return ui;
}

async function applyNudgeEast(file: MapConversion = conversion) {
  const ui = await applyChange('Nudge east', file);
  assert.equal(useViewerStore.getState().cesiumPlacementDraft?.eastings, 6, 'the next draft starts from the applied move');
  return ui;
}

it('leaves no pending move behind when an applied move is undone and redone (#14151)', async () => {
  await applyNudgeEast();
  act(() => useViewerStore.getState().undo('m'));
  await settle();
  assert.equal(useViewerStore.getState().cesiumPlacementDraft?.eastings, 5, 'the unchanged draft follows the undo');
  act(() => useViewerStore.getState().redo('m'));
  await settle();
  assert.equal(useViewerStore.getState().cesiumPlacementDraft?.eastings, 6, 'and the redo');
});

it('keeps a pending change through an undo of the applied move (#14151)', async () => {
  const ui = await applyNudgeEast();
  click(ui.querySelector('[aria-label="Nudge east"]')!);
  act(() => useViewerStore.getState().undo('m'));
  await settle();
  assert.equal(useViewerStore.getState().cesiumPlacementDraft?.eastings, 7, 'the edited draft stays as it is');
});

for (const axis of [{ xAxisAbscissa: -1 }, { xAxisOrdinate: 1 }, {}]) {
  const { xAxisAbscissa: _abscissa, xAxisOrdinate: _ordinate, scale: _scale, id: _id, sourceCRS: _source, targetCRS: _target, ...position } = conversion;
  const file: MapConversion = { ...position, ...axis, id: 1, sourceCRS: 2, targetCRS: 3 };
  const pending = () => useViewerStore.getState().georefMutations.get('m')?.mapConversion;

  it(`a move writes no axis value over a file that states ${JSON.stringify(axis)}, nor does its undo (#14849)`, async () => {
    await applyNudgeEast(file);
    assert.deepEqual(pending(), { ...position, eastings: 6 });
    act(() => useViewerStore.getState().undo('m'));
    await settle();
    assert.deepEqual(pending(), position);
  });

  it(`undoing an applied turn adds no axis value to a file that states ${JSON.stringify(axis)} (#14814)`, async () => {
    await applyChange('Rotate positive one degree', file);
    const turned = pending();
    assert.ok(Math.abs((turned?.xAxisOrdinate ?? 0) - Math.sin(Math.PI / 180)) < 1e-9, 'one degree from no rotation');
    assert.ok(Math.abs((turned?.xAxisAbscissa ?? 0) - Math.cos(Math.PI / 180)) < 1e-9);
    act(() => useViewerStore.getState().undo('m'));
    await settle();
    assert.deepEqual(pending(), { ...position, ...axis });
  });
}
