/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Model workspace's Plan ‖ 3D split (charter #6232, M2 §1.2): the 3D
 * viewport on the right, the storey plan on the left, 40/60 by default, in
 * the layout the session slice holds (`modelLayout`, persisted). Outside the
 * workspace, or in the '3d' layout, the viewport has the panel to itself.
 *
 * The viewport (`children`) keeps ONE position in the tree whatever the
 * layout: the plan pane and its handle are optional siblings before it, so
 * switching layouts never remounts the 3D view (and its GPU device) — the
 * side-by-side drawing preset's branch swap does, which is why this is not
 * built the same way.
 *
 * The plan pane is `PlanView` (M2.4). Which layout shows, and the pane
 * sizes, follow `model-layout.ts`: the 3D pane never gets narrower than its
 * HUD needs. The shared workspace bar remains visible in every layout.
 */

import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Panel, Group as PanelGroup, Separator as PanelResizeHandle, type PanelImperativeHandle } from 'react-resizable-panels';
import { useTranslation } from '@/i18n';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { lazyChunk } from '@/lib/lazy-chunk';
import { LiveViewerScope, useViewerStore } from '@/store';
import { loadBuiltinCommands } from '@/lib/commands/modeling/lazy-edit-commands';
import { MODEL_3D_MIN_PX, PLAN_MIN_PX, effectiveModelLayout, planPaneResize, planPaneWidth, splitFits, useMeasuredSplitWidth } from './model-layout';

const PlanView = lazyChunk(() =>
  Promise.all([import('../plan/PlanView'), loadBuiltinCommands()]).then(([m]) => ({ default: m.PlanView })),
);

export function ModelWorkspaceSplit({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const entry = useViewerStore((s) => s.session?.entry);
  const pick = useViewerStore((s) => s.session?.startIn3D ? '3d' : s.modelLayout);
  const picked = useViewerStore((s) => s.session?.layoutPicked === true);
  const inWorkspace = useViewerStore((s) => s.workspaceMode === 'model');
  const [headerHost, setHeaderHost] = useState<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const width = useMeasuredSplitWidth(hostRef);
  const layout = effectiveModelLayout(pick, width);
  const planRef = useRef<PanelImperativeHandle>(null);
  const showPlan = inWorkspace && layout !== '3d';

  // Measure after entry has added the rail and inspector. This runs once per
  // session: reopening the sidebar is an intentional choice, kept until Split is picked again.
  useEffect(() => {
    if (!entry) return;
    const frame = requestAnimationFrame(() => {
      const s = useViewerStore.getState();
      const actual = hostRef.current?.getBoundingClientRect().width ?? 0;
      if (s.session?.entry === entry && !s.session.startIn3D && s.modelLayout !== '3d' && actual > 0
        && !splitFits(actual) && s.sidebarMode === 'expanded') s.setSidebarMode('collapsed');
    });
    return () => cancelAnimationFrame(frame);
  }, [entry]);

  // Resizing in the commit that MOUNTS the plan pane throws ("Layout not found
  // for Panel"): the group has not registered it yet, and the throw blanked
  // the whole viewer (#6315). So a fresh mount resizes a frame later (the
  // group would otherwise restore the pane's last size, not this layout's),
  // and a plan <-> split switch (or a resize in Plan) on a mounted pane
  // resizes at once.
  const applied = useRef<'plan' | 'split' | null>(null);
  useEffect(() => {
    if (!inWorkspace) { applied.current = null; return; }
    const next = showPlan ? layout as 'plan' | 'split' : null;
    const action = planPaneResize(applied.current, next, width);
    if (action === null) return;
    const frame = requestAnimationFrame(() => {
      applied.current = next;
      if (action === 'collapse') planRef.current?.collapse();
      else planRef.current?.resize(`${action}px`);
    });
    return () => cancelAnimationFrame(frame);
  }, [inWorkspace, showPlan, layout, width]);

  return (
    // The shared bar sits above the persistent pane group.
    <div ref={hostRef} data-model-split-width={width} className="flex h-full min-w-0 flex-1 flex-col">
      {inWorkspace && <div ref={setHeaderHost} className="shrink-0 min-w-0" />}
      {inWorkspace && picked && pick !== '3d' && width > 0 && !splitFits(width) && (
        <output data-model-layout-notice className="shrink-0 border-b border-border px-2 py-1 text-xs text-muted-foreground">{t('modelWorkspace.plan.noRoom')}</output>
      )}
      <PanelGroup orientation="horizontal" className="h-full min-w-0 flex-1" data-model-layout={showPlan ? layout : '3d'}>
        {inWorkspace && (
          <Panel id="model-plan-panel" collapsible collapsedSize="0px" panelRef={planRef} defaultSize={showPlan ? `${planPaneWidth(layout as 'plan' | 'split', width)}px` : '0px'} minSize={`${PLAN_MIN_PX}px`}>
            <div data-model-plan-pane aria-hidden={!showPlan} inert={!showPlan} className="h-full w-full">
              {/* A modelling surface like the 3D view: while shown, it follows an edit in its own task (#10535). */}
              <LiveViewerScope live={showPlan}>
                <ChunkErrorBoundary label="Plan view">
                  <Suspense fallback={null}>
                    <PlanView layout={layout} headerHost={headerHost} hidden={!showPlan} />
                  </Suspense>
                </ChunkErrorBoundary>
              </LiveViewerScope>
            </div>
          </Panel>
        )}
        {showPlan && (
          <PanelResizeHandle className="shell-splitter-v" />
        )}
        {/* Never narrower than its HUD needs (measured, `model-layout.ts`); bare numbers are px in v4, so sizes carry units. */}
        <Panel id="model-3d-panel" minSize={showPlan ? `${MODEL_3D_MIN_PX}px` : undefined}>
          {children}
        </Panel>
      </PanelGroup>
    </div>
  );
}
