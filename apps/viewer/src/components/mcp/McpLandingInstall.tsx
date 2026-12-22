/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Client install cards and configuration modal extracted from `McpLanding`.
 */

import { type ReactNode, useState } from 'react';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/i18n';
import { CLIENTS, makeConfigSnippet, makeDeepLink } from './data';
import type { McpClient, McpClientId } from './types';
import { useCopyToClipboard } from './use-mcp-page';
import { display, mono, SectionHeader } from './McpLandingStage';

export function InstallSection(): ReactNode {
  const { t } = useTranslation(); const [openClient, setOpenClient] = useState<McpClientId | null>(null);
  const primary = CLIENTS.filter((c) => c.id !== 'goose');
  const goose = CLIENTS.find((c) => c.id === 'goose');

  return (
    <section id="install" className="relative z-10 border-t border-b py-24" style={{ borderColor: 'var(--stage-rule)' }}>
      <div className="mx-auto max-w-stage-content px-6">
        <SectionHeader number="01" eyebrow={t('mcp.mcpLanding.navInstall')} title={t('mcp.mcpLanding.installSectionTitle')} />

        <div className="mt-12 grid grid-cols-1 gap-6 sm:grid-cols-2">
          {primary.map((c, i) => (
            <BigClientCard
              key={c.id}
              client={c}
              index={i}
              onOpen={() => setOpenClient(c.id)}
            />
          ))}
        </div>

        {goose && (
          <PlainButton
            onClick={() => setOpenClient('goose')}
            className="group mt-6 flex w-full items-center justify-between gap-4 rounded-md border px-6 py-5 text-left transition-colors hover:bg-stage-light/5"
            style={{ borderColor: 'var(--stage-rule)' }}
          >
            <div className="flex items-baseline gap-4">
              <span style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs uppercase tracking-stage-caps-20">{t('mcp.mcpLanding.alsoLabel')}</span>
              <span className="text-base font-medium" style={{ color: 'var(--stage-paper)' }}>{goose.name}</span>
              <span className="text-sm" style={{ color: 'var(--stage-paper-dim)' }}>{goose.blurb}</span>
            </div>
            <ArrowUpRight size={16} style={{ color: 'var(--stage-paper-dim)' }} className="transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          </PlainButton>
        )}
      </div>

      <Dialog open={openClient !== null} onOpenChange={(o) => !o && setOpenClient(null)}>
        <DialogContent
          className="mcp-stage max-w-2xl border-0 p-0 shadow-2xl"
          style={{ background: 'var(--stage-raised)', color: 'var(--stage-paper)', borderRadius: 12 }}
        >
          <DialogTitle className="sr-only">{t('mcp.mcpLanding.installInstructionsSr')}</DialogTitle>
          {openClient && <BigInstallDetail client={CLIENTS.find((c) => c.id === openClient)!} />}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function BigClientCard({
  client,
  index,
  onOpen,
}: {
  client: McpClient;
  index: number;
  onOpen: () => void;
}): ReactNode {
  const { t } = useTranslation(); return (
    <PlainButton
      onClick={onOpen}
      className="group relative flex flex-col gap-6 overflow-hidden rounded-xl border p-7 text-left transition-all hover:-translate-y-0.5"
      style={{ borderColor: 'var(--stage-rule)', background: 'var(--stage-raised)' }}
    >
      <div
        className="absolute -right-12 -top-12 h-40 w-40 rounded-full opacity-0 blur-3xl transition-opacity group-hover:opacity-30"
        style={{ background: 'var(--stage-accent)' }}
        aria-hidden
      />
      <div className="flex items-baseline justify-between">
        <span style={{ ...mono, color: 'var(--stage-accent)' }} className="text-2xs uppercase tracking-stage-caps-22">
          {t(client.deepLinkPrefix ? 'mcp.mcpLanding.oneClickBadge' : 'mcp.mcpLanding.pasteConfigBadge', {
            index: String(index + 1).padStart(2, '0'),
          })}
        </span>
        <span style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs">
          {client.deepLinkPrefix ?? t('mcp.mcpLanding.manual')}
        </span>
      </div>
      <div>
        <h3
          className="text-4xl leading-stage-display tracking-stage-title transition-colors group-hover:text-stage-accent"
          style={{ ...display, color: 'var(--stage-paper)' }}
        >
          {client.name}
        </h3>
        <p className="mt-3 text-sm leading-normal" style={{ color: 'var(--stage-paper-dim)' }}>
          {client.blurb}
        </p>
      </div>
      <div className="flex items-center justify-between">
        <code style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs truncate" title={client.configHint}>
          {client.configHint.replace(/^~/, '~')}
        </code>
        <ArrowUpRight size={16} className="transition-transform group-hover:translate-x-1 group-hover:-translate-y-1" style={{ color: 'var(--stage-paper)' }} />
      </div>
    </PlainButton>
  );
}

function BigInstallDetail({ client }: { client: McpClient }): ReactNode {
  const { t } = useTranslation(); const { copy, copiedKey } = useCopyToClipboard();
  const snippet = makeConfigSnippet(client.id);
  const deepLink = makeDeepLink(client.id);
  return (
    <div className="flex flex-col gap-5 p-6">
      <header>
        <span style={{ ...mono, color: 'var(--stage-accent)' }} className="text-2xs uppercase tracking-stage-caps-22">
          {t('mcp.mcpLanding.installSlash', { name: client.name })}
        </span>
        <h2 style={{ ...display, color: 'var(--stage-paper)' }} className="mt-1 text-4xl leading-none tracking-stage-title">
          {client.deepLinkPrefix ? t('mcp.mcpLanding.oneClickOrCopy') : t('mcp.mcpLanding.dropInRestart')}
        </h2>
      </header>
      {deepLink && (
        <a
          href={deepLink}
          className="inline-flex w-fit items-center gap-2 rounded px-4 py-2 text-sm"
          style={{ background: 'var(--stage-accent)', color: 'var(--stage-night)', ...mono, fontWeight: 600 }}
        >
          {t('mcp.mcpLanding.openInClient', { name: client.name })} <ArrowUpRight size={13} />
        </a>
      )}
      <div className="rounded-lg border" style={{ borderColor: 'var(--stage-rule)', background: 'var(--stage-night)' }}>
        <div className="flex items-center justify-between border-b px-4 py-2.5" style={{ borderColor: 'var(--stage-rule)' }}>
          <code style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs">
            {client.configHint}
          </code>
          <PlainButton
            onClick={() => copy(snippet, `b-${client.id}`)}
            className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-2xs hover:bg-stage-light/5"
            style={{ ...mono, color: copiedKey === `b-${client.id}` ? 'var(--stage-accent)' : 'var(--stage-paper)' }}
          >
            {copiedKey === `b-${client.id}` ? <Check size={12} /> : <Copy size={12} />}
            {copiedKey === `b-${client.id}` ? t('mcp.mcpLanding.copied') : t('common.copy')}
          </PlainButton>
        </div>
        <pre className="overflow-x-auto px-4 py-4 text-xs leading-stage-reading" style={{ ...mono, color: 'var(--stage-paper)' }}>
          {snippet}
        </pre>
      </div>
    </div>
  );
}
