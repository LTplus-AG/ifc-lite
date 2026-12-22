/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Interactive MCP tool catalog section split out of `McpLanding.tsx`.
 */

import { type ReactNode, useMemo, useState } from 'react';
import { ArrowUpRight, Check, ChevronRight, Copy } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import {
  CATALOG,
  CATEGORY_BLURBS,
  CATEGORY_ORDER,
  EXAMPLES,
  exampleCall,
  paramsFor,
  toolsByCategory,
  type ParamRow,
} from './data';
import type { CatalogTool, ToolCategory } from './types';
import { scrollToAnchor, useCopyToClipboard } from './use-mcp-page';
import { display, mono, SectionHeader, stageWash } from './McpLandingStage';

export function CatalogSection(): ReactNode {
  const { t } = useTranslation();
  const grouped = useMemo(() => toolsByCategory(), []);
  const [activeCat, setActiveCat] = useState<ToolCategory>('Viewer');

  return (
    <section id="tools" className="relative z-10 py-24">
      <div className="mx-auto max-w-stage-content px-6">
        <SectionHeader
          number="03"
          eyebrow={t('mcp.mcpLanding.catalogEyebrow')}
          title={
            <>
              <span style={{ fontStyle: 'italic', color: 'var(--stage-accent)' }}>
                {t('mcp.mcpLanding.catalogTypedTools', { count: CATALOG.tools.length })}
              </span>{' '}
              <br className="hidden sm:block" />
              {t('mcp.mcpLanding.catalogEverything')}
            </>
          }
        />

        <div className="mt-12 grid grid-cols-12 gap-6">
          <div className="col-span-12 md:col-span-3">
            <div className="md:sticky md:top-6 flex flex-row flex-wrap gap-2 md:flex-col">
              {CATEGORY_ORDER.map((cat) => {
                const isActive = activeCat === cat;
                return (
                  <PlainButton
                    key={cat}
                    onClick={() => setActiveCat(cat)}
                    className={cn(
                      'group relative flex items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-sm transition-all',
                      isActive ? 'border' : 'opacity-60 hover:opacity-100',
                    )}
                    style={{
                      borderColor: isActive ? 'var(--stage-accent)' : 'var(--stage-rule)',
                      background: isActive ? stageWash('var(--stage-accent)', 20) : 'transparent',
                      color: 'var(--stage-paper)',
                    }}
                  >
                    <span className="flex items-baseline gap-2 font-medium">
                      {cat}
                    </span>
                    <span
                      style={{ ...mono, color: isActive ? 'var(--stage-accent)' : 'var(--stage-paper-dim)' }}
                      className="text-2xs"
                    >
                      {(grouped.get(cat) ?? []).length.toString().padStart(2, '0')}
                    </span>
                  </PlainButton>
                );
              })}
            </div>
          </div>

          <div className="col-span-12 md:col-span-9">
            <div className="rounded-xl border" style={{ borderColor: 'var(--stage-rule)', background: 'var(--stage-raised)' }}>
              <div className="border-b px-6 py-4" style={{ borderColor: 'var(--stage-rule)' }}>
                <h3 style={{ ...display, color: 'var(--stage-paper)' }} className="text-3xl leading-tight">
                  {activeCat}
                </h3>
                <p className="mt-1 text-sm" style={{ color: 'var(--stage-paper-dim)' }}>
                  {CATEGORY_BLURBS[activeCat]}
                </p>
              </div>
              <ul className="divide-y divide-stage-catalog-divider">
                {(grouped.get(activeCat) ?? []).map((tool) => (
                  <CatalogToolRow key={tool.name} tool={tool} />
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function CatalogToolRow({ tool }: { tool: CatalogTool }): ReactNode {
  const [open, setOpen] = useState(false);
  const params = useMemo(() => paramsFor(tool), [tool]);
  const example = useMemo(() => exampleCall(tool), [tool]);
  const signature = useMemo(() => buildSignature(tool.name, params), [tool.name, params]);
  return (
    <li id={tool.name} className="scroll-mt-16">
      <PlainButton
        onClick={() => setOpen((o) => !o)}
        className="grid w-full grid-cols-12 items-center gap-4 px-6 py-4 text-left transition-colors hover:bg-stage-light/2.5"
        aria-expanded={open}
      >
        <div className="col-span-12 sm:col-span-4 flex items-center gap-3">
          <span style={{ ...mono, color: 'var(--stage-accent)' }} className="text-sm">
            {tool.name}
          </span>
        </div>
        <div className="col-span-12 sm:col-span-7 text-sm" style={{ color: 'var(--stage-paper-dim)' }}>
          {tool.description}
        </div>
        <div className="col-span-12 flex items-center justify-end gap-2 sm:col-span-1">
          <ScopePill scope={tool.scope} />
          <ChevronRight
            size={14}
            className={cn('transition-transform', open && 'rotate-90')}
            style={{ color: 'var(--stage-paper-dim)' }}
          />
        </div>
      </PlainButton>
      {open && <CatalogToolDetail tool={tool} signature={signature} params={params} example={example} />}
    </li>
  );
}

/** Pretty function-style signature for the detail header. */
function buildSignature(name: string, params: ParamRow[]): string {
  if (params.length === 0) return `${name}()`;
  const reqd = params.filter((p) => p.required);
  if (reqd.length === 0) return `${name}({ … })`;
  return `${name}({ ${reqd.map((p) => p.name).join(', ')}${reqd.length < params.length ? ', …' : ''} })`;
}

function CatalogToolDetail({
  tool,
  signature,
  params,
  example,
}: {
  tool: CatalogTool;
  signature: string;
  params: ParamRow[];
  example: string;
}): ReactNode {
  const { t } = useTranslation();
  const { copy, copiedKey } = useCopyToClipboard();
  return (
    <div className="mx-6 mb-5 grid grid-cols-12 gap-4 rounded-md border p-4" style={{ borderColor: 'var(--stage-rule)', background: 'var(--stage-night)' }}>
      {/* Signature */}
      <div className="col-span-12">
        <div className="mb-1 text-2xs uppercase tracking-stage-caps-22" style={{ ...mono, color: 'var(--stage-paper-dim)' }}>
          {t('mcp.mcpLanding.signature')}
        </div>
        <code className="block break-all text-sm" style={{ ...mono, color: 'var(--stage-accent)' }}>
          {signature}
        </code>
        <p className="mt-2 text-sm leading-stage-reading" style={{ color: 'var(--stage-paper-dim)' }}>
          {tool.description}
        </p>
      </div>

      {/* Parameter table */}
      <div className="col-span-12 lg:col-span-7">
        <div className="mb-2 text-2xs uppercase tracking-stage-caps-22" style={{ ...mono, color: 'var(--stage-paper-dim)' }}>
          {t('mcp.mcpLanding.parametersCount', { count: params.length })}
        </div>
        {params.length === 0 ? (
          <p className="text-xs" style={{ color: 'var(--stage-paper-dim)' }}>
            {t('mcp.mcpLanding.noParameters', { token: '{}' })}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full border-collapse">
              <thead>
                <tr style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs uppercase tracking-stage-caps-18">
                  <th className="border-b py-1.5 pr-4 text-left font-normal" style={{ borderColor: 'var(--stage-rule)' }}>{t('mcp.mcpLanding.colName')}</th>
                  <th className="border-b py-1.5 pr-4 text-left font-normal" style={{ borderColor: 'var(--stage-rule)' }}>{t('mcp.mcpLanding.colType')}</th>
                  <th className="border-b py-1.5 pr-4 text-left font-normal" style={{ borderColor: 'var(--stage-rule)' }}>{t('mcp.mcpLanding.colReq')}</th>
                  <th className="border-b py-1.5 text-left font-normal" style={{ borderColor: 'var(--stage-rule)' }}>{t('mcp.mcpLanding.colDescription')}</th>
                </tr>
              </thead>
              <tbody>
                {params.map((p) => (
                  <tr key={p.name} className="align-top">
                    <td className="border-b py-2 pr-4" style={{ borderColor: 'var(--stage-rule)' }}>
                      <code className="text-xs" style={{ ...mono, color: 'var(--stage-paper)' }}>{p.name}</code>
                    </td>
                    <td className="border-b py-2 pr-4" style={{ borderColor: 'var(--stage-rule)' }}>
                      <code className="text-xs" style={{ ...mono, color: 'var(--stage-validate)' }}>{p.type}</code>
                    </td>
                    <td className="border-b py-2 pr-4" style={{ borderColor: 'var(--stage-rule)' }}>
                      {p.required ? (
                        <span style={{ ...mono, color: 'var(--stage-magenta)' }} className="text-2xs uppercase tracking-stage-caps-18">
                          {t('mcp.mcpLanding.yes')}
                        </span>
                      ) : (
                        <span style={{ ...mono, color: 'var(--stage-paper-dim)' }} className="text-2xs uppercase tracking-stage-caps-18">
                          —
                        </span>
                      )}
                    </td>
                    <td className="border-b py-2 text-xs leading-stage-table" style={{ borderColor: 'var(--stage-rule)', color: 'var(--stage-paper-dim)' }}>
                      {p.description ?? <span className="opacity-40">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Example call */}
      <div className="col-span-12 lg:col-span-5">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-2xs uppercase tracking-stage-caps-22" style={{ ...mono, color: 'var(--stage-paper-dim)' }}>
            {t('mcp.mcpLanding.exampleCall')}
          </span>
          <PlainButton
            onClick={() => copy(example, `ex-${tool.name}`)}
            className="inline-flex items-center gap-1 text-2xs"
            style={{ ...mono, color: copiedKey === `ex-${tool.name}` ? 'var(--stage-accent)' : 'var(--stage-paper-dim)' }}
          >
            {copiedKey === `ex-${tool.name}` ? <Check size={12} /> : <Copy size={12} />}
            {copiedKey === `ex-${tool.name}` ? t('mcp.mcpLanding.copied') : t('mcp.mcpLanding.copyJsonRpc')}
          </PlainButton>
        </div>
        <pre
          className="overflow-x-auto rounded-md border p-3 text-xs leading-stage-reading"
          style={{ ...mono, background: 'var(--stage-example)', borderColor: 'var(--stage-rule)', color: 'var(--stage-paper)' }}
        >
          {example}
        </pre>
      </div>

      {/* Footer actions */}
      <div className="col-span-12 flex flex-wrap items-center justify-between gap-3 border-t pt-3" style={{ borderColor: 'var(--stage-rule)' }}>
        <a
          href={`#${tool.name}`}
          className="inline-flex items-center gap-1 text-2xs"
          style={{ ...mono, color: 'var(--stage-paper-dim)' }}
          onClick={(e) => {
            e.preventDefault();
            scrollToAnchor(tool.name);
            // also copy the deep link to clipboard for sharing
            const url = new URL(window.location.href);
            url.hash = tool.name;
            void navigator.clipboard?.writeText(url.toString()).catch(() => undefined);
          }}
        >
          {t('mcp.mcpLanding.toolShareLink', { name: tool.name })}
        </a>
        <a
          href={`/mcp/playground?prompt=${encodeURIComponent(`Call ${tool.name} with ${JSON.stringify(EXAMPLES[tool.name] ?? {})}`)}`}
          className="inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-2xs"
          style={{ ...mono, background: 'var(--stage-accent)', color: 'var(--stage-night)', fontWeight: 600 }}
        >
          {t('mcp.mcpLanding.tryInPlayground')} <ArrowUpRight size={12} />
        </a>
      </div>
    </div>
  );
}

function ScopePill({ scope }: { scope: CatalogTool['scope'] }): ReactNode {
  const colors: Record<CatalogTool['scope'], string> = {
    read: 'var(--stage-accent)',
    mutate: 'var(--stage-magenta)',
    export: 'var(--stage-validate)',
  };
  return (
    <span
      style={{ ...mono, color: colors[scope], borderColor: stageWash(colors[scope], 80) }}
      className="rounded-full border px-2 py-0.5 text-2xs uppercase tracking-stage-caps-18"
    >
      {scope}
    </span>
  );
}
