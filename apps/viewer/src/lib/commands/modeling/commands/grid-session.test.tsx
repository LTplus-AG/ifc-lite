/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14579: a grid placed this session was in Spatial and in the export, but not
 * in By Class, and hiding it left its lines on screen; and a tool that snaps
 * said nothing about the curved axes its points do not snap to.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { act } from 'react';
import { HierarchyPanel } from '@/components/viewer/HierarchyPanel';
import { CommandBar } from '@/components/viewer/tools/command/CommandHud';
import { setHudRegionNode } from '@/components/viewport-ui/hud/hud-regions';
import { setLocale } from '@/i18n';
import { authoredGridMeshes } from '@/lib/grids/authored-grid-meshes';
import type { SnapResult } from '@/lib/snap/types';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
import { useViewerStore } from '@/store';
import { MODEL_ID, fixtureStep, seedModelingSession } from '@/test/modeling-session-fixture';
import { cleanup, click, render, settle } from '@/test/render.js';
import '../builtin.js';
import { commandPointerDown, commandPointerMove } from '../runtime.js';
import { setRequestRemesh } from '../transaction.js';
import { resetGridSettings } from './grid-place-geometry.js';

for (const [name, value] of [['offsetHeight', 600], ['offsetWidth', 400], ['clientHeight', 600], ['clientWidth', 400]] as const) {
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value });
}

const at = (x: number, y: number): SnapResult => ({ local: [x, y], winner: null, guides: [], locked: false, modifiers: { shift: false, alt: false } });
const place = (x: number, y: number) => act(() => { commandPointerMove(at(x, y)); commandPointerDown(at(x, y)); });

let restoreRemesh: () => void = () => {};
beforeEach(() => {
  setLocale('en');
  resetGridSettings();
  restoreRemesh = setRequestRemesh(() => {});
});
afterEach(() => {
  restoreRemesh();
  cleanup();
  useViewerStore.getState().exitModelWorkspace();
  useViewerStore.setState({ hiddenEntities: new Set(), snapEnabled: true });
});

describe('a grid placed this session in By Class (#14579)', () => {
  /** Places a grid and opens By Class, where the selected new grid has its class row open already. */
  async function placeGrid() {
    await seedModelingSession();
    useViewerStore.getState().startCommand('grid.place');
    place(0, 0);
    place(12, 6);
    useViewerStore.setState({ hierarchyMode: 'type' });
    const container = render(<SourceHostProvider><HierarchyPanel /></SourceHostProvider>);
    await settle();
    const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    const press = async (label: string) => {
      const target = button(label);
      assert.ok(target, `${label} in ${[...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')).join(', ')}`);
      click(target);
      await settle();
    };
    const view = useViewerStore.getState().mutationViews.get(MODEL_ID)!;
    const grid = view.getNewEntities().find((e) => e.type.toUpperCase() === 'IFCGRID')!;
    return { button, press, name: String(grid.attributes[2]) };
  }
  /** Triangles of the strips on screen: 12 for each axis. */
  const drawnAxes = () => authoredGridMeshes(useViewerStore.getState()).reduce((n, mesh) => n + mesh.indices.length / 36, 0);

  it('lists the grid with its axes under it, and drops it on Undo', async () => {
    const { button, press, name } = await placeGrid();
    await press(`Expand ${name}`);
    for (const tag of ['1', '2', '3', 'A', 'B']) assert.ok(button(`Hide ${tag}`), `axis ${tag} has a row`);
    act(() => useViewerStore.getState().undo(MODEL_ID));
    await settle();
    assert.equal(button('Hide IfcGrid'), null);
  });

  it('hides what its rows hide', async () => {
    const { press, name } = await placeGrid();
    assert.equal(drawnAxes(), 5);
    await press(`Expand ${name}`);
    await press('Hide 2');
    assert.equal(drawnAxes(), 4);
    await press(`Show ${name}`); // A row with a hidden part offers Show first.
    assert.equal(drawnAxes(), 5);
    await press(`Hide ${name}`);
    assert.equal(drawnAxes(), 0);
    await press('Show IfcGrid');
    assert.equal(drawnAxes(), 5);
  });
});

describe('curved axes and snapping (#14579)', () => {
  /** The fixture with one straight axis and, as `second`, a curved or another straight one. */
  const withGrid = (second: string) => fixtureStep({}).replace('ENDSEC;\nEND-ISO', `#300=IFCCARTESIANPOINT((0.,0.));
#301=IFCCARTESIANPOINT((10.,0.));
#302=IFCPOLYLINE((#300,#301));
#303=IFCGRIDAXIS('A',#302,.T.);
#304=IFCAXIS2PLACEMENT2D(#300,$);
#305=IFCCIRCLE(#304,10.);
#306=IFCTRIMMEDCURVE(#305,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.)),.T.,.PARAMETER.);
#307=IFCGRIDAXIS('B',${second},.T.);
#308=IFCGRID('0GridCurved0000000001',$,'Radial',$,$,#41,$,(#303),(#307),$,$);
#309=IFCRELCONTAINEDINSPATIALSTRUCTURE('0GridCurved0000000002',$,$,$,(#308),#40);
ENDSEC;
END-ISO`);
  /** The part of the viewport overlay that holds the command's hints. */
  let hud: HTMLDivElement;
  beforeEach(() => {
    hud = document.body.appendChild(document.createElement('div'));
    setHudRegionNode('bottom-center', hud);
  });
  afterEach(() => {
    cleanup();
    setHudRegionNode('bottom-center', null);
    hud.remove();
  });
  async function hint(step: string) {
    await seedModelingSession({ step });
    useViewerStore.getState().startCommand('wall.place');
    render(<CommandBar />);
    await settle();
    return () => hud.querySelector('[data-skipped-grid-axes]')?.textContent;
  }

  it('says how many axes a tool does not snap to, while it snaps', async () => {
    const text = await hint(withGrid('#306'));
    assert.equal(text(), '1 grid axis on this storey is curved or unreadable: points do not snap to it');
    const move = (alt: boolean) => act(() => commandPointerMove({ ...at(1, 1), modifiers: { shift: false, alt } }));
    move(true);
    assert.equal(text(), undefined, 'Alt suspends snapping');
    move(false);
    assert.ok(text(), 'and the note is back when Alt is released');
    act(() => useViewerStore.setState({ snapEnabled: false }));
    assert.equal(text(), undefined, 'nothing snaps, so there is nothing to say about the axis');
  });

  it('says nothing when every axis is a snap target', async () => {
    const text = await hint(withGrid('#302'));
    assert.ok(hud.textContent, 'the hints are on screen');
    assert.equal(text(), undefined);
  });
});
