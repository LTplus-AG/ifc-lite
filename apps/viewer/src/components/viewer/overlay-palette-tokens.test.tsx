/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, describe, it } from 'node:test';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { cleanup, render, waitFor } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { renderScene } from '@/components/viewport-ui/scene/test/scene-test-support';
import { useViewerStore, type FederatedModel } from '@/store';
import { BasepointOverlay } from './BasepointOverlay';
import { ZoneLabel, ZoneOverlay } from './tools/ZoneOverlay';
import { GizmoOverlay } from './tools/GizmoOverlay';
import { WallEndpointOverlay } from './tools/WallEndpointOverlay';

const initial = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(initial, true);
});

function emptyCoordinateInfo(): GeometryResult['coordinateInfo'] {
  return {
    originShift: { x: 0, y: 0, z: 0 },
    originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
    shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
    hasLargeCoordinates: false,
  };
}

function makeBasepointModel(
  id: string,
  loadedAt: number,
  federationAlignmentStatus?: FederatedModel['federationAlignmentStatus'],
): FederatedModel {
  const base = fixtureModel(id);
  const geometryResult: GeometryResult = {
    meshes: [],
    totalTriangles: 0,
    totalVertices: 0,
    coordinateInfo: emptyCoordinateInfo(),
  };
  return {
    ...base,
    loadedAt,
    federationAlignmentStatus,
    geometryResult,
  };
}

function hasClass(el: Element, cls: string): boolean {
  return (el.getAttribute('class') ?? '').split(/\s+/).includes(cls);
}

