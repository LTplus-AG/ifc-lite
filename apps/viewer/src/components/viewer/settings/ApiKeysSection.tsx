/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { PlainButton } from '@/components/ui/plain-button';
import { isIfcRenderEnabled } from '@/lib/ifcrender/availability';
import type { KeyProvider } from '@/lib/settings/open-settings';
import { GeminiCredentialForm } from './GeminiCredentialForm';
import { Check, ChevronDown, ChevronUp, ExternalLink } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useTranslation } from '@/i18n';
import { ByokTrustDiagram } from '../chat/ByokTrustDiagram';
import { ByokCredentialForm } from '../chat/ByokCredentialForm';
import { CLIENT_FILES, DEFAULT_REQUEST_SOURCE } from '../chat/byok-audit-sources';
import { getByokModelsForSource } from '@/lib/llm/models';
import { getApiKeys, subscribeApiKeys, getGeminiCredential, subscribeGeminiCredential } from '@/services/api-keys';
import { type BYOKProvider } from '@/lib/llm/clipboard-detect';
import { formatChord } from '@/lib/commands/chord';

const REPO_BLOB = 'https://github.com/LTplus-AG/ifc-lite/blob/main';

const PROVIDER_META: Record<BYOKProvider, {
  label: string;
  apiHost: string;
  keyPrefix: string;
  placeholder: string;
  consoleUrl: string;
  consoleLabel: string;
  pricingHint: string;
}> = {
  anthropic: {
    label: 'Anthropic',
    apiHost: 'api.anthropic.com',
    keyPrefix: 'sk-ant-',
    placeholder: 'sk-ant-...',
    consoleUrl: 'https://console.anthropic.com/settings/keys',
    consoleLabel: 'console.anthropic.com',
    pricingHint: 'Pay-as-you-go on Anthropic billing. New accounts get $5 free credit.',
  },
  openai: {
    label: 'OpenAI',
    apiHost: 'api.openai.com',
    keyPrefix: 'sk-',
    placeholder: 'sk-...',
    consoleUrl: 'https://platform.openai.com/api-keys',
    consoleLabel: 'platform.openai.com',
    pricingHint: 'OpenAI requires prepaid credits or a payment method on your OpenAI account.',
  },
};

// The standalone MCP playground has no viewer Settings host or image renderer.
export function ApiKeysSection({ initialProvider, requestSource, playground = false }: {
  initialProvider?: KeyProvider;
  requestSource?: Partial<Record<BYOKProvider, string>>;
  playground?: boolean;
}) {
  const { t } = useTranslation();
  const renderEnabled = !playground && isIfcRenderEnabled();
  const [provider, setProvider] = useState<KeyProvider>(
    initialProvider === 'anthropic' || initialProvider === 'openai' ? initialProvider : renderEnabled ? 'gemini' : 'anthropic',
  );
  const [keys, setKeys] = useState(getApiKeys);
  useEffect(() => subscribeApiKeys(() => setKeys(getApiKeys())), []);
  const gemini = useSyncExternalStore(subscribeGeminiCredential, () => !!getGeminiCredential().key);
  const providers = [
    ...(renderEnabled ? [{ id: 'gemini', name: 'Gemini', saved: gemini } as const] : []),
    { id: 'anthropic', name: t('chatByok.provider.anthropic'), saved: !!keys.anthropicKey },
    { id: 'openai', name: t('chatByok.provider.openai'), saved: !!keys.openaiKey },
  ] as const;
  return (
    <Tabs className="ph-no-capture min-w-0" value={provider} onValueChange={id => {
      const selected = providers.find(item => item.id === id);
      if (selected) setProvider(selected.id);
    }}>
      <TabsList aria-label={t('settings.sections.api-keys')} className="flex h-auto w-full flex-wrap">
        {providers.map(({ id, name, saved }) => (
          <TabsTrigger key={id} value={id} className="flex-1 gap-1 px-2 text-xs"
            aria-label={saved ? t('assistant.providerKeySaved', { provider: name }) : name}>
            {name}{saved && <Check aria-hidden="true" className="h-3 w-3 text-ok" />}
          </TabsTrigger>
        ))}
      </TabsList>
      {renderEnabled && <TabsContent value="gemini" className="mt-4">
        <GeminiCredentialForm configured={gemini} />
      </TabsContent>}
      {(['anthropic', 'openai'] as const).map(id => (
        <TabsContent key={id} value={id} className="mt-4">
          <ProviderTab provider={id} savedKey={id === 'anthropic' ? keys.anthropicKey : keys.openaiKey}
            savedWorkspaceId={id === 'anthropic' ? keys.anthropicWorkspaceId : ''}
            requestSource={requestSource?.[id] ?? DEFAULT_REQUEST_SOURCE} />
        </TabsContent>
      ))}
    </Tabs>
  );
}

