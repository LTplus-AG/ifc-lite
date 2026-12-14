/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState } from 'react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { downloadBlob } from '@/lib/export/download';
import type { RenderRecord } from '@/lib/ifcrender/library';
import { Picture } from './Controls';

async function comparison(record: RenderRecord, labels: string[]) {
  const canvas = new OffscreenCanvas(2400, 1260);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas unavailable');
  context.fillStyle = 'white';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = 'black';
  context.font = '28px sans-serif';
  for (const [index, image] of [record.shot.image, record.image].entries()) {
    const bitmap = await createImageBitmap(image);
    try {
      const scale = 1176 / Math.max(bitmap.width, bitmap.height);
      const x = index * 1200;
      const w = bitmap.width * scale;
      const h = bitmap.height * scale;
      context.fillText(labels[index], x + 12, 42);
      context.drawImage(bitmap, x + (1200 - w) / 2, 60 + (1200 - h) / 2, w, h);
    } finally {
      bitmap.close();
    }
  }
  return canvas.convertToBlob();
}

type Mode = 'source' | 'result' | 'pair' | 'wipe';

export function GalleryCompare({ record }: { record: RenderRecord }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>('result');
  const [ratio, setRatio] = useState<number>();
  const [split, setSplit] = useState(50);
  const [exporting, setExporting] = useState(false);
  const [failed, setFailed] = useState(false);
  const source = t('ifcrender.source');
  const result = t('ifcrender.aiConcept');
  const pair = t('ifcrender.sideBySide');
  const wipe = t('ifcrender.wipe');
  const { shot } = record;
  const mismatch = ratio !== undefined && Math.abs(ratio * shot.height / shot.width - 1) > 0.01;
  const save = (blob: Blob, suffix: string) =>
    downloadBlob(blob, `IFCRender-${suffix}-${record.createdAt}.${blob.type === 'image/jpeg' ? 'jpg' : 'png'}`);
  async function exportPair() {
    setExporting(true);
    setFailed(false);
    try {
      save(await comparison(record, [source, result]), 'comparison');
    } catch {
      setFailed(true);
    } finally {
      setExporting(false);
    }
  }

  return <div className="space-y-2">
    <SegmentedControl<Mode> label={pair} size="sm" value={mode} onValueChange={setMode}
      className="flex-wrap" options={[
        { value: 'source', label: source }, { value: 'result', label: result },
        { value: 'pair', label: pair }, { value: 'wipe', label: wipe, disabled: ratio === undefined || mismatch },
      ]} />
    <div className={`relative grid overflow-hidden rounded-md bg-muted ${mode === 'pair' ? 'grid-cols-2 gap-1' : 'grid-cols-1'}`}>
      <div className={mode === 'result' ? 'hidden' : mode === 'wipe' ? 'absolute inset-0 z-10' : 'min-w-0'}
        style={mode === 'wipe' ? { clipPath: `inset(0 ${100 - split}% 0 0)` } : undefined}>
        {mode === 'pair' && <div className="p-1 text-center">{source}</div>}
        <Picture blob={shot.image} alt={source} className={mode === 'pair' ? 'h-32 w-full object-contain' : 'h-56 w-full object-contain'} />
      </div>
      <div className={mode === 'source' ? 'hidden' : 'min-w-0'}>
        {mode === 'pair' && <div className="p-1 text-center">{result}</div>}
        <Picture blob={record.image} alt={result} onRatio={setRatio} className={mode === 'pair' ? 'h-32 w-full object-contain' : 'h-56 w-full object-contain'} />
      </div>
      {mode === 'wipe' && <div style={{ left: `${split}%` }} className="absolute inset-y-0 z-10 border-l-2 border-background shadow" />}
    </div>
    {mode === 'wipe' && <Input type="range" aria-label={wipe} value={split} className="w-full border-0 p-0 shadow-none"
      onChange={event => setSplit(event.currentTarget.valueAsNumber)} />}
    {mismatch && <output>{t('ifcrender.aspectRatiosDifferUseSide')}</output>}
    {mode === 'wipe' && <p>{t('ifcrender.sourceOnTheLeftCheck')}</p>}
    <div className="flex flex-wrap items-center gap-1">
      <span>{t('ifcrender.download')}</span>
      <Button size="sm" variant="outline" onClick={() => save(record.image, 'concept')}>{result}</Button>
      <Button size="sm" variant="outline" onClick={() => save(shot.image, 'source')}>{source}</Button>
      <Button size="sm" variant="outline" disabled={exporting} onClick={exportPair}>{pair}</Button>
    </div>
    {failed && <p role="alert">{t('ifcrender.couldNotExportComparison')}</p>}
  </div>;
}
