/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ribbon · Home tab — the everyday loop: pick a tool, measure or cut,
 * and get the camera back home.
 */

import { Select, Walk, Annotate, Measure, Section, Home, Reposition } from '@/icons';
import { useSyncExternalStore } from 'react';
import { useViewerStore } from '@/store';
import { walkStartStore } from '../../walk/walkStart';
import { tourAnchor, toolAnchor } from '@/lib/tours/anchors';
import { useTranslation } from '@/i18n';
import { hasRetainedShapeOnlyModel, RETAINED_SHAPE_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import {
  RibbonGroup,
  RibbonGroupDivider,
} from '../primitives';
import { RibbonCommandLargeButton } from '../command-button';
import { anyRibbonCommandAvailable } from '../../surface-command-features';

/** The Measure & Mark group's commands; the group goes when a host switched all of them off. */
const MEASURE_GROUP = ['tool:measure', 'tool:section', 'tool:annotate'] as const;

export function HomeTab() {
  const { t } = useTranslation();
  const activeTool = useViewerStore((state) => state.activeTool);
  const shapeOnly = useViewerStore((state) => hasRetainedShapeOnlyModel(state.models));
  const unboundedStreaming = useViewerStore((state) => hasUnboundedStreamingModel(state.models));
  const measureDisabled = shapeOnly || unboundedStreaming;
  const measureDisabledTooltip = unboundedStreaming
    ? t(UNBOUNDED_READ_ONLY_REASON)
    : shapeOnly
      ? t(RETAINED_SHAPE_ONLY_REASON)
      : undefined;
  const pickingWalkStart = useSyncExternalStore(walkStartStore.subscribe, walkStartStore.isArmed);

  return (
    <>
      <RibbonGroup label={t('ribbon.home.toolsGroup')}>
        <RibbonCommandLargeButton commandId="model:reposition" icon={Reposition} />
        <RibbonCommandLargeButton
          commandId="tool:select"
          icon={Select}
          active={activeTool === 'select'}
          {...tourAnchor(toolAnchor('select'))}
        />
        <RibbonCommandLargeButton
          commandId="tool:walk"
          icon={Walk}
          active={activeTool === 'walk'}
          {...tourAnchor(toolAnchor('walk'))}
        />
        <RibbonCommandLargeButton commandId="tool:walkFromPoint" active={pickingWalkStart} />
      </RibbonGroup>

      {anyRibbonCommandAvailable(MEASURE_GROUP) && (
        <>
          <RibbonGroupDivider />

          <RibbonGroup label={t('ribbon.home.measureGroup')}>
            <RibbonCommandLargeButton
              commandId="tool:measure"
              icon={Measure}
              active={activeTool === 'measure'}
              disabled={measureDisabled}
              tooltip={measureDisabledTooltip}
              {...tourAnchor(toolAnchor('measure'))}
            />
            <RibbonCommandLargeButton
              commandId="tool:section"
              icon={Section}
              active={activeTool === 'section'}
              {...tourAnchor(toolAnchor('section'))}
            />
            <RibbonCommandLargeButton
              commandId="tool:annotate"
              icon={Annotate}
              active={activeTool === 'annotate'}
              {...tourAnchor(toolAnchor('annotate'))}
            />
          </RibbonGroup>
        </>
      )}

      <RibbonGroupDivider />

      <RibbonGroup label={t('ribbon.home.sceneGroup')}>
        <RibbonCommandLargeButton
          commandId="view:home"
          icon={Home}
        />
      </RibbonGroup>
    </>
  );
}
