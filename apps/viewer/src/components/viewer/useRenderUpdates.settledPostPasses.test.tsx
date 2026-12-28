/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useRef } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import type { OverlayTheme, Renderer, VisualEnhancementOptions } from '@ifc-lite/renderer';
import type { SectionPlane } from '@/store';
import { useViewerStore } from '@/store';
import { registerFinalizePending } from '@/lib/scene-settled';
import { cleanup, render, settle } from '@/test/render.js';
import { fixtureModel } from '@/test/store-fixture';
import { useRenderUpdates } from './useRenderUpdates.js';

const SECTION: SectionPlane = { axis: 'down', position: 50, enabled: false, flipped: false } as SectionPlane;
const EMPTY_HIDDEN = new Set<number>();

function makeRenderer() {
  let renders = 0, theme: OverlayTheme | undefined;
  const renderer = new Proxy({}, {
    get: (_t, key) => key === 'requestRender' ? () => { renders += 1; }
      : key === 'setOverlayTheme' ? (next: OverlayTheme) => { theme = next; } : () => {},
  });
  return { count: () => renders, theme: () => theme, renderer: renderer as unknown as Renderer };
}

function Probe({ renderer }: { renderer: Renderer }) {
  const useRefOf = <T,>(v: T) => useRef(v);
  useRenderUpdates({
    rendererRef: useRefOf<Renderer | null>(renderer), isInitialized: true, theme: 'light',
    clearColorRef: useRefOf<[number, number, number, number]>([0, 0, 0, 1]),
    visualEnhancementRef: useRefOf({} as VisualEnhancementOptions),
    hiddenEntities: EMPTY_HIDDEN, isolatedEntities: null, ghostExceptEntities: null,
    selectedEntityId: null, selectedEntityIds: undefined, selectedModelIndex: undefined,
    activeTool: 'select', sectionPlane: SECTION, sectionRange: null,
    hiddenEntitiesRef: useRefOf(new Set<number>()), isolatedEntitiesRef: useRefOf<Set<number> | null>(null),
    selectedEntityIdRef: useRefOf<number | null>(null), selectedModelIndexRef: useRefOf<number | undefined>(undefined),
    selectedEntityIdsRef: useRefOf<Set<number> | undefined>(undefined), sectionPlaneRef: useRefOf(SECTION),
    sectionRangeRef: useRefOf<{ min: number; max: number } | null>(null), activeToolRef: useRefOf('select'),
    drawing2D: null, show3DOverlay: false, showHiddenLines: false,
  });
  return null;
}

beforeEach(async () => { useViewerStore.getState().resetViewerState(); await settle(); });
afterEach(cleanup);

describe('useRenderUpdates deferred post-pass settle render', () => {
  for (const lastFlag of ['loading', 'geometryStreamingActive'] as const) {
    it(`requests another render when finalize completes after ${lastFlag} clears (#12962)`, async () => {
      let pending = true;
      const unregister = registerFinalizePending(() => pending);
      try {
        const r = makeRenderer();
        act(() => useViewerStore.setState({ loading: false, geometryStreamingActive: false, [lastFlag]: true }));
        render(<Probe renderer={r.renderer} />);

        act(() => useViewerStore.setState({ [lastFlag]: false }));
        const afterStoreRender = r.count();

        // Finalize finishes later with no further store transition.
        pending = false;
        const deadline = Date.now() + 1_500;
        while (r.count() === afterStoreRender && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert.ok(r.count() > afterStoreRender, 'finalization must trigger a render after the store-triggered render');
      } finally {
        unregister();
      }
    });
  }
});

describe('useRenderUpdates colour of the roads on the terrain', () => {
  it('follows the ground: the terrain gains an image and loses it again', () => {
    const terrain = (more: Partial<MeshData>) => {
      const mesh: MeshData = { expressId: 1, positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array(), color: [1, 1, 1, 1], ...more };
      const model = fixtureModel('terrain');
      act(() => useViewerStore.setState({
        siteContextCategories: { terrain: { status: 'done', modelId: 'terrain', issues: [], attribution: [] } },
        models: new Map([['terrain', { ...model, geometryResult: { ...model.geometryResult!, meshes: [mesh] } }]]),
      }));
    };
    const r = makeRenderer();
    render(<Probe renderer={r.renderer} />);
    terrain({});
    const plain = r.theme()?.roads;
    terrain({ textureBitmap: {} as MeshData['textureBitmap'] });
    const onImage = r.theme()?.roads;
    assert.ok(plain && onImage, 'the roads have a colour');
    assert.notDeepEqual(onImage, plain, 'the image changes the colour of the roads');
    terrain({});
    assert.deepEqual(r.theme()?.roads, plain, 'and it is the plain one again without the image');
  });
});