describe('overlay palette design-token convergence', () => {
  it('BasepointOverlay styles pins and labels with semantic status tokens and reacts to anchorModelIdOverride', async () => {
    const models = [
      makeBasepointModel('m-anchor', 1, 'identity'),
      makeBasepointModel('m-ok', 2, 'same-crs'),
      makeBasepointModel('m-fail', 3, 'failed'),
      makeBasepointModel('m-none', 4, undefined),
    ];
    const georef = {
      projectedCRS: { name: 'EPSG:2056', verticalDatum: 'EPSG:5728' },
      mapConversion: { eastings: 2600000, northings: 1200000, orthogonalHeight: 400 },
    };

    useViewerStore.setState({
      ...fixtureModels(...models),
      showModelBasepoints: true,
      anchorModelIdOverride: null,
      georefMutations: new Map([
        ['m-anchor', georef],
        ['m-ok', georef],
      ]),
    });

    const { container } = renderScene(<BasepointOverlay />);

    await waitFor(
      () => container.querySelectorAll('[data-scene-primitive="pin"]').length === 4,
      'all 4 basepoint pins render',
    );

    const readAppearanceByModel = () => {
      const pins = [...container.querySelectorAll('[data-scene-primitive="pin"]')];
      const labels = [...container.querySelectorAll('[data-scene-primitive="world-label"] span')];
      const byModel = new Map<string, { pinPath: Element; label: Element }>();
      for (const pin of pins) {
        const name = pin.querySelector('title')?.textContent ?? '';
        const pinPath = pin.querySelector('path');
        const label = labels.find((el) => el.textContent === name);
        assert.ok(pinPath, `pin path present for ${name}`);
        assert.ok(label, `label span present for ${name}`);
        byModel.set(name, { pinPath, label });
      }
      return byModel;
    };

    const initialMap = readAppearanceByModel();
    assert.ok(hasClass(initialMap.get('m-anchor')!.pinPath, 'fill-status-warn'));
    assert.ok(hasClass(initialMap.get('m-anchor')!.label, 'text-status-warn'));
    assert.ok(hasClass(initialMap.get('m-ok')!.pinPath, 'fill-status-ok'));
    assert.ok(hasClass(initialMap.get('m-ok')!.label, 'text-status-ok'));
    assert.ok(hasClass(initialMap.get('m-fail')!.pinPath, 'fill-status-danger'));
    assert.ok(hasClass(initialMap.get('m-fail')!.label, 'text-status-danger'));
    assert.ok(hasClass(initialMap.get('m-none')!.pinPath, 'fill-overlay-ink-muted'));
    assert.ok(hasClass(initialMap.get('m-none')!.label, 'text-overlay-ink-muted'));

    for (const { pinPath, label } of initialMap.values()) {
      assert.equal((pinPath as SVGElement).style.fill, '');
      assert.equal((label as HTMLElement).style.color, '');
    }

    act(() => {
      useViewerStore.setState({ anchorModelIdOverride: 'm-ok' });
    });

    await waitFor(() => {
      const pins = [...container.querySelectorAll('[data-scene-primitive="pin"]')];
      const okPin = pins.find((p) => p.querySelector('title')?.textContent === 'm-ok')?.querySelector('path');
      return Boolean(okPin && hasClass(okPin, 'fill-status-warn'));
    }, 'anchorModelIdOverride promotes m-ok to warn anchor status');

    const updatedMap = readAppearanceByModel();
    assert.ok(hasClass(updatedMap.get('m-ok')!.label, 'text-status-warn'));
    assert.ok(hasClass(updatedMap.get('m-anchor')!.pinPath, 'fill-status-ok'));
    assert.ok(hasClass(updatedMap.get('m-anchor')!.label, 'text-status-ok'));
  });

  it('ZoneLabel and ZoneOverlay use scrim/overlay tokens, z-(--z-hud), and re-project on store updates', () => {
    const labelContainer = render(
      <svg>
        <ZoneLabel text="L1 / North" />
      </svg>,
    );
    const rect = labelContainer.querySelector('rect');
    const text = labelContainer.querySelector('text');
    assert.ok(rect);
    assert.ok(text);
    assert.ok(hasClass(rect, 'fill-scrim'));
    assert.equal(rect.getAttribute('fill-opacity'), '0.85');
    assert.equal(rect.getAttribute('fill'), null);
    assert.ok(hasClass(text, 'fill-scrim-foreground'));
    assert.equal(text.getAttribute('fill'), null);

    useViewerStore.setState({
      zoneSets: [
        {
          id: 'set-1',
          name: 'Zones',
          visible: true,
          createdAt: 1,
          updatedAt: 1,
          zones: [
            {
              id: 'zone-1',
              name: 'Bay A',
              center: [0, 1, 0],
              size: [4, 2, 4],
              rotationY: 0,
            },
          ],
        },
      ],
      editingZone: { setId: 'set-1', zoneId: 'zone-1' },
      cameraCallbacks: {
        ...useViewerStore.getState().cameraCallbacks,
        projectToScreen: (p) => ({ x: 200 + p.x * 20, y: 200 - p.y * 20 }),
      },
    });

    const overlayContainer = render(<ZoneOverlay />);
    const svg = overlayContainer.querySelector('svg');
    assert.ok(svg);
    assert.ok(hasClass(svg, 'z-(--z-hud)'));
    assert.ok(!hasClass(svg, 'z-20'));

    const polygon = svg.querySelector('polygon');
    const line = svg.querySelector('line');
    assert.ok(polygon?.getAttribute('fill')?.startsWith('rgba('));
    assert.ok(line?.getAttribute('stroke')?.startsWith('rgba('));

    const circles = [...svg.querySelectorAll('circle')];
    assert.equal(circles.length, 7);
    for (const circle of circles) {
      assert.ok(hasClass(circle, 'stroke-overlay-halo'));
      assert.equal(circle.getAttribute('stroke'), null);
      const fill = circle.getAttribute('fill') ?? '';
      assert.ok(
        fill.startsWith('var(--overlay-') || fill.startsWith('color-mix('),
        `expected CSS token fill, got ${fill}`,
      );
      assert.ok(!fill.includes('#'), `unexpected hex color in ${fill}`);
    }

    const firstCircleXBefore = Number(circles[0].getAttribute('cx'));
    act(() => {
      useViewerStore.getState().updateZone('set-1', 'zone-1', { center: [2, 1, 0] });
    });
    const firstCircleXAfter = Number(svg.querySelectorAll('circle')[0].getAttribute('cx'));
    assert.notEqual(firstCircleXAfter, firstCircleXBefore);
  });

  it('GizmoOverlay and WallEndpointOverlay use z-(--z-hud-popover) instead of raw z-30', async () => {
    await seedModelingSession();
    const added = useViewerStore.getState().addWall(MODEL_ID, STOREY, {
      Start: [0, 0, 0],
      End: [4, 0, 0],
      Thickness: 0.2,
      Height: 3,
    });
    assert.ok('expressId' in added);
    const wallId = added.expressId;

    const wallMesh: MeshData = {
      expressId: wallId,
      ifcType: 'IfcWall',
      positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 3, 0.2]),
      normals: new Float32Array(9),
      indices: new Uint32Array([0, 1, 2]),
      color: [1, 1, 1, 1],
    };
    const model = useViewerStore.getState().models.get(MODEL_ID)!;
    const geometryResult: GeometryResult = {
      ...model.geometryResult!,
      meshes: [wallMesh],
    };
    const nextModels = new Map(useViewerStore.getState().models);
    nextModels.set(MODEL_ID, { ...model, geometryResult });

    useViewerStore.setState({
      models: nextModels,
      geometryResult,
      editEnabled: true,
      activeTool: 'select',
      workspaceMode: 'view',
      selectedEntity: { modelId: MODEL_ID, expressId: wallId },
      selectedEntityId: wallId,
      cameraCallbacks: {
        ...useViewerStore.getState().cameraCallbacks,
        projectToScreen: (p) => ({ x: 100 + p.x * 10, y: 100 - p.y * 10 }),
      },
    });

    const gizmoContainer = render(<GizmoOverlay />);
    const gizmoSvg = gizmoContainer.querySelector('svg');
    assert.ok(gizmoSvg, 'GizmoOverlay renders svg');
    assert.ok(hasClass(gizmoSvg, 'z-(--z-hud-popover)'));
    assert.ok(!hasClass(gizmoSvg, 'z-30'));

    const wallContainer = render(<WallEndpointOverlay />);
    const wallSvg = wallContainer.querySelector('svg');
    assert.ok(wallSvg, 'WallEndpointOverlay renders svg');
    assert.ok(hasClass(wallSvg, 'z-(--z-hud-popover)'));
    assert.ok(!hasClass(wallSvg, 'z-30'));
    assert.ok(wallSvg.querySelector('[data-wall-end="start"]'));
    assert.ok(wallSvg.querySelector('[data-wall-end="end"]'));
  });
});
