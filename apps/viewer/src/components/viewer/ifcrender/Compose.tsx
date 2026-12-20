/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useSyncExternalStore } from 'react';
import { Camera, Scan, ScanLine } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useViewerStore } from '@/store';
import { photorealActive, subscribePhotoreal } from '@/lib/photoreal/photoreal-host';
import type { Brief, Source } from '@/lib/ifcrender/brief';
import type { captureShot } from '@/lib/ifcrender/capture';
import { Choice, Picture } from './Controls';

export type Options = Parameters<typeof captureShot>[1];

export function Compose({ source, brief, patch, options, capture, reference, refining }: {
  source?: Source; brief: Brief; patch: (update: Partial<Brief>) => void; options: Options;
  capture: (options: Options) => void; reference: (file: File) => void; refining: boolean;
}) {
  const { t } = useTranslation();
  const active = useSyncExternalStore(subscribePhotoreal, photorealActive, photorealActive);
  const selected = useViewerStore(s => s.selectedEntityIds.size > 0 || s.selectedEntityId != null);
  const world = useViewerStore(s => s.cesiumEnabled);
  return <div className="space-y-3">
    <div className="min-w-0 space-y-3">
      {source && <div className="overflow-hidden rounded-md bg-muted">
        <Picture blob={source.frame.blob} alt={t('ifcrender.capturedView')} />
      </div>}
      {source && <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
        <span>{source.shot.trace ? t('ifcrender.pathTraced') : t('ifcrender.viewport')} · {source.frame.width} × {source.frame.height} · {source.frame.aspectRatio}</span>
        <span>{source.shot.camera.orthographic ? t('ifcrender.orthographic') : t('ifcrender.perspective')}</span>
      </div>}
      {!world && <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant={source ? 'outline' : 'default'}
          className={source ? 'flex-1 gap-1.5' : 'h-10 w-full gap-2'}
          onClick={() => capture(source ? options : { trace: active, selection: false, framing: 'current' })}>
          <Camera className="size-3.5" />
          {source ? t('ifcrender.retake') : active ? t('ifcrender.useLocalRender') : t('ifcrender.capture')}
        </Button>
        {(active || options.trace) && <Button size="sm" variant="outline"
          onClick={() => capture({ trace: !!source && !options.trace && active, selection: false, framing: 'current' })}>
          {!source || options.trace ? t('ifcrender.useViewport') : t('ifcrender.useLocalRender')}</Button>}
        {!options.trace && <>
          {options.framing !== 'current' && <Button size="sm" variant="outline"
            onClick={() => capture({ ...options, framing: 'current' })}>{t('ifcrender.currentView')}</Button>}
          {options.framing !== 'context' && <Button size="sm" variant="outline" className="gap-1.5"
            onClick={() => capture({ ...options, framing: 'context' })}>
            <Scan className="size-3.5" />{t('ifcrender.moreContext')}</Button>}
          {selected && options.framing !== 'subject' && <Button size="sm" variant="outline" className="gap-1.5"
            onClick={() => capture({ ...options, framing: 'subject' })}>
            <ScanLine className="size-3.5" />{t('ifcrender.frameSelection')}</Button>}
        </>}
      </div>}
      {!world && !options.trace && (selected || options.selection) && <Checkbox
        label={t('ifcrender.includeSelectionAsAFinish')} checked={options.selection}
        onCheckedChange={selection => capture({ ...options, selection })} />}
      {source?.guide && <Picture blob={source.guide.blob} alt={t('ifcrender.selectionGuide')} small />}
      {source && <p className="leading-relaxed text-muted-foreground">{t('ifcrender.checkTheCropGroundContact')}</p>}
    </div>
    <div className="min-w-0 space-y-3 border-t pt-3">
      <Field label={refining ? t('ifcrender.describeYourRefinement') : t('ifcrender.sceneBrief')} labelClassName="text-xs">
        <Textarea className="min-h-20 ph-no-capture" maxLength={4000} value={brief.instructions}
          placeholder={t('ifcrender.aQuietHarbourWarmTimber')}
          onChange={e => patch({ instructions: e.target.value })} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Choice label={t('ifcrender.lighting')} value={brief.light} change={light => patch({ light })}
          choices={[['viewer', refining ? t('ifcrender.keepResult') : t('ifcrender.matchView')], ['sunset', t('ifcrender.goldenHour')], ['overcast', t('ifcrender.overcast')], ['night', t('ifcrender.blueHour')]]} />
        <Choice label={t('ifcrender.environment')} value={brief.site} change={site => patch({ site })}
          choices={[['existing', t('ifcrender.keepSite')], ['promenade', t('ifcrender.promenade')], ['pier', t('ifcrender.timberPier')], ['interior', t('ifcrender.interior')]]} />
      </div>
      {source?.shot.materialPickFailed && <output className="block text-xs text-warning">
        {t('ifcrender.materialPickFailed')}
      </output>}
      {source && source.shot.materials.length > 0 && <Checkbox
        label={<>{t('ifcrender.modelMaterialCues')} · {source.shot.materials.join(', ')}</>}
        checked={brief.useMaterials} onCheckedChange={useMaterials => patch({ useMaterials })} />}
      <Field label={t('ifcrender.finishStudy')} labelClassName="text-xs">
        <Input className="ph-no-capture" value={brief.finish} placeholder={t('ifcrender.keepVisibleMaterials')}
          maxLength={500} onChange={e => patch({ finish: e.target.value })} />
      </Field>
      {brief.reference ? <>
        <div className="flex items-center justify-between gap-2">
          <Picture blob={brief.reference.blob} alt={t('ifcrender.reference')} small />
          <Button variant="outline" size="sm" onClick={() => patch({ reference: undefined })}>{t('ifcrender.remove')}</Button>
        </div>
        <Choice label={t('ifcrender.usePhotoFor')} value={brief.referenceRole} change={referenceRole => patch({ referenceRole })}
          choices={[['style', t('ifcrender.styleOnly')], ['site', t('ifcrender.siteInspiration')]]} />
      </> : <Field label={t('ifcrender.yourReferencePhotoOptional')} labelClassName="text-xs">
        <Input type="file" accept="image/jpeg,image/png" onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) reference(file);
        }} />
      </Field>}
    </div>
  </div>;
}
