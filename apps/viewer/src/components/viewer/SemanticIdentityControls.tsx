/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { DEFAULT_RESOURCE_URI_CONFIG, assertResourceUriIdentityConfig, type ResourceUriIdentityConfig, type ProfileDefinition, type ResourceIdentityLink } from '@ifc-lite/semantic';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useTranslation } from '@/i18n';
import type { IdentityFields } from '@/lib/semantic/resolver-context';
export interface SemanticIdentityControlsProps {
  uriConfig?: ResourceUriIdentityConfig; onUriConfig?: (config: ResourceUriIdentityConfig) => void;
  strategy: string; onStrategy: (strategy: string) => void;
  links: ResourceIdentityLink[]; onLinks: (links: ResourceIdentityLink[]) => void;
  profile: ProfileDefinition; onError: (message: string) => void;
  identityFields?: IdentityFields; onIdentityFields?: (fields: IdentityFields) => void;
}
export { parseResourceLinks } from '@/lib/semantic/identity-input';
import { parseResourceLinks } from '@/lib/semantic/identity-input';
const control = 'w-full rounded border border-border bg-background p-2 text-sm';
export function SemanticIdentityControls({ strategy, onStrategy, links, onLinks, profile, onError,
  uriConfig = DEFAULT_RESOURCE_URI_CONFIG, onUriConfig, identityFields = { GlobalId: 'GlobalId', modelRevision: 'modelRevision' }, onIdentityFields }: SemanticIdentityControlsProps) {
  const { t } = useTranslation(); const shownLinks = JSON.stringify(links, null, 2); const [draft, setDraft] = useState(shownLinks);
  const initialTemplate = uriConfig.mode === 'template' ? uriConfig.template : DEFAULT_RESOURCE_URI_CONFIG.mode === 'template' ? DEFAULT_RESOURCE_URI_CONFIG.template : '';
  const [uriDraft, setUriDraft] = useState(initialTemplate);
  const [lastValidTemplate, setLastValidTemplate] = useState(initialTemplate);
  if (useChanged([uriConfig]) && uriConfig.mode === 'template') { setLastValidTemplate(uriConfig.template); setUriDraft(uriConfig.template); }
  if (useChanged([links])) setDraft(shownLinks);
  const guidFields = Object.keys(profile.fields).filter(key => profile.fields[key].kind === 'string');
  const revisionFields = Object.keys(profile.fields).filter(key => ['iri', 'string'].includes(profile.fields[key].kind));
  function apply() { try { onLinks(parseResourceLinks(draft)); } catch (error) { onError(error instanceof Error ? error.message : String(error)); } }
  return <details className="rounded border border-border p-2 @max-3xs/panel:px-1"><summary>{t('semantic.identityControls')}</summary>
    <select className={control} aria-label={t('semantic.identityControls')} value={strategy} onChange={event => onStrategy(event.target.value)}>
      <option value="ifc-global-id">{t('semantic.identityDirect')}</option><option value="resource-links">{t('semantic.identityLinks')}</option><option value="profile-fields">{t('semantic.identityProfile')}</option><option value="resource-uri">{t('semantic.identityUri')}</option>
    </select>
    {strategy === 'resource-uri' && <div className="space-y-2">
      <label className="block text-xs">{t('semantic.identityUriMode')}<select className={control} value={uriConfig.mode} onChange={event => {
        try { const next: ResourceUriIdentityConfig = event.target.value === 'last-path-segment' ? { mode: 'last-path-segment' } : { mode: 'template', template: lastValidTemplate }; assertResourceUriIdentityConfig(next); onUriConfig?.(next); }
        catch (error) { onError(error instanceof Error ? error.message : String(error)); }
      }}><option value="template">{t('semantic.identityUriTemplateMode')}</option><option value="last-path-segment">{t('semantic.identityUriSegmentMode')}</option></select></label>
      {uriConfig.mode === 'template' && <><label className="block text-xs">{t('semantic.identityUriTemplate')}<Input className="bg-background p-2" value={uriDraft} onChange={event => setUriDraft(event.target.value)} /></label>
        <Button type="button" variant="outline" size="sm" onClick={() => { try { const next = { mode: 'template' as const, template: uriDraft }; assertResourceUriIdentityConfig(next); onUriConfig?.(next); } catch (error) { onError(error instanceof Error ? error.message : String(error)); } }}>{t('semantic.identityUriApply')}</Button></>}
      <p className="text-xs text-muted-foreground">{t('semantic.identityUriHint')}</p>
    </div>}
    {strategy === 'resource-links' && <div className="space-y-2"><p className="text-xs text-muted-foreground">{t('semantic.identityLinkHint')}</p>
      <Textarea aria-label={t('semantic.identityLinkJson')} className="bg-background p-2" rows={7} value={draft} onChange={event => setDraft(event.target.value)} />
      <Button type="button" variant="outline" size="sm" onClick={apply}>{t('semantic.identityApplyLinks')}</Button>
    </div>}
    {strategy === 'profile-fields' && <div className="space-y-2">
      <label className="block text-xs">{t('semantic.identityGuidField')}<select className={control} value={identityFields.GlobalId} onChange={event => onIdentityFields?.({ ...identityFields, GlobalId: event.target.value })}>
        {guidFields.map(key => <option key={key} value={key}>{key}</option>)}
      </select></label>
      <label className="block text-xs">{t('semantic.identityRevisionField')}<select className={control} value={identityFields.modelRevision ?? ''} onChange={event => onIdentityFields?.({ ...identityFields, modelRevision: event.target.value || undefined })}>
        <option value="">{t('semantic.identityNoRevision')}</option>{revisionFields.map(key => <option key={key} value={key}>{key}</option>)}
      </select></label>
    </div>}
  </details>;
}
