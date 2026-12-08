/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useRef } from 'react';
import type { Renderer, VisualEnhancementOptions } from '@ifc-lite/renderer';
import type { SectionPlane } from '@/store';
import { useViewerStore } from '@/store';
import { registerFinalizePending } from '@/lib/scene-settled';
import { cleanup, render, settle } from '@/test/render.js';
import { useRenderUpdates } from './useRenderUpdates.js';

const SECTION: SectionPlane = { axis: 'down', position: 50, enabled: false, flipped: false } as SectionPlane;
const EMPTY_HIDDEN = new Set<number>();

function makeRenderer() {
  let renders = 0;
  const renderer = new Proxy({}, {
    get: (_t, key) => key === 'requestRender' ? () => { renders += 1; } : () => {},
  });
  return { count: () => renders, renderer: renderer as unknown as Renderer };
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
