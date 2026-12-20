/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useRef, useState } from 'react';
import { Check, Copy, ExternalLink, ImagePlus, Share2 } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { downloadBlob } from '@/lib/export/download';
import type { PreparedImage } from '@/lib/ifcrender/images';
import { Review, imageName } from './Controls';

// PNG is the portable clipboard format. Keep JPEG conversion local and start
// clipboard.write within the click gesture, even when decoding is asynchronous.
async function png(blob: Blob) {
  if (blob.type === 'image/png') return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.drawImage(bitmap, 0, 0);
    return await canvas.convertToBlob({ type: 'image/png' });
  } finally {
    bitmap.close();
  }
}

function shareFiles(images: PreparedImage[]) {
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return;
  const files = images.map(({ blob }, index) => new File([blob], imageName(blob, index), { type: blob.type }));
  if (navigator.canShare({ files })) return files;
}

export function ManualHandoff({ prompt, images, instructions, onImport }: {
  prompt: string; images: PreparedImage[]; instructions: string; onImport: (file: File) => void;
}) {
  const { t } = useTranslation();
  const picker = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState('');
  const [copied, setCopied] = useState<number | 'brief'>();
  const files = shareFiles(images);
  async function copy(index?: number) {
    setCopied(undefined);
    try {
      if (index === undefined) await navigator.clipboard.writeText(prompt);
      else {
        const data = png(images[index].blob);
        void data.catch(() => { /* swallow-ok: write reports failure, even if denied before the codec settles. */ });
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': data })]);
      }
      setCopied(index ?? 'brief');
      setStatus(t('ifcrender.copied') + (index === undefined ? '' : ' · ' + (index + 1)));
    } catch {
      if (index === undefined) downloadBlob(new Blob([prompt], { type: 'text/plain' }), 'IFCRender.txt');
      setStatus(t('ifcrender.copyFailed'));
    }
  }
  async function share() {
    if (!files) return;
    setCopied(undefined);
    setStatus('');
    try { await navigator.share({ files, text: prompt }); }
    catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setStatus(t('ifcrender.shareFailed'));
    }
  }
  function receive(incoming: FileList) {
    setCopied(undefined);
    setStatus('');
    // File.type can be empty on drop. Use the picker's byte and size checks.
    if (incoming.length === 1) onImport(incoming[0]);
    else setStatus(t('ifcrender.oneImage'));
  }
  return <section className="space-y-3">
    <div className="space-y-2">
      <Button asChild size="sm" variant="outline" className="w-full gap-2">
        <a href="https://gemini.google.com/app" target="_blank" rel="noreferrer">
          {t('ifcrender.openGemini')}<ExternalLink aria-hidden="true" />
        </a>
      </Button>
      <p className="leading-relaxed text-muted-foreground">{t('ifcrender.downloadTheNumberedImagesAbove')}</p>
    </div>
    <Review images={images} prompt={prompt} instructions={instructions} copied={copied}
      copy={typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function' ? copy : undefined} />
    <Button size="sm" variant="outline" className="w-full gap-2" onClick={() => copy()}>
      {copied === 'brief' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{t('ifcrender.copyBrief')}
    </Button>
    <output className={copied !== undefined ? 'sr-only' : 'block font-medium empty:hidden'}>{status}</output>
    {files && <div className="space-y-1">
      <Button size="sm" className="h-auto w-full gap-2 whitespace-normal py-2" onClick={share}>
        <Share2 aria-hidden="true" />{t('ifcrender.shareInputs')}
      </Button>
      <p className="leading-relaxed text-muted-foreground">{t('ifcrender.shareHelp')}</p>
    </div>}
    <Button type="button" variant="outline" onClick={() => picker.current?.click()}
      className="h-auto w-full flex-col whitespace-normal border-dashed p-3 text-xs"
      onDragOver={e => { e.preventDefault(); e.stopPropagation(); }}
      onDrop={e => { e.preventDefault(); e.stopPropagation(); receive(e.dataTransfer.files); }}
      onPaste={e => { e.preventDefault(); e.stopPropagation(); receive(e.clipboardData.files); }}>
      <ImagePlus aria-hidden="true" className="text-muted-foreground" />
      <span>{t('ifcrender.importResult')}</span>
      <span className="font-normal text-muted-foreground">{t('ifcrender.importHelp')}</span>
    </Button>
    <Input ref={picker} hidden aria-label={t('ifcrender.importResult')} type="file" accept="image/jpeg,image/png"
      onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) onImport(file);
      }} />
  </section>;
}
