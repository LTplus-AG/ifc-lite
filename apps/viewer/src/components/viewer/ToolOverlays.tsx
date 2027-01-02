/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounts the active tool's HUD presence from the `TOOL_HUD` table (#5503,
 * charter #5478): its bar into the HUD's top-center region, its hint into
 * the bottom-center region (both through `HudItem`, the only placement
 * knob a tool gets), and its scene layer (`entry.Scene`) as a plain child —
 * `WorldLabel` / `CursorInput` etc. in a tool's scene layer reach the
 * shared projector through `ViewportContainer`'s `SceneOverlayRoot`, the
 * ancestor `<ToolOverlays>` now renders under.
 *
 * Until #5512, this component mounted its OWN `SceneOverlayRoot` (#5486
 * kernel, first consumer #5502) — a second projector/layer instance
 * alongside `ViewportContainer`'s, because at the time every sibling
 * overlay (`AnnotationLayer`, `BCFOverlay`, `CollabPresenceLayer`,
 * `BasepointOverlay`, `ZoneOverlay`) still ran its own rAF loop and had no
 * reason to share one. Now that all of them are on the kernel, one root
 * per viewport is enough: `ViewportContainer` mounts `<ToolOverlays>`
 * inside its own `<SceneOverlayRoot>` instead of this component owning a
 * second one — two `SceneOverlayRoot`s would mean two independent rAF
 * loops and two competing `<defs>` mounting the SAME filter/marker ids
 * (`OverlayDefs`' own docblock: "a second `<defs>` mounting the same id in
 * the same document is undefined behaviour — the browser picks one").
 */

import { Suspense, useEffect, type ReactNode } from 'react';
import { KEYBOARD_PRIORITY, registerKeyboardCommand } from '@/lib/commands/dispatcher';
import { lazyToolComponent } from '@/lib/viewport-ui/lazy-tool-component';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { HudHint, HudItem } from '../viewport-ui/hud';
import { lazyChunk } from '@/lib/lazy-chunk';
import { isSnapPicking } from '@/lib/snap/corner-assist';
import { TOOL_HUD, isToolId } from '@/lib/viewport-ui/tool-hud-registry';

const SnapCornerMarkers = lazyChunk(() =>
  import('./tools/SnapCornerMarkers').then((m) => ({ default: m.SnapCornerMarkers })),
);

const WorkplaneScene = lazyChunk(() =>
  import('./model/WorkplaneScene').then((m) => ({ default: m.WorkplaneScene })),
);
const ModelOnboardingHint = lazyChunk(() =>
  import('./model/ModelOnboardingHint').then((m) => ({ default: m.ModelOnboardingHint })),
);

const { Component: RepositionRuntimeHost, ready: loadRepositionTool } = lazyToolComponent(
  () => import('./reposition/RepositionRuntimeHost').then(m => m.RepositionRuntimeHost),
  'RepositionRuntimeHost',
);

export { loadRepositionTool };

function RepositionLoading() {
  useEffect(() => registerKeyboardCommand('reposition.cancel', () => {
    useViewerStore.getState().closeReposition();
  }, { allowInTextEntry: true, ignoreModifiers: true, priority: KEYBOARD_PRIORITY.activeOverlay }), []);
  return null;
}

export function ToolOverlays(): ReactNode {
  const activeTool = useViewerStore((s) => s.activeTool);
  const repositionOpen = useViewerStore((s) => s.repositionOpen);
  const modelWorkspace = useViewerStore((s) => s.workspaceMode === 'model');
  const snapPicking = useViewerStore((s) => s.snapEnabled && isSnapPicking(s));
  useEffect(() => {
    if (repositionOpen && activeTool !== 'select') useViewerStore.getState().closeReposition();
  }, [repositionOpen, activeTool]);
  if (repositionOpen && activeTool === 'select') return (
    <>
      <Suspense fallback={<RepositionLoading />}><RepositionRuntimeHost /></Suspense>
      {snapPicking && <Suspense fallback={null}><SnapCornerMarkers /></Suspense>}
    </>
  );

  const entry = isToolId(activeTool) ? TOOL_HUD[activeTool] : undefined;
  return (
    <>
      {/* The Model workspace's own layer, under whatever tool runs in it (#6232). */}
      {modelWorkspace && (
        <Suspense fallback={null}>
          <WorkplaneScene />
          <ModelOnboardingHint />
        </Suspense>
      )}
      {entry?.Bar && (
        <HudItem region="top-center" order={0}>
          <Suspense fallback={null}><entry.Bar /></Suspense>
        </HudItem>
      )}
      {snapPicking && <Suspense fallback={null}><SnapCornerMarkers /></Suspense>}
      {entry?.Scene && <Suspense fallback={null}><entry.Scene /></Suspense>}
      {entry?.hint && <ToolHint hint={entry.hint} />}
    </>
  );
}

function ToolHint({ hint }: { hint: string }): ReactNode {
  const { t } = useTranslation();
  return (
    <HudItem region="bottom-center" order={0}>
      <HudHint>{t(hint as TranslationKey)}</HudHint>
    </HudItem>
  );
}
