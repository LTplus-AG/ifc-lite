/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback } from 'react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { downloadBlob } from '@/lib/export/download';
import type { PreparedImage } from '@/lib/ifcrender/images';

export function Picture({ blob, alt, small = false, className, onRatio }: {
  blob: Blob; alt: string; small?: boolean; className?: string; onRatio?: (ratio: number) => void;
}) {
  const ref = useCallback((image: HTMLImageElement | null) => {
    if (!image) return;
    const url = URL.createObjectURL(blob);
    image.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return <img ref={ref} alt={alt} onLoad={({ currentTarget }) => onRatio?.(currentTarget.naturalWidth / currentTarget.naturalHeight)}
    className={className ?? (small ? 'h-20 max-w-full rounded object-contain' : 'max-h-56 w-full object-contain')} />;
}

export function Choice<T extends string>({ label, value, choices, change }: {
  label: string; value: T; choices: readonly (readonly [T, string])[]; change: (v: T) => void;
}) {
  return <Field label={label} className="min-w-0" labelClassName="text-xs">
    <Select value={value} onValueChange={next => {
      const match = choices.find(([v]) => v === next);
      if (match) change(match[0]);
    }}>
      <SelectTrigger className="h-8 min-w-0 px-2 text-xs"><SelectValue /></SelectTrigger>
      <SelectContent>
        {choices.map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
      </SelectContent>
    </Select>
  </Field>;
}

export function imageName(blob: Blob, index: number) {
  return 'IFCRender-' + (index + 1) + (blob.type === 'image/png' ? '.png' : '.jpg');
}

export function Review({ images, prompt, copy }: {
  images: PreparedImage[]; prompt: string; copy?: (index: number) => void;
}) {
  const { t } = useTranslation();
  return <>
    <div className="grid grid-cols-2 gap-2">
      {images.map((img, index) => <figure key={index} className="min-w-0 space-y-1">
        <Picture blob={img.blob} alt={t('ifcrender.image') + (index + 1)} small />
        <figcaption className="text-xs text-muted-foreground">{index + 1} · {img.width} × {img.height}</figcaption>
        <div className="flex flex-wrap gap-1">
          {copy && <Button type="button" size="sm" variant="outline" onClick={() => copy(index)}>
            {t('ifcrender.copyImage')} {index + 1}
          </Button>}
          <Button type="button" size="sm" variant="outline" onClick={() => downloadBlob(img.blob, imageName(img.blob, index))}>
            {t('ifcrender.download')} {index + 1}
          </Button>
        </div>
      </figure>)}
    </div>
    <p className="max-h-44 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 leading-relaxed" dir="auto">{prompt}</p>
  </>;
}

export function KeyField({ value, change }: { value: string; change: (value: string) => void }) {
  const { t } = useTranslation();
  return <div className="space-y-2 text-xs">
    <div className="flex items-end gap-2">
      <Field label={t('ifcrender.geminiApiKeyThisTab')} className="min-w-0 flex-1" labelClassName="text-xs">
        <Input className="ph-no-capture" type="password" autoComplete="off" spellCheck={false}
          value={value} onChange={e => change(e.target.value)} />
      </Field>
      <Button variant="outline" size="sm" onClick={() => change('')} disabled={!value}>{t('ifcrender.clear')}</Button>
    </div>
    <div className="flex flex-wrap gap-3">
      <a href="https://aistudio.google.com/api-keys" className="underline" target="_blank" rel="noreferrer">{t('ifcrender.getAKey')} ↗</a>
      <a href="https://aistudio.google.com/rate-limit" className="underline" target="_blank" rel="noreferrer">{t('ifcrender.projectLimits')} ↗</a>
      <a href="https://ai.google.dev/gemini-api/docs/pricing" className="underline" target="_blank" rel="noreferrer">{t('ifcrender.googlePricing')} ↗</a>
    </div>
    <p className="text-muted-foreground">{t('ifcrender.useARestrictedKeyOn')}
      <a href="https://developers.google.com/profile/help/benefits" className="underline" target="_blank" rel="noreferrer">{t('ifcrender.developerCredits')} ↗</a>.</p>
  </div>;
}
