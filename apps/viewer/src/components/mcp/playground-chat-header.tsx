/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { ReactNode } from 'react';
import { KeyRound } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/utils';
import type { getByokModelsForSource } from '@/lib/llm/models';

// ── header / key entry + model picker ─────────────────────────────────────

export function PlaygroundHeader({
  hasKey,
  maskedKey,
  onOpenKeyModal,
  selectedModel,
  anthropicModels,
  onChangeModel,
}: {
  hasKey: boolean;
  maskedKey: string;
  onOpenKeyModal: () => void;
  selectedModel: string;
  anthropicModels: ReturnType<typeof getByokModelsForSource>;
  onChangeModel: (modelId: string) => void;
}): ReactNode {
  const { t } = useTranslation(); return (
    <div className="flex items-center justify-between gap-2 border-b border-stage-light/10 px-4 py-2.5">
      <div className="flex items-center gap-2">
        <span
          className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-stage-accent"
          aria-hidden
        />
        <span
          className="text-2xs uppercase tracking-stage-caps-22 text-stage-light/60"
          style={{ fontFamily: '"JetBrains Mono", monospace' }}
        >
          {t('mcp.playgroundChat.brand')}
        </span>
      </div>

      <div className="flex items-center gap-2">
        {/* Model picker — Anthropic-only because the playground driver uses
            Anthropic's native tools API. The dropdown's styling mirrors the
            key-status pill so the two affordances read as a single cluster. */}
        <label
          className="inline-flex items-center gap-1 rounded border border-stage-light/15 bg-stage-light/3 px-1.5 py-1 text-2xs text-stage-light/70"
          style={{ fontFamily: '"JetBrains Mono", monospace' }}
          title={t('mcp.playgroundChat.modelTooltip')}
        >
          <span className="text-stage-light/40">{t('mcp.playgroundChat.modelLabel')}</span>
          <select
            value={selectedModel}
            onChange={(e) => onChangeModel(e.target.value)}
            className="bg-transparent text-2xs outline-none [&>option]:bg-stage-night [&>option]:text-stage-light"
            style={{ fontFamily: '"JetBrains Mono", monospace' }}
            aria-label={t('mcp.playgroundChat.selectModelAria')}
          >
            {anthropicModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>

        {/* Key-status pill — opens the shared BYOK modal so the playground
            and the viewer chat share one trust-focused entry surface. */}
        <PlainButton
          onClick={onOpenKeyModal}
          className={cn(
            'inline-flex items-center gap-1.5 rounded border px-2 py-1 text-2xs',
            hasKey
              ? 'border-stage-accent/40 text-stage-accent hover:bg-stage-accent/5'
              : 'border-stage-warn/40 text-stage-warn-300 hover:bg-stage-warn/5',
          )}
          style={{ fontFamily: '"JetBrains Mono", monospace' }}
          aria-label={hasKey ? t('mcp.playgroundChat.manageKeyAria') : t('mcp.playgroundChat.addKeyAria')}
        >
          <KeyRound size={11} />
          {hasKey ? t('mcp.playgroundChat.keySetLabel', { masked: maskedKey }) : t('mcp.playgroundChat.setKeyLabel')}
        </PlainButton>
      </div>
    </div>
  );
}

