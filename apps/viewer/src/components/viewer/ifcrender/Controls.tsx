/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useId, useState, type Ref } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, Download } from 'lucide-react';
import { DISCLOSURE_GROUP, DisclosureSummary } from '@/components/ui/disclosure';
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

export function Review({ images, prompt, instructions, copy, copied }: {
  images: PreparedImage[]; prompt: string; instructions: string; copied?: number | 'brief'; copy?: (index: number) => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const promptId = useId();
  const Toggle = expanded ? ChevronUp : ChevronDown;
  return <div className="min-w-0 space-y-2">
    {images.map((img, index) => <figure key={index}
      className={index ? 'flex items-center gap-2 border-t pt-2' : 'space-y-2'}>
      <Picture blob={img.blob} alt={t('ifcrender.image') + (index + 1)}
        className={index ? 'size-16 shrink-0 rounded bg-muted object-contain' : 'max-h-44 w-full rounded-md bg-muted object-contain'} />
      <figcaption className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-1">
        <span className="flex items-center gap-2 tabular-nums text-muted-foreground">
          <span className="grid size-5 place-items-center rounded bg-muted font-medium text-foreground">{index + 1}</span>
          {img.width} × {img.height}
        </span>
        <span className="flex flex-wrap items-center gap-1">
          {copy && <Button type="button" size="sm" variant="outline" className="gap-1 px-2" onClick={() => copy(index)}>
            {copied === index ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{t('ifcrender.copyImage')} {index + 1}
          </Button>}
          <Button type="button" size="sm" variant="ghost" className="gap-1 px-2"
            onClick={() => downloadBlob(img.blob, imageName(img.blob, index))}>
            <Download aria-hidden="true" />{t('ifcrender.download')} {index + 1}
          </Button>
        </span>
      </figcaption>
    </figure>)}
    <div className="rounded-md bg-muted">
      <Button type="button" variant="ghost" size="sm" className="w-full justify-between px-2"
        aria-expanded={expanded} aria-controls={promptId} onClick={() => setExpanded(value => !value)}>
        {expanded ? t('ifcrender.collapsePrompt') : t('ifcrender.fullPrompt')}<Toggle aria-hidden="true" />
      </Button>
      <div className="px-2 pb-2">
        {!expanded && <p className="line-clamp-3 whitespace-pre-wrap leading-relaxed" dir="auto">{instructions.trim() || prompt}</p>}
        <p id={promptId} hidden={!expanded} className="whitespace-pre-wrap break-words leading-relaxed" dir="auto">{prompt}</p>
      </div>
    </div>
  </div>;
}

export function ProjectLimits() {
  const { t } = useTranslation();
  return <a href="https://aistudio.google.com/rate-limit" className="underline underline-offset-2" target="_blank" rel="noreferrer">
    {t('ifcrender.projectLimits')} ↗
  </a>;
}

export function KeyField({ value, change, inputRef }: {
  value: string; change: (value: string) => void; inputRef: Ref<HTMLInputElement>;
}) {
  const { t } = useTranslation();
  return <div className="space-y-2 text-xs">
    <div className="flex items-end gap-2">
      <Field label={t('ifcrender.geminiApiKeyThisTab')} className="min-w-0 flex-1" labelClassName="text-xs">
        <Input ref={inputRef} className="ph-no-capture scroll-mt-16" type="password" autoComplete="off" spellCheck={false}
          value={value} onChange={e => change(e.target.value)} />
      </Field>
      <Button variant="outline" size="sm" onClick={() => change('')} disabled={!value}>{t('ifcrender.clear')}</Button>
    </div>
    <div className="flex flex-wrap gap-3">
      <a href="https://aistudio.google.com/api-keys" className="underline" target="_blank" rel="noreferrer">{t('ifcrender.getAKey')} ↗</a>
      <ProjectLimits />
      <a href="https://ai.google.dev/gemini-api/docs/pricing" className="underline" target="_blank" rel="noreferrer">{t('ifcrender.googlePricing')} ↗</a>
    </div>
    <details className={DISCLOSURE_GROUP}>
      <DisclosureSummary className="text-muted-foreground">{t('ifcrender.keyHelp')}</DisclosureSummary>
      <p className="pt-1 leading-relaxed text-muted-foreground">{t('ifcrender.useARestrictedKeyOn')}
        <a href="https://developers.google.com/profile/help/benefits" className="underline" target="_blank" rel="noreferrer">{t('ifcrender.developerCredits')} ↗</a>.</p>
    </details>
  </div>;
}
