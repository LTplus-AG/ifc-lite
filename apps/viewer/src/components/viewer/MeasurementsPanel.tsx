/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Measurements side panel (#5502, charter #5478 item 20): the LIST / POINT /
 * QTY readouts that used to expand out of the floating Measure card over the
 * model. Docks in the right pane like every other side panel (registry id
 * `measurements`, `renderPanelBody`), so it can float, pop out to a second
 * screen and scroll on its own — a list of thirty measurements no longer
 * covers the thing it measures. Flag-free like Environment / Point clouds
 * (#1869 precedent): driven purely by `sidebarActivePanel`.
 *
 * The Measure tool's bar (`MeasureToolbar`) opens it; it stays useful after
 * the tool is closed because finished measurements outlive the gesture.
 */

import { consumeMeasurementDestination, useMeasurementDestination } from '@/lib/panels/measurement-destination';
import { useEffect, useState } from 'react';
import { Boxes, Crosshair, List, Ruler, Trash2 } from 'lucide-react';
import { PanelHeader } from '@/components/ui/panel-header';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n/useTranslation';
import type { TranslationKey } from '@/i18n/en';
import { MeasurementList } from './tools/MeasurementList';
import { MeasurePointReadout } from './tools/MeasurePointReadout';
import { MeasureQuantities } from './tools/MeasureQuantities';
import { SweptDiskInspection } from './properties/SweptDiskInspection';
import { useAssistantAction } from './assistant/AssistantAction';

type PanelTab = 'list' | 'point' | 'quantities' | 'centreline';

const TABS: ReadonlyArray<{ id: PanelTab; labelKey: TranslationKey; titleKey: TranslationKey; icon: typeof List }> = [
  { id: 'list', labelKey: 'measure.section.list.label', titleKey: 'measure.section.list.title', icon: List },
  { id: 'point', labelKey: 'measure.section.point.label', titleKey: 'measure.section.point.title', icon: Crosshair },
  { id: 'quantities', labelKey: 'measure.section.quantities.label', titleKey: 'measure.section.quantities.title', icon: Boxes },
  { id: 'centreline', labelKey: 'measure.section.centreline.label', titleKey: 'measure.section.centreline.title', icon: Ruler },
];

export function MeasurementsPanel({ onClose }: { onClose?: () => void }) {
  const assistantAction = useAssistantAction();
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs();
  const pointMode = useViewerStore((s) => s.activeTool === 'measure' && s.measureMode === 'point');
  const destination = useMeasurementDestination();
  // Touch sequences expose Finish in List; explicit palette destinations win.
  const sequenceOpen = useViewerStore((s) => s.pointerInput === 'touch' && (s.activePolyline !== null || s.activeRadius !== null));
  const [tab, setTab] = useState<PanelTab>(() =>
    destination.revision && destination.tab
      ? destination.tab
      : sequenceOpen
        ? 'list'
        : pointMode
          ? 'point'
          : 'list',
  );
  const [prev, setPrev] = useState({ revision: destination.revision, pointMode, sequenceOpen });
  if (
    prev.revision !== destination.revision
    || prev.pointMode !== pointMode
    || prev.sequenceOpen !== sequenceOpen
  ) {
    setPrev({ revision: destination.revision, pointMode, sequenceOpen });
    if (destination.revision && destination.tab && prev.revision !== destination.revision) {
      setTab(destination.tab);
    } else if (sequenceOpen && !prev.sequenceOpen) {
      setTab('list');
    } else if (pointMode && !prev.pointMode) {
      setTab('point');
    }
  }
  useEffect(() => {
    if (destination.revision && destination.tab) {
      consumeMeasurementDestination(destination.revision);
    }
  }, [destination.revision, destination.tab]);
  const clearMeasurements = useViewerStore((s) => s.clearMeasurements);
  const count = useViewerStore(
    (s) =>
      s.measurements.length +
      s.polylineMeasurements.length +
      s.angleMeasurements.length +
      s.radiusMeasurements.length,
  );

  const clearAll = async () => {
    if (await confirmDialog({ description: t('measure.clearAllConfirm'), destructive: true })) clearMeasurements();
  };

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as PanelTab)} className="flex h-full flex-col">
      <PanelHeader
        icon={<Ruler className="text-overlay-accent" />}
        title={t('measure.panel.title')}
        meta={count > 0 && <span className="text-xs tabular-nums text-muted-foreground">{count}</span>}
        actions={[
          count > 0 && {
            id: 'measurements-clear', label: t('measure.clearAll'), icon: <Trash2 className="h-4 w-4" />,
            onSelect: () => void clearAll(),
          },
          assistantAction,
        ]}
        onClose={onClose}
        closeLabel={t('measure.panel.close')}
      />

      <TabsList scrollable className="flex h-auto shrink-0 justify-start gap-1 rounded-none border-b bg-transparent px-3 py-1.5" aria-label={t('measure.panel.title')}>
        {TABS.map(({ id, labelKey, titleKey, icon: Icon }) => (
          <TabsTrigger
            key={id}
            value={id}
            title={t(titleKey)}
            className="inline-flex items-center gap-1 px-2 py-1"
          >
            <Icon className="h-3 w-3" />
            {t(labelKey)}
          </TabsTrigger>
        ))}
      </TabsList>

      <TabsContent value="list" className="mt-0 min-h-0 flex-1 overflow-y-auto"><MeasurementList /></TabsContent>
      <TabsContent value="point" className="mt-0 min-h-0 flex-1 overflow-y-auto"><MeasurePointReadout /></TabsContent>
      <TabsContent value="quantities" className="mt-0 min-h-0 flex-1 overflow-y-auto"><MeasureQuantities /></TabsContent>
      <TabsContent value="centreline" className="mt-0 min-h-0 flex-1 overflow-y-auto p-2"><SweptDiskInspection enabled={tab === 'centreline'} /></TabsContent>
    </Tabs>
  );
}