// ── Per-provider tab body ──────────────────────────────────────────────────

function ProviderTab({ provider, savedKey, savedWorkspaceId = '', requestSource }: {
  provider: BYOKProvider;
  savedKey: string;
  savedWorkspaceId?: string;
  requestSource: string;
}) {
  const { t } = useTranslation();
  const meta = PROVIDER_META[provider];

  const unlockedModels = useMemo(() => getByokModelsForSource(provider), [provider]);
  const [walkthroughOpen, setWalkthroughOpen] = useState(false);

  const handleOpenConsole = () => {
    window.open(meta.consoleUrl, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        {t('chatByok.keyModal.trustBullet1Prefix')}{' '}
        <code className="rounded bg-muted px-1">{t('chatByok.keyModal.trustBulletLocalStorage')}</code>.
      </p>
      <ByokCredentialForm
        provider={provider}
        meta={meta}
        savedKey={savedKey}
        savedWorkspaceId={savedWorkspaceId}
      />

      {/* Models unlocked */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-muted-foreground">{t('chatByok.keyModal.unlocksLabel')}</span>
        {unlockedModels.map((m) => (
          <Badge key={m.id} variant="outline" className="text-2xs font-mono">
            {m.name}
          </Badge>
        ))}
      </div>

      {/* The diagram — single most important trust element */}
      <div className="rounded-lg border bg-card/40 p-4">
        <ByokTrustDiagram apiHost={meta.apiHost} />
      </div>

      {/* DevTools-verifiable trust claims */}
      <ul className="space-y-2 text-xs">
        <TrustBullet>
          {t('chatByok.keyModal.trustBullet2Prefix')} <code className="bg-muted px-1 rounded">{meta.apiHost}</code>
          {t('chatByok.keyModal.trustBullet2Suffix')}{' '}
          <code className="bg-muted px-1 rounded">{meta.apiHost.split('.').slice(-2).join('.')}</code>.
        </TrustBullet>
        <TrustBullet>
          {t('chatByok.keyModal.trustBullet3Prefix')}{' '}
          {[...CLIENT_FILES[provider], requestSource].map((file, i) => (
            <span key={file}>
              {i > 0 && t('chatByok.keyModal.fileListSeparator')}
              <a
                href={`${REPO_BLOB}/apps/viewer/src/${file}`}
                target="_blank"
                rel="noopener noreferrer"
                className="underline inline-flex items-center gap-0.5 hover:text-foreground"
              >
                {file.split('/').pop()} <ExternalLink className="h-2.5 w-2.5" />
              </a>
            </span>
          ))}
        </TrustBullet>
      </ul>

      {/* Walkthrough */}
      <div className="rounded-md border bg-muted/20">
        <PlainButton
          onClick={() => setWalkthroughOpen((v) => !v)}
          aria-expanded={walkthroughOpen}
          aria-controls={`byok-walkthrough-${provider}`}
          className="w-full flex items-center justify-between gap-2 p-3 text-xs hover:bg-muted/30 transition-colors"
        >
          <span className="font-medium">{t('chatByok.keyModal.walkthroughToggle')}</span>
          {walkthroughOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </PlainButton>
        {walkthroughOpen && (
          <div id={`byok-walkthrough-${provider}`} className="border-t p-3 space-y-2.5 text-xs">
            <ol className="space-y-2 list-decimal list-inside text-muted-foreground">
              <li>
                {t('chatByok.keyModal.walkthroughStep1', { provider: meta.label })}
              </li>
              <li>
                {t('chatByok.keyModal.walkthroughStep2Prefix')} <strong>{t('chatByok.keyModal.walkthroughStep2CreateKey')}</strong>
                {t('chatByok.keyModal.walkthroughStep2Middle')}{' '}
                <code className="bg-muted px-1 rounded">{t('chatByok.keyModal.walkthroughStep2CodeName')}</code>.
                {provider === 'anthropic' && t('chatByok.keyModal.walkthroughStep2AnthropicNote')}
              </li>
              <li>
                {t('chatByok.keyModal.walkthroughStep3')}
              </li>
              <li>
                {t('chatByok.keyModal.walkthroughStep4')} <code className="bg-muted px-1 rounded">{formatChord({ key: 'v', mod: true })}</code>).
              </li>
            </ol>
            <p className="text-2xs text-muted-foreground">{meta.pricingHint}</p>
            <Button size="sm" variant="outline" className="text-xs" onClick={handleOpenConsole}>
              <ExternalLink className="mr-1.5 h-3 w-3" />
              {t('chatByok.keyModal.openConsoleButton', { consoleLabel: meta.consoleLabel })}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function TrustBullet({ children }: { children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-muted-foreground">
      <Check className="h-3.5 w-3.5 mt-0.5 flex-shrink-0 text-ok" />
      <span>{children}</span>
    </li>
  );
}
