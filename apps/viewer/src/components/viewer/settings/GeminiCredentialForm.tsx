/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/i18n/catalogues/render-panel.register';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { DISCLOSURE_GROUP, DisclosureSummary } from '@/components/ui/disclosure';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/field';
import { useTranslation } from '@/i18n';
import { setGeminiKey } from '@/services/api-keys';
import { ProjectLimits } from '../ifcrender/Controls';

export function GeminiCredentialForm({ configured }: { configured: boolean }) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [hasDraft, setHasDraft] = useState(false);
  // A page can freeze before React commits. Clear the field synchronously
  // and keep only its presence in state, never a second copy of the draft.
  const clearDraft = useCallback(() => {
    if (input.current) input.current.value = '';
    setHasDraft(false);
  }, []);
  useLayoutEffect(() => {
    window.addEventListener('pagehide', clearDraft);
    return () => window.removeEventListener('pagehide', clearDraft);
  }, [clearDraft]);

  return <div className="space-y-4 text-xs">
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      const draft = input.current?.value.trim();
      if (!draft) return;
      setGeminiKey(draft);
      clearDraft();
    }}>
      <Field label={t('ifcrender.geminiApiKeyThisTab')}>
        <Input type="password" autoComplete="off" spellCheck={false} ref={input}
          placeholder={t(configured ? 'chatByok.credentialForm.replaceKeyLabel' : 'chatByok.credentialForm.pasteKeyLabel')}
          onChange={event => setHasDraft(!!event.target.value.trim())} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!hasDraft}>{t('common.save')}</Button>
        {configured && <>
          <output className="text-ok">{t('assistant.providerKeySaved', { provider: 'Gemini' })}</output>
          <Button type="button" size="sm" variant="outline" className="ml-auto"
            onClick={() => { clearDraft(); setGeminiKey(''); }}>{t('common.remove')}</Button>
        </>}
      </div>
    </form>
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
